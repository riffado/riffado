import {
    claimFirstAccountSignUp,
    ensureInstanceSettings,
    type InstanceSignUpState,
} from "@/db/queries/instance-settings";
import { env } from "@/lib/env";
import type { SignUpStatus } from "@/types/sign-up";

export type { SignUpReason, SignUpStatus } from "@/types/sign-up";

interface SignUpEnv {
    IS_HOSTED: boolean;
    DISABLE_REGISTRATION: boolean | undefined;
}

/**
 * The decision the environment makes on its own, or null when it is left
 * to the instance (self-host with `DISABLE_REGISTRATION` unset). An
 * explicit `DISABLE_REGISTRATION` always wins; hosted stays open by
 * default and never reads instance state.
 */
export function envSignUpStatus(config: SignUpEnv): SignUpStatus | null {
    if (config.DISABLE_REGISTRATION === true) {
        return { open: false, reason: "env-closed" };
    }
    if (config.DISABLE_REGISTRATION === false) {
        return { open: true, reason: "env-open" };
    }
    if (config.IS_HOSTED) return { open: true, reason: "hosted" };
    return null;
}

/** Sign-up status of a self-host instance left on the default. */
export function instanceSignUpStatus(state: InstanceSignUpState): SignUpStatus {
    if (!state.closeSignUpAfterFirstAccount) {
        return { open: true, reason: "existing-install" };
    }
    return state.hasAccounts
        ? { open: false, reason: "first-account-exists" }
        : { open: true, reason: "awaiting-first-account" };
}

/** Whether new accounts can be created right now, and why. */
export async function getSignUpStatus(): Promise<SignUpStatus> {
    const fixed = envSignUpStatus(env);
    if (fixed) return fixed;
    return instanceSignUpStatus(await ensureInstanceSettings());
}

/**
 * Called just before a user row is inserted. Returns false when the new
 * account must be refused. On a fresh self-host install this takes the
 * single first-account claim, so two sign-ups racing on an empty instance
 * cannot both get through.
 */
export async function claimSignUp(): Promise<boolean> {
    const fixed = envSignUpStatus(env);
    if (fixed) return fixed.open;
    const state = await ensureInstanceSettings();
    if (!state.closeSignUpAfterFirstAccount) return true;
    return claimFirstAccountSignUp();
}

/**
 * Records at boot whether this self-host install is fresh, so the decision
 * reflects the accounts present before anyone can sign up. Runs even when
 * `DISABLE_REGISTRATION` is set, so removing it later falls back to the
 * decision made on first boot. No-op on hosted.
 */
export async function recordInstanceSignUpDefault(): Promise<void> {
    if (env.IS_HOSTED) return;
    await ensureInstanceSettings();
}
