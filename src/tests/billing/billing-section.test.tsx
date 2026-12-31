/**
 * @vitest-environment jsdom
 *
 * Coming back from a paid Checkout. Stripe's webhook is processed minutes
 * later, so the page used to say "Free trial" with a Subscribe button to
 * someone who had just paid.
 */

import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { success, error } = vi.hoisted(() => ({
    success: vi.fn(),
    error: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ toast: { success, error } }));

import { ConfirmDialogProvider } from "@/components/confirm-dialog";
import { BillingSection } from "@/components/settings-sections/billing-section";

const price = {
    currency: "usd",
    interval: "month",
    displayAmount: "9.00",
    available: true,
};
const TRIAL = {
    enabled: true,
    plan: "hosted_pro",
    planTransitionUntil: "2030-01-01T00:00:00.000Z",
    foundingMember: false,
    everPaidAt: null,
    grace: null,
    entitlements: {
        maxStorageBytes: 50 * 1024 ** 3,
        maxDevices: null,
        monthlyMynahSeconds: 54_000,
    },
    usage: {
        storageBytes: 0,
        monthlyMynahSecondsRemaining: 54_000,
        monthlyMynahGrantResetAt: null,
    },
    pricing: {
        monthly: {
            founding: { usd: null, eur: null },
            standard: { usd: price, eur: null },
        },
        annual: { usd: null, eur: null },
    },
    subscription: null,
};
const PAID = {
    ...TRIAL,
    subscription: {
        id: "sub_1",
        status: "active",
        nextPaymentAt: "2030-01-01T00:00:00.000Z",
        canceledAt: null,
        amountValue: "9.00",
        amountCurrency: "USD",
        interval: "1 month",
    },
};

/** What Stripe would say; the local plan only changes through a sync. */
let settled: boolean;
let mirrored: boolean;
let requests: string[];

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status });
}

function open(search: string) {
    window.history.replaceState(null, "", `/settings${search}#billing`);
    render(
        <ConfirmDialogProvider>
            <BillingSection />
        </ConfirmDialogProvider>,
    );
}

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const subscribeButton = () =>
    screen.queryByRole("button", { name: /Subscribe/ });

beforeEach(() => {
    vi.useFakeTimers();
    settled = false;
    mirrored = false;
    requests = [];
    success.mockReset();
    error.mockReset();
    vi.spyOn(global, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        requests.push(url);
        if (url === "/api/billing/sync") {
            mirrored = settled;
            return json({ active: settled });
        }
        if (url === "/api/billing/checkout") {
            mirrored = true;
            return json(
                {
                    error: "You're already subscribed, so nothing was charged",
                    details: { code: "subscription_not_canceled" },
                },
                409,
            );
        }
        return json(mirrored ? PAID : TRIAL);
    });
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it("shows the paid plan straight after paying", async () => {
    settled = true;
    open("?checkout=success");
    await settle();

    expect(screen.getByRole("heading", { name: "Riffado Pro" })).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(subscribeButton()).toBeNull();
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("#billing");
});

it("says the payment arrived while Stripe settles it, then shows the plan", async () => {
    open("?checkout=success");
    await settle();

    expect(screen.getByText(/^Payment received\./)).toBeTruthy();
    expect(screen.queryByText("Free trial")).toBeNull();
    expect(subscribeButton()).toBeNull();

    settled = true;
    await settle(5000);
    expect(screen.queryByText(/^Payment received\./)).toBeNull();
    expect(screen.getByText("Active")).toBeTruthy();
});

it("stops asking when no payment turns up", async () => {
    open("?checkout=success");
    await settle(10 * 60_000);

    expect(screen.getByRole("heading", { name: "Free trial" })).toBeTruthy();
    expect(subscribeButton()).toBeTruthy();
    const asked = requests.length;
    await settle(10 * 60_000);
    expect(requests).toHaveLength(asked);
});

it("leaves the trial page alone when nothing was paid", async () => {
    open("");
    await settle();

    expect(screen.getByRole("heading", { name: "Free trial" })).toBeTruthy();
    expect(requests).toEqual(["/api/billing/me"]);
});

it("shows the plan instead of an error when a second try finds it paid", async () => {
    open("");
    await settle();
    fireEvent.click(screen.getByLabelText(/Start Pro immediately/));
    fireEvent.click(subscribeButton() as HTMLElement);
    await settle();

    expect(success).toHaveBeenCalledWith(
        "You're already subscribed, so nothing was charged",
    );
    expect(error).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Riffado Pro" })).toBeTruthy();
});
