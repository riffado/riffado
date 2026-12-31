/**
 * End-to-end check for issue #340: real `POST /api/auth/sign-up/email`
 * requests through the Better Auth instance in `src/lib/auth.ts`, against
 * a migrated PostgreSQL database. Covers the server-side boundary (the
 * `hooks.before` gate and `databaseHooks.user.create.before` claim), not
 * just the policy functions.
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

const { dbProxy, dbRef, envMock } = vi.hoisted(() => {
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
    return {
        dbProxy: proxy,
        dbRef: ref,
        envMock: {
            IS_HOSTED: false,
            DISABLE_REGISTRATION: undefined as boolean | undefined,
            BILLING_ENABLED: undefined as boolean | undefined,
            BILLING_TRIAL_DAYS: 14,
            BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0000",
            APP_URL: "http://localhost:3000",
            SMTP_HOST: undefined,
            SMTP_USER: undefined,
            SMTP_PASSWORD: undefined,
        },
    };
});

vi.mock("@/db", () => ({ db: dbProxy }));
vi.mock("@/lib/env", () => ({ env: envMock }));
vi.mock("@/lib/notifications/email", () => ({
    sendEmailChangeConfirm: vi.fn(),
    sendPasswordResetEmail: vi.fn(),
    sendVerifyEmail: vi.fn(),
}));
vi.mock("@/lib/hosted/billing/cycle-close", () => ({
    closeCycleForUser: vi.fn(),
}));

import { auth } from "@/lib/auth";

const testDatabaseUrl = getTestDatabaseUrl();
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

async function signUp(email: string) {
    const response = await auth.handler(
        new Request("http://localhost:3000/api/auth/sign-up/email", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Origin: "http://localhost:3000",
            },
            body: JSON.stringify({
                email,
                password: "correct horse battery",
                name: email.split("@")[0],
            }),
        }),
    );
    const body = (await response.json().catch(() => null)) as {
        code?: string;
    } | null;
    return { status: response.status, code: body?.code };
}

describeWithDatabase("#340 sign-up through Better Auth", () => {
    let database: TestPostgresDatabase | null = null;

    const db = () => {
        if (!database) throw new Error("test database was not initialized");
        return database.db;
    };

    const userCount = async () => (await db().select().from(users)).length;

    beforeAll(async () => {
        database = await createMigratedTestDatabase(
            testDatabaseUrl ?? "",
            "sign_up_e2e",
        );
        dbRef.current = database.db as unknown as Record<PropertyKey, unknown>;
    }, 120_000);

    afterAll(async () => {
        dbRef.current = null;
        await database?.dispose();
    }, 30_000);

    beforeEach(async () => {
        envMock.IS_HOSTED = false;
        envMock.DISABLE_REGISTRATION = undefined;
        await db().delete(instanceSettings);
        await db().delete(users);
    });

    it("fresh install: the first sign-up works, the second is refused", async () => {
        await expect(signUp("owner@example.com")).resolves.toMatchObject({
            status: 200,
        });
        await expect(signUp("stranger@example.com")).resolves.toEqual({
            status: 400,
            code: "EMAIL_PASSWORD_SIGN_UP_DISABLED",
        });
        expect(await userCount()).toBe(1);
    });

    it("fresh install: concurrent sign-ups create exactly one account", async () => {
        const results = await Promise.all(
            Array.from({ length: 5 }, (_, i) =>
                signUp(`racer${i}@example.com`),
            ),
        );
        expect(results.filter((r) => r.status === 200)).toHaveLength(1);
        expect(await userCount()).toBe(1);
    });

    it("existing install: sign-up stays open", async () => {
        await db()
            .insert(users)
            .values({ id: "existing", email: "existing@example.com" });
        await expect(signUp("second@example.com")).resolves.toMatchObject({
            status: 200,
        });
        await expect(signUp("third@example.com")).resolves.toMatchObject({
            status: 200,
        });
        expect(await userCount()).toBe(3);
    });

    it("DISABLE_REGISTRATION=false keeps a fresh install open", async () => {
        envMock.DISABLE_REGISTRATION = false;
        await signUp("owner@example.com");
        await expect(signUp("second@example.com")).resolves.toMatchObject({
            status: 200,
        });
        expect(await userCount()).toBe(2);
    });

    it("hosted: sign-up stays open and instance_settings is never written", async () => {
        envMock.IS_HOSTED = true;
        await signUp("a@example.com");
        await expect(signUp("b@example.com")).resolves.toMatchObject({
            status: 200,
        });
        expect(await userCount()).toBe(2);
        expect(await db().select().from(instanceSettings)).toHaveLength(0);
    });

    it("closed instance answers an existing email the same as a new one", async () => {
        await signUp("owner@example.com");
        await expect(signUp("owner@example.com")).resolves.toEqual({
            status: 400,
            code: "EMAIL_PASSWORD_SIGN_UP_DISABLED",
        });
    });
});
