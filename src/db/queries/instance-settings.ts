import { sql } from "drizzle-orm";
import { db } from "@/db";
import { instanceSettings, users } from "@/db/schema";

/** Primary key of the single `instance_settings` row. */
export const INSTANCE_SETTINGS_ID = "instance";

/**
 * How long a first-account claim blocks other sign-ups while no account
 * exists yet. Bounds the lockout if the claiming sign-up fails after the
 * claim, without reopening the race for a sign-up still in flight.
 */
export const FIRST_ACCOUNT_CLAIM_TTL_MS = 60_000;

/** The parts of the instance row sign-up decisions read. */
export interface InstanceSignUpState {
    closeSignUpAfterFirstAccount: boolean;
    hasAccounts: boolean;
}

function rowsOf<T>(result: unknown): T[] {
    if (Array.isArray(result)) return result as T[];
    return ((result as { rows?: T[] }).rows ?? []) as T[];
}

/**
 * Creates the instance row if it does not exist yet and returns the sign-up
 * state. The first call decides whether this is a fresh install: an empty
 * users table means sign-up closes after the first account, existing
 * accounts mean the install keeps open sign-up. Later calls never change
 * that decision. Safe to call concurrently from several processes.
 */
export async function ensureInstanceSettings(
    now: Date = new Date(),
): Promise<InstanceSignUpState> {
    const nowIso = now.toISOString();
    await db.execute(sql`
        insert into ${instanceSettings}
            (id, close_sign_up_after_first_account, created_at, updated_at)
        select
            ${INSTANCE_SETTINGS_ID},
            not exists (select 1 from ${users}),
            ${nowIso}::timestamp,
            ${nowIso}::timestamp
        on conflict (id) do nothing
    `);

    const result = await db.execute(sql`
        select
            close_sign_up_after_first_account,
            exists (select 1 from ${users}) as has_accounts
        from ${instanceSettings}
        where id = ${INSTANCE_SETTINGS_ID}
    `);
    const row = rowsOf<{
        close_sign_up_after_first_account: boolean;
        has_accounts: boolean;
    }>(result)[0];
    if (!row) {
        throw new Error("instance_settings row missing after insert");
    }
    return {
        closeSignUpAfterFirstAccount: row.close_sign_up_after_first_account,
        hasAccounts: row.has_accounts,
    };
}

/**
 * Claims the single first-account sign-up on a fresh install. Succeeds only
 * while no account exists and no other claim was made in the last
 * `FIRST_ACCOUNT_CLAIM_TTL_MS`; the row lock serializes concurrent claims,
 * so at most one of them wins. Returns false when the claim is refused.
 */
export async function claimFirstAccountSignUp(
    now: Date = new Date(),
): Promise<boolean> {
    const nowIso = now.toISOString();
    const staleBeforeIso = new Date(
        now.getTime() - FIRST_ACCOUNT_CLAIM_TTL_MS,
    ).toISOString();
    const result = await db.execute(sql`
        update ${instanceSettings}
        set
            first_account_claimed_at = ${nowIso}::timestamp,
            updated_at = ${nowIso}::timestamp
        where id = ${INSTANCE_SETTINGS_ID}
            and close_sign_up_after_first_account
            and not exists (select 1 from ${users})
            and (
                first_account_claimed_at is null
                or first_account_claimed_at < ${staleBeforeIso}::timestamp
            )
        returning id
    `);
    return rowsOf<{ id: string }>(result).length > 0;
}
