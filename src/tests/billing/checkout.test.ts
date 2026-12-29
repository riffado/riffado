import { beforeEach, describe, expect, it, vi } from "vitest";

const { queriesMock, stripeMock, pricingMock, mirrorMock, vatMock, envMock } =
    vi.hoisted(() => ({
        queriesMock: {
            attachFoundingMemberReservationToCheckoutSession: vi.fn(),
            createFoundingMemberReservation: vi.fn(),
            getBillingCustomerByUserId: vi.fn(),
            getFoundingMemberAvailability: vi.fn(),
            getSubscriptionByUserId: vi.fn(),
            getUserBillingState: vi.fn(),
            releaseFoundingMemberReservation: vi.fn(),
            upsertBillingCustomer: vi.fn(),
        },
        stripeMock: {
            checkout: {
                sessions: {
                    create: vi.fn(),
                    expire: vi.fn(),
                    list: vi.fn(),
                    retrieve: vi.fn(),
                },
            },
            customers: { create: vi.fn() },
            subscriptions: {
                retrieve: vi.fn(),
                cancel: vi.fn(),
                list: vi.fn(),
            },
            billingPortal: { sessions: { create: vi.fn() } },
        },
        pricingMock: {
            isFoundingMonthlyPriceId: vi.fn().mockReturnValue(false),
            resolvePrice: vi.fn(),
            resolveStandardMonthlyPriceForCurrency: vi
                .fn()
                .mockReturnValue({ priceId: "price_standard" }),
        },
        mirrorMock: {
            mirrorStripeSubscription: vi.fn(),
            mirrorSubscriptionById: vi.fn(),
            mirrorCheckoutSession: vi.fn(),
        },
        vatMock: { prepareCustomerTaxIdentity: vi.fn() },
        envMock: {
            APP_URL: "https://app.example",
            STRIPE_PORTAL_CONFIGURATION_ID: undefined as string | undefined,
            BILLING_FOUNDING_MEMBER_CAPACITY: 100,
        },
    }));

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/db/schema", () => ({}));
vi.mock("@/db/queries/billing", () => queriesMock);
vi.mock("@/lib/hosted/billing/pricing", () => pricingMock);
vi.mock("@/lib/hosted/billing/mirror", () => mirrorMock);
vi.mock("@/lib/hosted/billing/vat-id", () => vatMock);
vi.mock("@/lib/hosted/billing/stripe-client", () => ({
    getStripe: () => stripeMock,
}));
vi.mock("@/lib/env", () => ({ env: envMock }));

import {
    cancelSubscriptionImmediatelyForDeletion,
    createBillingPortalSession,
    getOrCreateStripeCustomer,
    startSubscriptionCheckout,
    syncPaidSubscription,
} from "@/lib/hosted/billing/checkout";

const baseInput = {
    userId: "user_1",
    userEmail: "u@example.com",
    userName: "U",
    withdrawalWaiverAcceptedAt: new Date("2026-07-01T00:00:00.000Z"),
    idempotencyKey: "checkout:user_1:nonce",
};

function checkoutParamsFromLastCall(): Record<string, unknown> {
    const [params] =
        stripeMock.checkout.sessions.create.mock.calls.at(-1) ?? [];
    return params as Record<string, unknown>;
}

describe("getOrCreateStripeCustomer", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("returns the existing mapping without calling Stripe when one already exists", async () => {
        queriesMock.getBillingCustomerByUserId.mockResolvedValue({
            stripeCustomerId: "cus_existing",
        });
        const id = await getOrCreateStripeCustomer({
            userId: "user_1",
            email: "u@example.com",
        });
        expect(id).toBe("cus_existing");
        expect(stripeMock.customers.create).not.toHaveBeenCalled();
    });

    it("creates with a stable per-user idempotency key (not a fresh nonce)", async () => {
        queriesMock.getBillingCustomerByUserId.mockResolvedValue(null);
        stripeMock.customers.create.mockResolvedValue({ id: "cus_new" });

        await getOrCreateStripeCustomer({
            userId: "user_1",
            email: "u@example.com",
        });

        expect(stripeMock.customers.create).toHaveBeenCalledWith(
            expect.objectContaining({ email: "u@example.com" }),
            { idempotencyKey: "stripe-customer:user_1" },
        );
        expect(queriesMock.upsertBillingCustomer).toHaveBeenCalledWith({
            userId: "user_1",
            stripeCustomerId: "cus_new",
        });
    });

    it("uses the same idempotency key across repeated calls for the same user", async () => {
        queriesMock.getBillingCustomerByUserId.mockResolvedValue(null);
        stripeMock.customers.create.mockResolvedValue({ id: "cus_new" });

        await getOrCreateStripeCustomer({
            userId: "user_1",
            email: "u@example.com",
        });
        await getOrCreateStripeCustomer({
            userId: "user_1",
            email: "u@example.com",
        });

        const keys = stripeMock.customers.create.mock.calls.map(
            (call) => (call[1] as { idempotencyKey: string }).idempotencyKey,
        );
        expect(keys[0]).toBe(keys[1]);
    });
});

describe("syncPaidSubscription", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        queriesMock.getSubscriptionByUserId.mockResolvedValue(null);
        queriesMock.getBillingCustomerByUserId.mockResolvedValue({
            stripeCustomerId: "cus_1",
        });
    });

    it("mirrors a paid subscription the webhook hasn't delivered yet", async () => {
        stripeMock.subscriptions.list.mockResolvedValue({
            data: [{ id: "sub_paid", status: "active" }],
        });

        await expect(syncPaidSubscription("user_1")).resolves.toBe(true);

        expect(mirrorMock.mirrorSubscriptionById).toHaveBeenCalledWith(
            "sub_paid",
        );
    });

    it("reports an unsettled payment as not active", async () => {
        stripeMock.subscriptions.list.mockResolvedValue({
            data: [{ id: "sub_1", status: "incomplete" }],
        });

        await expect(syncPaidSubscription("user_1")).resolves.toBe(false);

        expect(mirrorMock.mirrorSubscriptionById).not.toHaveBeenCalled();
    });

    it("doesn't call Stripe when the subscription is already known", async () => {
        queriesMock.getSubscriptionByUserId.mockResolvedValue({
            id: "sub_1",
            status: "active",
        });

        await expect(syncPaidSubscription("user_1")).resolves.toBe(true);

        expect(stripeMock.subscriptions.list).not.toHaveBeenCalled();
    });
});

describe("cancelSubscriptionImmediatelyForDeletion", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("does nothing when the user has no Stripe subscription", async () => {
        queriesMock.getSubscriptionByUserId.mockResolvedValue(null);

        await cancelSubscriptionImmediatelyForDeletion("user_1");

        expect(stripeMock.subscriptions.retrieve).not.toHaveBeenCalled();
        expect(stripeMock.subscriptions.cancel).not.toHaveBeenCalled();
    });

    it("cancels a live subscription immediately", async () => {
        queriesMock.getSubscriptionByUserId.mockResolvedValue({
            id: "sub_1",
            status: "active",
        });
        stripeMock.subscriptions.retrieve.mockResolvedValue({
            id: "sub_1",
            status: "active",
        });
        stripeMock.subscriptions.cancel.mockResolvedValue({
            id: "sub_1",
            status: "canceled",
        });

        await cancelSubscriptionImmediatelyForDeletion("user_1");

        expect(stripeMock.subscriptions.cancel).toHaveBeenCalledWith("sub_1");
    });

    it("does not cancel an already terminal subscription", async () => {
        queriesMock.getSubscriptionByUserId.mockResolvedValue({
            id: "sub_1",
            status: "canceled",
        });

        await cancelSubscriptionImmediatelyForDeletion("user_1");

        expect(stripeMock.subscriptions.retrieve).not.toHaveBeenCalled();
        expect(stripeMock.subscriptions.cancel).not.toHaveBeenCalled();
    });
});

describe("createBillingPortalSession", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        envMock.STRIPE_PORTAL_CONFIGURATION_ID = undefined;
        queriesMock.getBillingCustomerByUserId.mockResolvedValue({
            stripeCustomerId: "cus_1",
        });
        stripeMock.billingPortal.sessions.create.mockResolvedValue({
            url: "https://billing.stripe.com/session/test",
        });
    });

    it("refuses to use the mutable default Portal configuration", async () => {
        await expect(
            createBillingPortalSession({
                userId: "user_1",
            }),
        ).rejects.toMatchObject({ code: "missing_portal_configuration" });
        expect(stripeMock.billingPortal.sessions.create).not.toHaveBeenCalled();
    });

    it("pins the configured Portal with plan switching disabled by the operator", async () => {
        envMock.STRIPE_PORTAL_CONFIGURATION_ID = "bpc_safe";

        await expect(
            createBillingPortalSession({
                userId: "user_1",
            }),
        ).resolves.toBe("https://billing.stripe.com/session/test");
        expect(stripeMock.billingPortal.sessions.create).toHaveBeenCalledWith({
            customer: "cus_1",
            return_url: "https://app.example/settings#billing",
            configuration: "bpc_safe",
        });
    });
});

describe("startSubscriptionCheckout", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        queriesMock.getSubscriptionByUserId.mockResolvedValue(null);
        queriesMock.getFoundingMemberAvailability.mockResolvedValue({
            capacity: 100,
            claimed: 0,
            reserved: 0,
            remaining: 100,
        });
        queriesMock.createFoundingMemberReservation.mockResolvedValue({
            kind: "reserved",
            reservation: {
                id: "fmr_1",
                expiresAt: new Date("2026-07-01T00:35:00.000Z"),
            },
        });
        queriesMock.attachFoundingMemberReservationToCheckoutSession.mockResolvedValue(
            true,
        );
        queriesMock.getBillingCustomerByUserId.mockResolvedValue({
            stripeCustomerId: "cus_1",
        });
        stripeMock.subscriptions.list.mockResolvedValue({ data: [] });
        stripeMock.checkout.sessions.list.mockResolvedValue({ data: [] });
        stripeMock.checkout.sessions.expire.mockResolvedValue({});
        stripeMock.checkout.sessions.create.mockResolvedValue({
            url: "https://checkout.stripe.com/x",
            id: "cs_1",
            created: 200,
        });
    });

    it.each([
        "year",
        "month",
    ] as const)("refuses a second %sly subscription when the first is paid but not mirrored yet", async (interval) => {
        pricingMock.resolvePrice.mockReturnValue({
            currency: "usd",
            priceId: "price_usd",
        });
        stripeMock.subscriptions.list.mockResolvedValue({
            data: [
                { id: "sub_abandoned", status: "incomplete" },
                { id: "sub_paid", status: "active" },
            ],
        });

        await expect(
            startSubscriptionCheckout({ ...baseInput, interval }),
        ).rejects.toMatchObject({ code: "already_subscribed" });

        expect(stripeMock.subscriptions.list).toHaveBeenCalledWith({
            customer: "cus_1",
        });
        expect(mirrorMock.mirrorSubscriptionById).toHaveBeenCalledWith(
            "sub_paid",
        );
        expect(stripeMock.checkout.sessions.create).not.toHaveBeenCalled();
    });

    describe("when another Checkout is still open", () => {
        beforeEach(() => {
            pricingMock.resolvePrice.mockReturnValue({
                currency: "usd",
                priceId: "price_usd",
            });
            stripeMock.checkout.sessions.list.mockResolvedValue({
                data: [
                    { id: "cs_1", created: 200 },
                    { id: "cs_other_tab", created: 100 },
                ],
            });
        });

        it.each([
            "year",
            "month",
        ] as const)("closes it, keeping the new %sly one", async (interval) => {
            const result = await startSubscriptionCheckout({
                ...baseInput,
                interval,
            });

            expect(result.sessionId).toBe("cs_1");
            expect(stripeMock.checkout.sessions.list).toHaveBeenCalledWith(
                expect.objectContaining({ customer: "cus_1", status: "open" }),
            );
            expect(stripeMock.checkout.sessions.expire.mock.calls).toEqual([
                ["cs_other_tab"],
            ]);
            expect(
                stripeMock.checkout.sessions.create.mock.invocationCallOrder[0],
            ).toBeLessThan(
                stripeMock.checkout.sessions.list.mock.invocationCallOrder[0],
            );
        });

        it("withdraws the new one when the other was paid meanwhile", async () => {
            stripeMock.checkout.sessions.expire.mockImplementation(
                async (id: string) => {
                    if (id === "cs_other_tab") throw new Error("not open");
                },
            );
            stripeMock.checkout.sessions.retrieve.mockResolvedValue({
                id: "cs_other_tab",
                status: "complete",
            });
            stripeMock.subscriptions.list
                .mockResolvedValueOnce({ data: [] })
                .mockResolvedValue({
                    data: [{ id: "sub_paid", status: "active" }],
                });

            await expect(
                startSubscriptionCheckout(baseInput),
            ).rejects.toMatchObject({ code: "already_subscribed" });

            expect(stripeMock.checkout.sessions.expire).toHaveBeenCalledWith(
                "cs_1",
            );
            expect(
                queriesMock.releaseFoundingMemberReservation,
            ).toHaveBeenCalledWith(
                expect.objectContaining({ reservationId: "fmr_1" }),
            );
        });

        it("doesn't hand out a second one when Stripe can't close the first", async () => {
            stripeMock.checkout.sessions.expire.mockImplementation(
                async (id: string) => {
                    if (id === "cs_other_tab") throw new Error("stripe down");
                },
            );
            stripeMock.checkout.sessions.retrieve.mockResolvedValue({
                id: "cs_other_tab",
                status: "open",
            });

            await expect(startSubscriptionCheckout(baseInput)).rejects.toThrow(
                "stripe down",
            );

            expect(stripeMock.checkout.sessions.expire).toHaveBeenCalledWith(
                "cs_1",
            );
        });
    });

    it.each([
        ["a second apart", [100, 101]],
        ["in the same second", [100, 100]],
    ])("leaves exactly one of two submits open when created %s", async (_, created) => {
        pricingMock.resolvePrice.mockReturnValue({
            currency: "usd",
            priceId: "price_usd",
        });
        const sessions = new Map<string, { status: string; created: number }>();
        let bothCreated = () => {};
        const barrier = new Promise<void>((resolve) => {
            bothCreated = resolve;
        });
        stripeMock.checkout.sessions.create.mockImplementation(async () => {
            const id = `cs_${sessions.size}`;
            const session = { status: "open", created: created[sessions.size] };
            sessions.set(id, session);
            if (sessions.size === 2) bothCreated();
            await barrier;
            return { id, url: `https://checkout.stripe.com/${id}`, ...session };
        });
        stripeMock.checkout.sessions.list.mockImplementation(async () => ({
            data: [...sessions]
                .filter(([, { status }]) => status === "open")
                .map(([id, session]) => ({ id, ...session })),
        }));
        stripeMock.checkout.sessions.expire.mockImplementation(
            async (id: string) => {
                const session = sessions.get(id);
                if (session?.status !== "open") throw new Error("not open");
                session.status = "expired";
            },
        );
        stripeMock.checkout.sessions.retrieve.mockImplementation(
            async (id: string) => ({ id, ...sessions.get(id) }),
        );

        const results = await Promise.allSettled([
            startSubscriptionCheckout({ ...baseInput, interval: "month" }),
            startSubscriptionCheckout({ ...baseInput, interval: "year" }),
        ]);

        const open = [...sessions]
            .filter(([, { status }]) => status === "open")
            .map(([id]) => id);
        expect(open).toEqual(["cs_1"]);
        expect(
            results.flatMap((result) =>
                result.status === "fulfilled" ? [result.value.sessionId] : [],
            ),
        ).toEqual(open);
        expect(
            results.find((result) => result.status === "rejected"),
        ).toMatchObject({ reason: { code: "checkout_in_progress" } });
    });

    it("doesn't ask Stripe about a customer it has never seen", async () => {
        queriesMock.getBillingCustomerByUserId.mockResolvedValue(null);
        stripeMock.customers.create.mockResolvedValue({ id: "cus_new" });
        pricingMock.resolvePrice.mockReturnValue({
            currency: "usd",
            priceId: "price_usd",
        });

        await startSubscriptionCheckout({ ...baseInput, interval: "year" });

        expect(stripeMock.subscriptions.list).not.toHaveBeenCalled();
        expect(stripeMock.checkout.sessions.create).toHaveBeenCalled();
    });

    it("defaults Checkout to the monthly interval", async () => {
        pricingMock.resolvePrice.mockReturnValue({
            currency: "usd",
            priceId: "price_usd",
        });

        await startSubscriptionCheckout({ ...baseInput, country: "US" });

        expect(pricingMock.resolvePrice).toHaveBeenCalledWith(
            "US",
            "month",
            "founding",
        );
        expect(stripeMock.checkout.sessions.create).toHaveBeenCalledWith(
            expect.objectContaining({
                line_items: [{ price: "price_usd", quantity: 1 }],
            }),
            expect.any(Object),
        );
    });

    it("attaches founding reservation metadata and Checkout expiration", async () => {
        const expiresAt = new Date("2026-07-01T00:35:00.000Z");
        queriesMock.createFoundingMemberReservation.mockResolvedValue({
            kind: "reserved",
            reservation: { id: "fmr_1", expiresAt },
        });
        pricingMock.resolvePrice.mockReturnValue({
            currency: "usd",
            priceId: "price_usd",
        });

        await startSubscriptionCheckout({ ...baseInput, country: "US" });

        expect(
            queriesMock.createFoundingMemberReservation,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                capacity: 100,
                stripePriceId: "price_usd",
                userId: "user_1",
            }),
        );
        expect(
            queriesMock.createFoundingMemberReservation.mock
                .invocationCallOrder[0],
        ).toBeLessThan(
            stripeMock.checkout.sessions.create.mock.invocationCallOrder[0],
        );
        expect(stripeMock.checkout.sessions.create).toHaveBeenCalledWith(
            expect.objectContaining({
                expires_at: Math.floor(expiresAt.getTime() / 1000),
                metadata: expect.objectContaining({
                    foundingReservationId: "fmr_1",
                    foundingReservationExpiresAt: expiresAt.toISOString(),
                }),
                subscription_data: expect.objectContaining({
                    metadata: expect.objectContaining({
                        foundingReservationId: "fmr_1",
                        foundingReservationExpiresAt: expiresAt.toISOString(),
                    }),
                }),
            }),
            expect.any(Object),
        );
        expect(
            queriesMock.attachFoundingMemberReservationToCheckoutSession,
        ).toHaveBeenCalledWith({
            reservationId: "fmr_1",
            checkoutSessionId: "cs_1",
        });
    });

    it("releases a founding reservation when Stripe session creation fails", async () => {
        queriesMock.createFoundingMemberReservation.mockResolvedValue({
            kind: "reserved",
            reservation: {
                id: "fmr_1",
                expiresAt: new Date("2026-07-01T00:35:00.000Z"),
            },
        });
        pricingMock.resolvePrice.mockReturnValue({
            currency: "usd",
            priceId: "price_usd",
        });
        stripeMock.checkout.sessions.create.mockRejectedValue(
            new Error("stripe down"),
        );

        await expect(
            startSubscriptionCheckout({ ...baseInput, country: "US" }),
        ).rejects.toThrow("stripe down");

        expect(
            queriesMock.releaseFoundingMemberReservation,
        ).toHaveBeenCalledWith(
            expect.objectContaining({ reservationId: "fmr_1" }),
        );
    });

    it("expires the Stripe Session if attaching the founding reservation fails", async () => {
        queriesMock.createFoundingMemberReservation.mockResolvedValue({
            kind: "reserved",
            reservation: {
                id: "fmr_1",
                expiresAt: new Date("2026-07-01T00:35:00.000Z"),
            },
        });
        queriesMock.attachFoundingMemberReservationToCheckoutSession.mockResolvedValue(
            false,
        );
        pricingMock.resolvePrice.mockReturnValue({
            currency: "usd",
            priceId: "price_usd",
        });

        await expect(
            startSubscriptionCheckout({ ...baseInput, country: "US" }),
        ).rejects.toMatchObject({ code: "price_unavailable" });

        expect(stripeMock.checkout.sessions.expire).toHaveBeenCalledWith(
            "cs_1",
        );
    });

    it("uses the standard monthly price when founding capacity is gone", async () => {
        queriesMock.createFoundingMemberReservation.mockResolvedValue({
            kind: "unavailable",
        });
        pricingMock.resolvePrice
            .mockReturnValueOnce({ currency: "usd", priceId: "price_usd" })
            .mockReturnValueOnce({
                currency: "usd",
                priceId: "price_usd_standard",
            });

        await startSubscriptionCheckout({ ...baseInput, country: "US" });

        expect(pricingMock.resolvePrice).toHaveBeenNthCalledWith(
            1,
            "US",
            "month",
            "founding",
        );
        expect(pricingMock.resolvePrice).toHaveBeenNthCalledWith(
            2,
            "US",
            "month",
            "standard",
        );
        expect(stripeMock.checkout.sessions.create).toHaveBeenCalledWith(
            expect.objectContaining({
                line_items: [{ price: "price_usd_standard", quantity: 1 }],
                metadata: { userId: "user_1" },
            }),
            expect.any(Object),
        );
    });

    it("uses the selected annual interval for Checkout", async () => {
        pricingMock.resolvePrice.mockReturnValue({
            currency: "usd",
            priceId: "price_usd_year",
        });

        await startSubscriptionCheckout({
            ...baseInput,
            country: "US",
            interval: "year",
        });

        expect(pricingMock.resolvePrice).toHaveBeenCalledWith(
            "US",
            "year",
            "standard",
        );
        expect(stripeMock.checkout.sessions.create).toHaveBeenCalledWith(
            expect.objectContaining({
                line_items: [{ price: "price_usd_year", quantity: 1 }],
            }),
            expect.any(Object),
        );
    });

    it("turns an unavailable annual price into a controlled precondition error", async () => {
        pricingMock.resolvePrice.mockImplementation(() => {
            throw new Error("no annual price");
        });

        await expect(
            startSubscriptionCheckout({
                ...baseInput,
                country: "US",
                interval: "year",
            }),
        ).rejects.toMatchObject({ code: "price_unavailable" });
        expect(stripeMock.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it("uses server-owned return URLs and Stripe Automatic Tax", async () => {
        pricingMock.resolvePrice.mockReturnValue({
            currency: "eur",
            priceId: "price_eur",
        });

        await startSubscriptionCheckout({ ...baseInput, country: "DE" });

        expect(checkoutParamsFromLastCall()).toMatchObject({
            success_url:
                "https://app.example/settings?checkout=success#billing",
            cancel_url: "https://app.example/settings#billing",
            automatic_tax: { enabled: true },
            billing_address_collection: "required",
        });
        const subscriptionData = checkoutParamsFromLastCall()
            .subscription_data as Record<string, unknown>;
        expect(subscriptionData.default_tax_rates).toBeUndefined();
    });

    it("prepares a verified business identity before creating Checkout", async () => {
        pricingMock.resolvePrice.mockReturnValue({
            currency: "eur",
            priceId: "price_eur",
        });
        const business = { name: "Example GmbH", vatId: "DE123456789" };

        await startSubscriptionCheckout({
            ...baseInput,
            country: "DE",
            business,
        });

        expect(vatMock.prepareCustomerTaxIdentity).toHaveBeenCalledWith({
            stripeCustomerId: "cus_1",
            business,
        });
        expect(
            vatMock.prepareCustomerTaxIdentity.mock.invocationCallOrder[0],
        ).toBeLessThan(
            stripeMock.checkout.sessions.create.mock.invocationCallOrder[0],
        );
    });

    describe("superseding a stale founding reservation", () => {
        beforeEach(() => {
            pricingMock.resolvePrice.mockReturnValue({
                currency: "usd",
                priceId: "price_usd",
            });
        });

        it("releases an expired prior reservation and issues a fresh one", async () => {
            queriesMock.createFoundingMemberReservation
                .mockResolvedValueOnce({
                    kind: "already_reserved",
                    existing: {
                        id: "fmr_stale",
                        stripeCheckoutSessionId: "cs_stale",
                    },
                })
                .mockResolvedValueOnce({
                    kind: "reserved",
                    reservation: {
                        id: "fmr_fresh",
                        expiresAt: new Date("2026-07-01T00:35:00.000Z"),
                    },
                });
            stripeMock.checkout.sessions.retrieve.mockResolvedValue({
                id: "cs_stale",
                status: "expired",
            });

            await startSubscriptionCheckout({ ...baseInput, country: "US" });

            expect(stripeMock.checkout.sessions.retrieve).toHaveBeenCalledWith(
                "cs_stale",
            );
            expect(
                queriesMock.releaseFoundingMemberReservation,
            ).toHaveBeenCalledWith(
                expect.objectContaining({ reservationId: "fmr_stale" }),
            );
            expect(
                queriesMock.createFoundingMemberReservation,
            ).toHaveBeenCalledTimes(2);
            expect(
                queriesMock.attachFoundingMemberReservationToCheckoutSession,
            ).toHaveBeenCalledWith(
                expect.objectContaining({ reservationId: "fmr_fresh" }),
            );
        });

        it("reopens the still-open prior Checkout Session instead of erroring", async () => {
            queriesMock.createFoundingMemberReservation.mockResolvedValue({
                kind: "already_reserved",
                existing: {
                    id: "fmr_stale",
                    stripeCheckoutSessionId: "cs_open",
                },
            });
            stripeMock.checkout.sessions.retrieve.mockResolvedValue({
                id: "cs_open",
                status: "open",
                created: 200,
                url: "https://checkout.stripe.com/cs_open",
            });
            stripeMock.checkout.sessions.list.mockResolvedValue({
                data: [
                    { id: "cs_open", created: 200 },
                    { id: "cs_other_tab", created: 100 },
                ],
            });

            const result = await startSubscriptionCheckout({
                ...baseInput,
                country: "US",
            });

            expect(result).toEqual({
                checkoutUrl: "https://checkout.stripe.com/cs_open",
                sessionId: "cs_open",
            });
            expect(stripeMock.checkout.sessions.expire.mock.calls).toEqual([
                ["cs_other_tab"],
            ]);
            expect(
                queriesMock.releaseFoundingMemberReservation,
            ).not.toHaveBeenCalled();
            expect(stripeMock.checkout.sessions.create).not.toHaveBeenCalled();
        });

        it("leaves the annual page open when both are submitted at once", async () => {
            queriesMock.createFoundingMemberReservation.mockResolvedValue({
                kind: "already_reserved",
                existing: {
                    id: "fmr_1",
                    stripeCheckoutSessionId: "cs_founding",
                },
            });
            const sessions = new Map([
                ["cs_founding", { status: "open", created: 100 }],
            ]);
            const read = (id: string) => ({
                id,
                url: `https://checkout.stripe.com/${id}`,
                ...sessions.get(id),
            });
            stripeMock.checkout.sessions.create.mockImplementation(async () => {
                sessions.set("cs_annual", { status: "open", created: 200 });
                return read("cs_annual");
            });
            let listed = 0;
            let bothListed = () => {};
            const barrier = new Promise<void>((resolve) => {
                bothListed = resolve;
            });
            stripeMock.checkout.sessions.list.mockImplementation(async () => {
                listed += 1;
                if (listed === 2) bothListed();
                await barrier;
                return {
                    data: [...sessions.keys()]
                        .map(read)
                        .filter(({ status }) => status === "open"),
                };
            });
            stripeMock.checkout.sessions.expire.mockImplementation(
                async (id: string) => {
                    const session = sessions.get(id);
                    if (session?.status !== "open") throw new Error("not open");
                    session.status = "expired";
                },
            );
            stripeMock.checkout.sessions.retrieve.mockImplementation(
                async (id: string) => read(id),
            );

            const [monthly, annual] = await Promise.allSettled([
                startSubscriptionCheckout({ ...baseInput, interval: "month" }),
                startSubscriptionCheckout({ ...baseInput, interval: "year" }),
            ]);

            expect(annual).toMatchObject({
                status: "fulfilled",
                value: { sessionId: "cs_annual" },
            });
            expect(monthly).toMatchObject({
                status: "rejected",
                reason: { code: "checkout_in_progress" },
            });
            expect(read("cs_annual").status).toBe("open");
            expect(read("cs_founding").status).toBe("expired");
        });

        describe("when the page to reopen changes during the request", () => {
            beforeEach(() => {
                queriesMock.createFoundingMemberReservation.mockResolvedValue({
                    kind: "already_reserved",
                    existing: {
                        id: "fmr_1",
                        stripeCheckoutSessionId: "cs_open",
                    },
                });
                stripeMock.checkout.sessions.retrieve.mockResolvedValueOnce({
                    id: "cs_open",
                    status: "open",
                    created: 100,
                    url: "https://checkout.stripe.com/cs_open",
                });
            });

            it("doesn't send the user to it once it has closed", async () => {
                stripeMock.checkout.sessions.retrieve.mockResolvedValue({
                    id: "cs_open",
                    status: "expired",
                    created: 100,
                    url: null,
                });

                await expect(
                    startSubscriptionCheckout(baseInput),
                ).rejects.toMatchObject({ code: "checkout_in_progress" });
            });

            it("says the user is subscribed once it has been paid", async () => {
                stripeMock.checkout.sessions.retrieve.mockResolvedValue({
                    id: "cs_open",
                    status: "complete",
                    created: 100,
                    url: null,
                });
                stripeMock.checkout.sessions.expire.mockRejectedValue(
                    new Error("not open"),
                );
                stripeMock.subscriptions.list
                    .mockResolvedValueOnce({ data: [] })
                    .mockResolvedValue({
                        data: [{ id: "sub_paid", status: "active" }],
                    });

                await expect(
                    startSubscriptionCheckout(baseInput),
                ).rejects.toMatchObject({ code: "already_subscribed" });
            });
        });

        it("still errors when the still-open prior session has no URL to reopen", async () => {
            queriesMock.createFoundingMemberReservation.mockResolvedValue({
                kind: "already_reserved",
                existing: {
                    id: "fmr_stale",
                    stripeCheckoutSessionId: "cs_open",
                },
            });
            stripeMock.checkout.sessions.retrieve.mockResolvedValue({
                id: "cs_open",
                status: "open",
                url: null,
            });

            await expect(
                startSubscriptionCheckout({ ...baseInput, country: "US" }),
            ).rejects.toMatchObject({ code: "checkout_in_progress" });

            expect(
                queriesMock.releaseFoundingMemberReservation,
            ).not.toHaveBeenCalled();
            expect(stripeMock.checkout.sessions.create).not.toHaveBeenCalled();
        });

        it("mirrors an already-paid prior session instead of releasing it", async () => {
            queriesMock.createFoundingMemberReservation.mockResolvedValue({
                kind: "already_reserved",
                existing: {
                    id: "fmr_stale",
                    stripeCheckoutSessionId: "cs_paid",
                },
            });
            stripeMock.checkout.sessions.retrieve.mockResolvedValue({
                id: "cs_paid",
                status: "complete",
            });

            await expect(
                startSubscriptionCheckout({ ...baseInput, country: "US" }),
            ).rejects.toMatchObject({ code: "already_subscribed" });

            expect(mirrorMock.mirrorCheckoutSession).toHaveBeenCalledWith(
                expect.objectContaining({ id: "cs_paid", status: "complete" }),
            );
            expect(
                queriesMock.releaseFoundingMemberReservation,
            ).not.toHaveBeenCalled();
            expect(stripeMock.checkout.sessions.create).not.toHaveBeenCalled();
        });

        it("falls back to standard pricing when a retry after release still finds no capacity", async () => {
            queriesMock.createFoundingMemberReservation
                .mockResolvedValueOnce({
                    kind: "already_reserved",
                    existing: {
                        id: "fmr_stale",
                        stripeCheckoutSessionId: "cs_stale",
                    },
                })
                .mockResolvedValueOnce({ kind: "unavailable" });
            stripeMock.checkout.sessions.retrieve.mockResolvedValue({
                id: "cs_stale",
                status: "expired",
            });
            pricingMock.resolvePrice
                .mockReturnValueOnce({ currency: "usd", priceId: "price_usd" })
                .mockReturnValueOnce({
                    currency: "usd",
                    priceId: "price_usd_standard",
                });

            await startSubscriptionCheckout({ ...baseInput, country: "US" });

            expect(stripeMock.checkout.sessions.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    line_items: [{ price: "price_usd_standard", quantity: 1 }],
                }),
                expect.any(Object),
            );
        });
    });
});
