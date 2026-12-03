/**
 * Why sign-up is open or closed. Settings shows a different explanation
 * (and a different way to change it) for each.
 */
export type SignUpReason =
    /** `DISABLE_REGISTRATION=true`. */
    | "env-closed"
    /** `DISABLE_REGISTRATION` set to anything other than `true`. */
    | "env-open"
    /** Hosted instance with `DISABLE_REGISTRATION` unset. */
    | "hosted"
    /** Self-host that had accounts when this setting first ran. */
    | "existing-install"
    /** Fresh self-host install with no account yet. */
    | "awaiting-first-account"
    /** Fresh self-host install whose first account exists. */
    | "first-account-exists";

/** Whether new accounts can be created on this instance, and why. */
export interface SignUpStatus {
    open: boolean;
    reason: SignUpReason;
}
