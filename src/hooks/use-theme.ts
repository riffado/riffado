"use client";

import { useTheme as useNextTheme } from "next-themes";
import { useCallback, useEffect } from "react";

export type Theme = "light" | "dark" | "system";

/** Where `next-themes` keeps the theme this browser last used. */
const THEME_STORAGE_KEY = "theme";

function hasNoStoredTheme(): boolean {
    try {
        return window.localStorage.getItem(THEME_STORAGE_KEY) === null;
    } catch {
        return false;
    }
}

/**
 * Applies the account's saved theme in a browser that has no theme of its
 * own yet. A theme already chosen in this browser stays. Pass `undefined`
 * while the saved theme is still loading.
 */
export function useSavedTheme(saved: Theme | undefined) {
    const { setTheme } = useNextTheme();
    useEffect(() => {
        if (saved === undefined || saved === "system") return;
        if (hasNoStoredTheme()) setTheme(saved);
    }, [saved, setTheme]);
}

/**
 * Theme manager. Delegates DOM class application and localStorage
 * persistence to `next-themes` (already wired up in the root layout
 * via `<ThemeProvider>`), and layers on lazy server-side persistence
 * to `userSettings.theme` so the choice survives across devices.
 *
 * Why a wrapper instead of calling `next-themes` directly:
 *   - Callers get a stable, typed API (`Theme` union, non-optional
 *     `theme`/`setTheme`) regardless of next-themes internals.
 *   - One place owns the "also POST to /api/settings/user" side effect.
 *
 * `next-themes` restores the active theme from localStorage before
 * hydration via its inline script; `initial` (the account's saved theme)
 * only applies in a browser that has none stored.
 */
export function useTheme(initial: Theme) {
    useSavedTheme(initial);
    const { theme: rawTheme, setTheme: setNextTheme } = useNextTheme();

    // `next-themes` typings allow `theme` to be `undefined` during the
    // first render \u2014 normalize to "system" so callers can treat it as
    // a concrete value.
    const theme = (rawTheme as Theme | undefined) ?? "system";

    const setTheme = useCallback(
        (next: Theme) => {
            setNextTheme(next);
            // Best-effort server persistence; failures are silent \u2014 the
            // UI already reflects the change locally.
            fetch("/api/settings/user", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ theme: next }),
            }).catch(() => {});
        },
        [setNextTheme],
    );

    return { theme, setTheme } as const;
}
