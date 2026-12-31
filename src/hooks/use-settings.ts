import { useCallback, useRef, useState } from "react";
import { useFlushOnLeave } from "@/hooks/use-flush-on-leave";
import { toast } from "@/lib/toast";

export function useSettings() {
    const [isLoadingSettings, setIsLoadingSettings] = useState(true);
    const [isSavingSettings, setIsSavingSettings] = useState(false);
    const saveTimeoutRef = useRef<NodeJS.Timeout | undefined>(undefined);
    const pendingUpdatesRef = useRef<Record<string, unknown> | undefined>(
        undefined,
    );

    const saveSettings = useCallback(
        async (
            updates: Record<string, unknown>,
            options?: { keepalive?: boolean },
        ) => {
            try {
                setIsSavingSettings(true);
                const response = await fetch("/api/settings/user", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(updates),
                    keepalive: options?.keepalive,
                });

                if (!response.ok) {
                    throw new Error("Failed to save settings");
                }
            } catch {
                toast.error("Failed to save settings");
                throw new Error("Failed to save settings");
            } finally {
                setIsSavingSettings(false);
            }
        },
        [],
    );

    const flushPendingSave = useCallback(() => {
        clearTimeout(saveTimeoutRef.current);
        const updates = pendingUpdatesRef.current;
        pendingUpdatesRef.current = undefined;
        if (updates) saveSettings(updates, { keepalive: true }).catch(() => {});
    }, [saveSettings]);

    const debouncedSave = (updates: Record<string, unknown>, delay = 500) => {
        clearTimeout(saveTimeoutRef.current);
        pendingUpdatesRef.current = {
            ...pendingUpdatesRef.current,
            ...updates,
        };
        saveTimeoutRef.current = setTimeout(flushPendingSave, delay);
    };

    useFlushOnLeave(flushPendingSave);

    return {
        isLoadingSettings,
        setIsLoadingSettings,
        isSavingSettings,
        saveSettings,
        debouncedSave,
    };
}
