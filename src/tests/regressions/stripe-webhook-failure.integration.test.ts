/**
 * Recording a failed Stripe event assigned text to the enum `status` column,
 * so Postgres rejected the update. The failure was never counted, the rest
 * of the claimed batch was abandoned, and paid customers stayed on trial.
 */

import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import { stripeWebhookEvents } from "@/db/schema";
import {
    createMigratedTestDatabase,
    getTestDatabaseUrl,
    type TestPostgresDatabase,
} from "@/tests/integration/postgres";

const { dbProxy, dbRef, handleStripeWebhook } = vi.hoisted(() => {
    const ref: { current: Record<PropertyKey, unknown> | null } = {
        current: null,
    };
    const proxy = new Proxy(
        {},
        {
            get: (_target, property: string | symbol) => {
                const current = ref.current;
                if (!current) {
                    throw new Error("test database was not initialized");
                }
                const value = current[property];
                return typeof value === "function"
                    ? value.bind(current)
                    : value;
            },
        },
    );
    return { dbProxy: proxy, dbRef: ref, handleStripeWebhook: vi.fn() };
});

vi.mock("@/db", () => ({ db: dbProxy }));
vi.mock("@/lib/posthog-server", () => ({ captureServerException: vi.fn() }));
vi.mock("@/lib/hosted/billing/webhook", () => ({ handleStripeWebhook }));

import {
    enqueueStripeWebhookEvent,
    failStripeWebhookEvent,
} from "@/db/queries/billing";
import { processStripeWebhookInbox } from "@/lib/hosted/billing/webhook-inbox";

const testDatabaseUrl = getTestDatabaseUrl();
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("failed Stripe events PostgreSQL integration", () => {
    let database: TestPostgresDatabase | null = null;

    beforeAll(async () => {
        database = await createMigratedTestDatabase(
            testDatabaseUrl ?? "",
            "stripe_webhook_failure",
        );
        dbRef.current = database.db as unknown as Record<PropertyKey, unknown>;
    }, 120_000);

    afterAll(async () => {
        dbRef.current = null;
        await database?.dispose();
    }, 30_000);

    beforeEach(async () => {
        await database?.db.delete(stripeWebhookEvents);
        for (const eventId of ["evt_bad", "evt_good"]) {
            await enqueueStripeWebhookEvent({
                eventId,
                type: "invoice.paid",
                eventCreatedAt: new Date("2026-07-01T00:00:00.000Z"),
                payload: {},
            });
        }
        handleStripeWebhook.mockImplementation(async ({ id }) => {
            if (id === "evt_bad") throw new Error("cannot mirror this one");
        });
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    const events = async () => {
        const rows = (await database?.db.select().from(stripeWebhookEvents))
            ?.map(({ eventId, status, attempts, lastError }) => ({
                eventId,
                status,
                attempts,
                lastError,
            }))
            .sort((a, b) => a.eventId.localeCompare(b.eventId));
        return rows ?? [];
    };

    it("requeues the failed event and still processes the others", async () => {
        await expect(processStripeWebhookInbox()).resolves.toEqual({
            claimed: 2,
            completed: 1,
            retried: 1,
            failed: 0,
        });
        expect(await events()).toEqual([
            {
                eventId: "evt_bad",
                status: "pending",
                attempts: 1,
                lastError: "cannot mirror this one",
            },
            {
                eventId: "evt_good",
                status: "completed",
                attempts: 0,
                lastError: null,
            },
        ]);
    });

    it("gives up after the last attempt", async () => {
        await database?.db
            .update(stripeWebhookEvents)
            .set({ status: "processing", claimToken: "claim", attempts: 4 });

        await expect(
            failStripeWebhookEvent({
                eventId: "evt_bad",
                claimToken: "claim",
                errorMessage: "still broken",
                maxAttempts: 5,
                retryAt: new Date(),
            }),
        ).resolves.toEqual({ status: "failed", attempts: 5 });
    });
});
