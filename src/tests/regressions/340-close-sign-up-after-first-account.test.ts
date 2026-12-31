/**
 * Regression test for issue #340:
 *   "close sign-up after the first account on fresh installs"
 *
 * One-click platforms put a self-host instance on a public URL right away,
 * so open sign-up let anyone who found it create an account. With
 * `DISABLE_REGISTRATION` unset, a fresh self-host install now closes
 * sign-up once the first account exists. "Existing" is decided once, when
 * the `instance_settings` row is created (first boot of this version):
 * accounts present then mean an existing install, which keeps open
 * sign-up. An explicit `DISABLE_REGISTRATION` always wins, and hosted
 * (`IS_HOSTED=true`) stays open without reading instance state.
 *
 * The SQL behind `ensureInstanceSettings` / `claimFirstAccountSignUp` is
 * exercised against PostgreSQL in
 * `340-close-sign-up-after-first-account.integration.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { envMock, queries } = vi.hoisted(() => ({
    envMock: {
        IS_HOSTED: false,
        DISABLE_REGISTRATION: undefined as boolean | undefined,
    },
    queries: {
        ensureInstanceSettings: vi.fn(),
        claimFirstAccountSignUp: vi.fn(),
    },
}));

vi.mock("@/lib/env", () => ({ env: envMock }));
vi.mock("@/db/queries/instance-settings", () => queries);

import {
    claimSignUp,
    envSignUpStatus,
    getSignUpStatus,
    instanceSignUpStatus,
    recordInstanceSignUpDefault,
} from "@/lib/sign-up-policy";

function instance(closeSignUpAfterFirstAccount: boolean, hasAccounts: boolean) {
    queries.ensureInstanceSettings.mockResolvedValue({
        closeSignUpAfterFirstAccount,
        hasAccounts,
    });
}

beforeEach(() => {
    envMock.IS_HOSTED = false;
    envMock.DISABLE_REGISTRATION = undefined;
    queries.ensureInstanceSettings.mockReset();
    queries.claimFirstAccountSignUp.mockReset();
});

describe("#340 fresh self-host install", () => {
    it("is open until the first account exists", async () => {
        instance(true, false);
        await expect(getSignUpStatus()).resolves.toEqual({
            open: true,
            reason: "awaiting-first-account",
        });
    });

    it("closes once the first account exists", async () => {
        instance(true, true);
        await expect(getSignUpStatus()).resolves.toEqual({
            open: false,
            reason: "first-account-exists",
        });
    });

    it("lets a sign-up through only when it wins the first-account claim", async () => {
        instance(true, false);
        queries.claimFirstAccountSignUp.mockResolvedValueOnce(true);
        await expect(claimSignUp()).resolves.toBe(true);

        queries.claimFirstAccountSignUp.mockResolvedValueOnce(false);
        await expect(claimSignUp()).resolves.toBe(false);
        expect(queries.claimFirstAccountSignUp).toHaveBeenCalledTimes(2);
    });
});

describe("#340 existing self-host install", () => {
    it("keeps sign-up open", async () => {
        instance(false, true);
        await expect(getSignUpStatus()).resolves.toEqual({
            open: true,
            reason: "existing-install",
        });
    });

    it("accepts new accounts without taking the first-account claim", async () => {
        instance(false, true);
        await expect(claimSignUp()).resolves.toBe(true);
        expect(queries.claimFirstAccountSignUp).not.toHaveBeenCalled();
    });

    it("stays open even if every account is later deleted", () => {
        expect(
            instanceSignUpStatus({
                closeSignUpAfterFirstAccount: false,
                hasAccounts: false,
            }),
        ).toEqual({ open: true, reason: "existing-install" });
    });
});

describe("#340 explicit DISABLE_REGISTRATION override", () => {
    it("false keeps a fresh install open after the first account", async () => {
        envMock.DISABLE_REGISTRATION = false;
        instance(true, true);
        await expect(getSignUpStatus()).resolves.toEqual({
            open: true,
            reason: "env-open",
        });
        await expect(claimSignUp()).resolves.toBe(true);
        expect(queries.ensureInstanceSettings).not.toHaveBeenCalled();
        expect(queries.claimFirstAccountSignUp).not.toHaveBeenCalled();
    });

    it("true closes sign-up, including the first account", async () => {
        envMock.DISABLE_REGISTRATION = true;
        instance(true, false);
        await expect(getSignUpStatus()).resolves.toEqual({
            open: false,
            reason: "env-closed",
        });
        await expect(claimSignUp()).resolves.toBe(false);
        expect(queries.claimFirstAccountSignUp).not.toHaveBeenCalled();
    });

    it("true closes an existing install too", async () => {
        envMock.DISABLE_REGISTRATION = true;
        instance(false, true);
        await expect(getSignUpStatus()).resolves.toMatchObject({
            open: false,
        });
    });
});

describe("#340 hosted", () => {
    beforeEach(() => {
        envMock.IS_HOSTED = true;
    });

    it("stays open and never reads or writes instance state", async () => {
        instance(true, true);
        await expect(getSignUpStatus()).resolves.toEqual({
            open: true,
            reason: "hosted",
        });
        await expect(claimSignUp()).resolves.toBe(true);
        await recordInstanceSignUpDefault();
        expect(queries.ensureInstanceSettings).not.toHaveBeenCalled();
        expect(queries.claimFirstAccountSignUp).not.toHaveBeenCalled();
    });

    it("still honours DISABLE_REGISTRATION=true", () => {
        expect(
            envSignUpStatus({ IS_HOSTED: true, DISABLE_REGISTRATION: true }),
        ).toEqual({ open: false, reason: "env-closed" });
    });
});

describe("#340 boot hook", () => {
    it("records the fresh/existing decision on self-host even when DISABLE_REGISTRATION is set", async () => {
        envMock.DISABLE_REGISTRATION = true;
        instance(false, true);
        await recordInstanceSignUpDefault();
        expect(queries.ensureInstanceSettings).toHaveBeenCalledTimes(1);
    });
});
