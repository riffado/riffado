"use client";

import type * as React from "react";
import type { RecorderDevice } from "@/types/device";
import type { SettingsPage } from "@/types/settings";
import type { SignUpStatus } from "@/types/sign-up";
import { ApiKeysSection } from "./settings/api-keys-section";
import { WebhooksSection } from "./settings/webhooks-section";
import { SECTION_LOCATION } from "./settings-nav-config";
import {
    type AccountInfo,
    AccountSection,
} from "./settings-sections/account-section";
import { BillingSection } from "./settings-sections/billing-section";
import { DevSection } from "./settings-sections/dev-section";
import { DisplaySection } from "./settings-sections/display-section";
import { ExportSection } from "./settings-sections/export-section";
import { NotificationsSection } from "./settings-sections/notifications-section";
import { PlaudAccountSection } from "./settings-sections/plaud-account-section";
import { PlaybackSection } from "./settings-sections/playback-section";
import { PromptManager } from "./settings-sections/prompt-manager";
import {
    type Provider,
    ProvidersSection,
} from "./settings-sections/providers-section";
import { RecordersList } from "./settings-sections/recorders-list";
import { SignUpSection } from "./settings-sections/sign-up-section";
import { StorageSection } from "./settings-sections/storage-section";
import { SummarySection } from "./settings-sections/summary-section";
import { SyncSection } from "./settings-sections/sync-section";
import { TranscriptionSection } from "./settings-sections/transcription-section";

interface SettingsContentProps {
    page: SettingsPage;
    /** Shared provider list for AI for summaries and Transcription; null while loading. */
    providers: Provider[] | null;
    /** Receives the provider list re-read after a change. */
    onProvidersChange: (providers: Provider[]) => void;
    /** True when the provider list could not be loaded. */
    providersLoadFailed?: boolean;
    /** Retries loading the provider list. */
    onRetryProviders?: () => void;
    isHosted?: boolean;
    /** Recorders linked to the Plaud account, for Recorders. */
    devices?: RecorderDevice[];
    /** Last successful Plaud sync (ISO string), or null. */
    plaudLastSyncAt?: string | null;
    /** False hides the sync options on Recorders until Plaud is connected. */
    hasPlaudConnection?: boolean;
    /** Forwarded to `PlaudAccountSection`; see its prop doc. */
    onPlaudReconnected?: () => void;
    /** Forwarded to `PlaudAccountSection` as `onDisconnected`. */
    onPlaudDisconnected?: () => void;
    /** The signed-in user, for Account. Server-supplied. */
    account?: AccountInfo;
    /**
     * True when this instance can mail the confirmation an email change
     * needs. Server-computed; false shows the email read-only.
     */
    canChangeEmail?: boolean;
    /**
     * Whether this self-host server accepts new accounts, shown on Server &
     * storage. Null on hosted, where the section is hidden.
     */
    signUp?: SignUpStatus | null;
    /** Opens another settings page (Account links to Plan & usage). */
    onNavigate?: (page: SettingsPage) => void;
}

/** Scroll target for an old section id that now lives inside a page. */
function Anchor({
    section,
    children,
}: {
    section: keyof typeof SECTION_LOCATION;
    children: React.ReactNode;
}) {
    return (
        <div id={SECTION_LOCATION[section].anchor} className="scroll-mt-10">
            {children}
        </div>
    );
}

/**
 * The sections that make up one settings page. Pages that merge several
 * old sections render all of them, in order, with every control intact.
 */
export function SettingsContent({
    page,
    providers,
    onProvidersChange,
    providersLoadFailed,
    onRetryProviders,
    isHosted = false,
    devices = [],
    plaudLastSyncAt = null,
    hasPlaudConnection = false,
    onPlaudReconnected,
    onPlaudDisconnected,
    account = { name: "", email: "" },
    canChangeEmail = false,
    signUp = null,
    onNavigate,
}: SettingsContentProps) {
    switch (page) {
        case "plan":
            if (!isHosted) return null;
            return <BillingSection />;
        case "account":
            return (
                <AccountSection
                    account={account}
                    canChangeEmail={canChangeEmail}
                    isHosted={isHosted}
                    onNavigate={onNavigate}
                />
            );
        case "recorders":
            return (
                <>
                    <Anchor section="plaud-account">
                        <PlaudAccountSection
                            onReconnected={onPlaudReconnected}
                            onDisconnected={onPlaudDisconnected}
                            lastSyncAt={plaudLastSyncAt}
                        />
                        {hasPlaudConnection ? null : (
                            <Anchor section="sync">
                                <p className="mt-3 text-ui text-subtle">
                                    Sync options appear once Plaud is connected
                                </p>
                            </Anchor>
                        )}
                    </Anchor>
                    <RecordersList devices={devices} />
                    {hasPlaudConnection ? (
                        <Anchor section="sync">
                            <SyncSection />
                        </Anchor>
                    ) : null}
                </>
            );
        case "transcription":
            return (
                <TranscriptionSection
                    providers={providers}
                    onProvidersChange={onProvidersChange}
                    isHosted={isHosted}
                />
            );
        case "ai":
            return (
                <>
                    <Anchor section="providers">
                        <ProvidersSection
                            providers={providers}
                            onProvidersChange={onProvidersChange}
                            loadFailed={providersLoadFailed}
                            onRetry={onRetryProviders}
                            isHosted={isHosted}
                        />
                    </Anchor>
                    <Anchor section="summary">
                        <SummarySection providers={providers} />
                    </Anchor>
                    <PromptManager />
                </>
            );
        case "storage":
            return (
                <>
                    <StorageSection isHosted={isHosted} />
                    {signUp && !isHosted ? (
                        <SignUpSection status={signUp} />
                    ) : null}
                </>
            );
        case "api":
            return (
                <>
                    <Anchor section="api-keys">
                        <ApiKeysSection />
                    </Anchor>
                    <Anchor section="webhooks">
                        <WebhooksSection />
                    </Anchor>
                </>
            );
        case "export":
            return <ExportSection />;
        case "preferences":
            return (
                <>
                    <Anchor section="playback">
                        <PlaybackSection />
                    </Anchor>
                    <Anchor section="display">
                        <DisplaySection />
                    </Anchor>
                    <Anchor section="notifications">
                        <NotificationsSection />
                    </Anchor>
                </>
            );
        case "dev":
            if (process.env.NODE_ENV === "production") return null;
            return <DevSection />;
        default:
            return null;
    }
}
