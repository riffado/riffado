/**
 * PostgreSQL integration test for issue #340: the fresh/existing decision
 * in `ensureInstanceSettings` and the single first-account claim in
 * `claimFirstAccountSignUp`, run against real migrations.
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
import { instanceSettings, users } from "@/db/schema";
import {
    createMigratedTestDatabase,
    getTestDatabaseUrl,
    type TestPostgresDatabase,
} from "@/tests/integration/postgres";

const { dbProxy, dbRef } = vi.hoisted(() => {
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
    return { dbProxy: proxy, dbRef: ref };
});

vi.mock("@/db", () => ({ db: dbProxy }));

import {
    claimFirstAccountSignUp,
    ensureInstanceSettings,
    FIRST_ACCOUNT_CLAIM_TTL_MS,
} from "@/db/queries/instance-settings";

const testDatabaseUrl = getTestDatabaseUrl();
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("#340 instance_settings PostgreSQL integration", () => {
    let database: TestPostgresDatabase | null = null;

    const db = () => {
        if (!database) throw new Error("test database was not initialized");
        return database.db;
    };

    const addUser = (id: string) =>
        db()
            .insert(users)
            .values({ id, email: `${id}@example.com` });

    beforeAll(async () => {
        database = await createMigratedTestDatabase(
            testDatabaseUrl ?? "",
            "instance_settings",
        );
        dbRef.current = database.db as unknown as Record<PropertyKey, unknown>;
    }, 120_000);

    afterAll(async () => {
        dbRef.current = null;
        await database?.dispose();
    }, 30_000);

    beforeEach(async () => {
        await db().delete(instanceSettings);
        await db().delete(users);
    });

    it("marks an install with no accounts as fresh", async () => {
        await expect(ensureInstanceSettings()).resolves.toEqual({
            closeSignUpAfterFirstAccount: true,
            hasAccounts: false,
        });
    });

    it("marks an install that already has accounts as existing", async () => {
        await addUser("existing-1");
        await expect(ensureInstanceSettings()).resolves.toEqual({
            closeSignUpAfterFirstAccount: false,
            hasAccounts: true,
        });
    });

    it("keeps the first decision when accounts appear later", async () => {
        await ensureInstanceSettings();
        await addUser("first");
        await expect(ensureInstanceSettings()).resolves.toEqual({
            closeSignUpAfterFirstAccount: true,
            hasAccounts: true,
        });
    });

    it("creates exactly one row under concurrent first boots", async () => {
        const results = await Promise.all(
            Array.from({ length: 8 }, () => ensureInstanceSettings()),
        );
        expect(
            new Set(results.map((r) => r.closeSignUpAfterFirstAccount)),
        ).toEqual(new Set([true]));
        const rows = await db().select().from(instanceSettings);
        expect(rows).toHaveLength(1);
    });

    it("lets exactly one of several concurrent sign-ups claim the first account", async () => {
        await ensureInstanceSettings();
        const claims = await Promise.all(
            Array.from({ length: 8 }, () => claimFirstAccountSignUp()),
        );
        expect(claims.filter(Boolean)).toHaveLength(1);
    });

    it("refuses a claim once the first account exists", async () => {
        await ensureInstanceSettings();
        await expect(claimFirstAccountSignUp()).resolves.toBe(true);
        await addUser("first");
        const later = new Date(Date.now() + FIRST_ACCOUNT_CLAIM_TTL_MS * 2);
        await expect(claimFirstAccountSignUp(later)).resolves.toBe(false);
    });

    it("frees a stale claim whose sign-up never created the account", async () => {
        const start = new Date("2026-12-01T10:00:00.000Z");
        await ensureInstanceSettings(start);
        await expect(claimFirstAccountSignUp(start)).resolves.toBe(true);

        const withinTtl = new Date(
            start.getTime() + FIRST_ACCOUNT_CLAIM_TTL_MS - 1_000,
        );
        await expect(claimFirstAccountSignUp(withinTtl)).resolves.toBe(false);

        const afterTtl = new Date(
            start.getTime() + FIRST_ACCOUNT_CLAIM_TTL_MS + 1_000,
        );
        await expect(claimFirstAccountSignUp(afterTtl)).resolves.toBe(true);
    });

    it("never claims on an existing install", async () => {
        await addUser("existing-1");
        await ensureInstanceSettings();
        await db().delete(users);
        await expect(claimFirstAccountSignUp()).resolves.toBe(false);
    });
});
