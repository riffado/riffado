/**
 * Regression test for issue #59:
 *   "Disable registration"
 *
 * The `DISABLE_REGISTRATION` env var lets self-host operators lock down
 * sign-ups on a closed instance. The actual security boundary is
 * better-auth's `emailAndPassword.disableSignUp` option -- the /register
 * page guard and the /login register-link hide are UX layered on top.
 *
 * This test verifies the env-schema contract for `DISABLE_REGISTRATION`.
 * Since #340 the variable is tri-state: unset leaves the decision to the
 * instance default (see `src/lib/sign-up-policy.ts`). The wiring into
 * `src/lib/auth.ts` (`emailAndPassword.disableSignUp`) is
 * a single field reference and is not asserted here -- importing `auth.ts`
 * in tests would pull in the Drizzle adapter and require a live DB.
 *
 * NEXT_PHASE is set so importing env.ts skips the runtime validation
 * (DATABASE_URL etc) we don't need here, and is restored in afterAll so
 * other tests sharing the worker aren't affected.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

type EnvSchema = typeof import("@/lib/env")["envSchema"];
let envSchema: EnvSchema;
let originalNextPhase: string | undefined;

beforeAll(async () => {
    originalNextPhase = process.env.NEXT_PHASE;
    process.env.NEXT_PHASE = "phase-production-build";
    ({ envSchema } = await import("@/lib/env"));
});

afterAll(() => {
    if (originalNextPhase === undefined) {
        delete process.env.NEXT_PHASE;
    } else {
        process.env.NEXT_PHASE = originalNextPhase;
    }
});

describe("issue #59: DISABLE_REGISTRATION env contract", () => {
    it("is undefined when unset or empty, leaving the instance default", () => {
        expect(envSchema.parse({}).DISABLE_REGISTRATION).toBeUndefined();
        expect(
            envSchema.parse({ DISABLE_REGISTRATION: "" }).DISABLE_REGISTRATION,
        ).toBeUndefined();
    });

    it("is false for any set string other than 'true'", () => {
        for (const v of ["false", "0", "1", "yes", "TRUE", "True"]) {
            const parsed = envSchema.parse({ DISABLE_REGISTRATION: v });
            expect(
                parsed.DISABLE_REGISTRATION,
                `value=${JSON.stringify(v)}`,
            ).toBe(false);
        }
    });

    it("is true only for the literal string 'true'", () => {
        const parsed = envSchema.parse({ DISABLE_REGISTRATION: "true" });
        expect(parsed.DISABLE_REGISTRATION).toBe(true);
    });
});
