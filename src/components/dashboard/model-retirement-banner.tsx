"use client";

import { X } from "lucide-react";
import { useId, useState } from "react";
import { EditProviderDialog } from "@/components/settings/edit-provider-dialog";
import type { Provider } from "@/components/settings-sections/providers-section";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { useModelRetirement } from "@/hooks/use-model-retirement";

const DISMISS_KEY = "riffado-model-retirement-dismissed";

function wasDismissed(key: string): boolean {
    try {
        return localStorage.getItem(key) === "1";
    } catch {
        return false;
    }
}

function rememberDismissal(key: string) {
    try {
        localStorage.setItem(key, "1");
    } catch {
        return;
    }
}

interface ModelRetirementBannerProps {
    /** The user's providers, as the server listed them. */
    providers: Provider[];
    isHosted: boolean;
    /** Called after the provider was saved or deleted, to re-read the list. */
    onChanged: () => void;
}

/**
 * Library notice that OpenAI is retiring the model saved for summaries and
 * titles. Its button opens the Edit provider dialog; nothing changes until
 * the user saves there. A dismissal is stored in the browser per provider,
 * model and stage, so the notice returns a week before the shutdown and
 * once more after it.
 */
export function ModelRetirementBanner({
    providers,
    isHosted,
    onChanged,
}: ModelRetirementBannerProps) {
    const titleId = useId();
    const current = useModelRetirement(providers);
    const [dismissedKey, setDismissedKey] = useState<string | null>(null);
    const [editing, setEditing] = useState<Provider | null>(null);
    const [open, setOpen] = useState(false);

    const key =
        current &&
        `${DISMISS_KEY}:${current.provider.id}:${current.retirement.model}:${current.notice.stage}`;
    const visible = key !== null && dismissedKey !== key && !wasDismissed(key);

    return (
        <>
            {current && visible && (
                <section aria-labelledby={titleId} className="pb-2.5 lg:px-2.5">
                    <div className="squircle flex gap-3 rounded-[var(--radius-item)] border border-accent bg-card p-3.5 dark:border-border">
                        <div className="flex w-2 shrink-0 pt-1.5">
                            <StatusDot
                                tone={
                                    current.notice.stage === "ended"
                                        ? "attention"
                                        : "working"
                                }
                            />
                        </div>
                        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                            <div className="flex flex-col gap-0.75">
                                <p
                                    id={titleId}
                                    className="text-ui font-semibold text-strong"
                                >
                                    {current.notice.title}
                                </p>
                                <p className="text-small text-subtle">
                                    {current.notice.body}
                                </p>
                            </div>
                            <Button
                                variant="ink"
                                size="compact"
                                onClick={() => {
                                    setEditing(current.provider);
                                    setOpen(true);
                                }}
                                className="w-fit"
                            >
                                Choose a model
                            </Button>
                        </div>
                        <Button
                            variant="ghost"
                            size="icon-compact"
                            onClick={() => {
                                rememberDismissal(key);
                                setDismissedKey(key);
                            }}
                            className="-mt-1 -mr-1 shrink-0 text-muted-foreground hover:text-foreground dark:hover:bg-border"
                            aria-label="Dismiss model notice"
                        >
                            <X className="size-4" />
                        </Button>
                    </div>
                </section>
            )}

            <EditProviderDialog
                open={open}
                onOpenChange={setOpen}
                provider={editing}
                isHosted={isHosted}
                providers={providers}
                onSuccess={onChanged}
            />
        </>
    );
}
