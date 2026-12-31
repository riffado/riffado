"use client";

import type * as React from "react";
import { SettingsGroup } from "@/components/settings/section-header";
import { SettingsCard } from "@/components/settings/settings-card";
import type { SignUpReason, SignUpStatus } from "@/types/sign-up";

function EnvValue({ children }: { children: React.ReactNode }) {
    return (
        <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-small text-strong">
            {children}
        </code>
    );
}

const OPEN_SETTING = <EnvValue>DISABLE_REGISTRATION=false</EnvValue>;
const CLOSED_SETTING = <EnvValue>DISABLE_REGISTRATION=true</EnvValue>;

const COPY: Record<
    Exclude<SignUpReason, "hosted">,
    { explanation: React.ReactNode; change: React.ReactNode }
> = {
    "first-account-exists": {
        explanation:
            "New accounts were turned off once the first account was created on this server",
        change: <>To let others sign up, set {OPEN_SETTING}</>,
    },
    "awaiting-first-account": {
        explanation:
            "The first account created here closes sign-ups for everyone else",
        change: <>To keep sign-ups open, set {OPEN_SETTING}</>,
    },
    "existing-install": {
        explanation:
            "Anyone who can reach this server can create an account. This server had accounts before sign-ups started closing by default, so they stay open",
        change: <>To close them, set {CLOSED_SETTING}</>,
    },
    "env-closed": {
        explanation: (
            <>Turned off with {CLOSED_SETTING} in the server's environment</>
        ),
        change: <>To let others sign up, set {OPEN_SETTING}</>,
    },
    "env-open": {
        explanation: (
            <>
                Anyone who can reach this server can create an account. Kept
                open by <EnvValue>DISABLE_REGISTRATION</EnvValue> in the
                server's environment
            </>
        ),
        change: <>To close them, set {CLOSED_SETTING}</>,
    },
};

/**
 * Self-host only: whether new accounts can be created on this server, why,
 * and which environment variable changes it. Read-only; the value comes
 * from the server's environment and first-boot state.
 */
export function SignUpSection({ status }: { status: SignUpStatus }) {
    if (status.reason === "hosted") return null;
    const copy = COPY[status.reason];
    return (
        <SettingsGroup
            title="Sign-ups"
            description="Who can create an account on this server"
            anchorId="settings-sign-up"
        >
            <SettingsCard
                tone="quiet"
                title={status.open ? "Open" : "Closed"}
                description={copy.explanation}
            >
                <p className="text-ui text-subtle">
                    {copy.change} in the server's environment variables and
                    restart Riffado
                </p>
            </SettingsCard>
        </SettingsGroup>
    );
}
