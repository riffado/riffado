"use client";

import { useEffect, useState } from "react";
import { summariesProviderId } from "@/components/settings/provider-form";
import type { Provider } from "@/components/settings-sections/providers-section";
import {
    type ModelRetirement,
    type ModelRetirementNotice,
    modelRetirementFor,
    modelRetirementNotice,
} from "@/lib/ai/retiring-models";

const CLOCK_TICK_MS = 60 * 60 * 1000;

/**
 * The notice for the provider that writes summaries and titles when OpenAI
 * is retiring its model, or null. Null on the server and the first render,
 * because the wording depends on the reader's local date. The date is read
 * again every hour and when the tab becomes visible.
 */
export function useModelRetirement(providers: Provider[]): {
    provider: Provider;
    retirement: ModelRetirement;
    notice: ModelRetirementNotice;
} | null {
    const [now, setNow] = useState<number | null>(null);
    useEffect(() => {
        const update = () => setNow(Date.now());
        const onVisibilityChange = () => {
            if (document.visibilityState === "visible") update();
        };
        update();
        const timer = window.setInterval(update, CLOCK_TICK_MS);
        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener(
                "visibilitychange",
                onVisibilityChange,
            );
        };
    }, []);

    if (now === null) return null;
    const id = summariesProviderId(providers);
    const provider = providers.find((p) => p.id === id);
    const retirement = provider && modelRetirementFor(provider);
    if (!retirement) return null;
    return {
        provider,
        retirement,
        notice: modelRetirementNotice(retirement, new Date(now)),
    };
}
