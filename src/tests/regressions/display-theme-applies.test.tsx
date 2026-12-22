/**
 * @vitest-environment jsdom
 *
 * Settings > Preferences > Theme saved the choice but never applied it,
 * and a new browser ignored the theme saved on the account.
 */

import {
    cleanup,
    fireEvent,
    render,
    renderHook,
    screen,
    waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplaySection } from "@/components/settings-sections/display-section";
import { ThemeProvider } from "@/components/theme-provider";
import { useTheme } from "@/hooks/use-theme";

let saveStatus = 200;
let savedTheme = "system";

function Providers({ children }: { children: ReactNode }) {
    return (
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
            {children}
        </ThemeProvider>
    );
}

function isDark() {
    return document.documentElement.classList.contains("dark");
}

async function chooseTheme(name: string) {
    const trigger = await screen.findByRole("combobox", { name: "Theme" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyDown(
        await screen.findByRole("option", { name: new RegExp(`^${name}`) }),
        { key: "Enter" },
    );
}

beforeEach(() => {
    saveStatus = 200;
    savedTheme = "system";
    localStorage.clear();
    document.documentElement.className = "";
    Element.prototype.scrollIntoView = vi.fn();
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
    }));
    vi.spyOn(global, "fetch").mockImplementation((_input, init) =>
        Promise.resolve(
            init?.method === "PUT"
                ? new Response("{}", { status: saveStatus })
                : new Response(JSON.stringify({ theme: savedTheme })),
        ),
    );
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe("theme setting", () => {
    it("applies the chosen theme and saves it", async () => {
        render(<DisplaySection />, { wrapper: Providers });
        await chooseTheme("Dark");

        await waitFor(() => expect(isDark()).toBe(true));
        expect(localStorage.getItem("theme")).toBe("dark");
        expect(fetch).toHaveBeenCalledWith(
            "/api/settings/user",
            expect.objectContaining({
                method: "PUT",
                body: JSON.stringify({ theme: "dark" }),
            }),
        );
    });

    it("goes back to the previous theme when saving fails", async () => {
        saveStatus = 500;
        localStorage.setItem("theme", "light");
        render(<DisplaySection />, { wrapper: Providers });
        await chooseTheme("Dark");

        await waitFor(() => {
            expect(fetch).toHaveBeenCalledTimes(2);
            expect(localStorage.getItem("theme")).toBe("light");
        });
        expect(isDark()).toBe(false);
    });

    it("shows the theme this browser is using", async () => {
        savedTheme = "dark";
        localStorage.setItem("theme", "light");
        render(<DisplaySection />, { wrapper: Providers });

        const trigger = await screen.findByRole("combobox", { name: "Theme" });
        expect(trigger.textContent).toContain("Light");
        expect(isDark()).toBe(false);
    });

    it("uses the account's theme in a browser that has none", async () => {
        savedTheme = "dark";
        render(<DisplaySection />, { wrapper: Providers });
        await waitFor(() => expect(isDark()).toBe(true));
    });
});

describe("useTheme", () => {
    it("uses the account's theme in a browser that has none", async () => {
        renderHook(() => useTheme("dark"), { wrapper: Providers });
        await waitFor(() => expect(isDark()).toBe(true));
    });

    it("keeps the theme already chosen in this browser", async () => {
        localStorage.setItem("theme", "light");
        const { result } = renderHook(() => useTheme("dark"), {
            wrapper: Providers,
        });
        expect(result.current.theme).toBe("light");
        expect(isDark()).toBe(false);
    });
});
