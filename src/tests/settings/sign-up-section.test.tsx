/**
 * @vitest-environment jsdom
 *
 * Issue #340: Settings → Server & storage shows whether this self-host
 * server accepts new accounts, why, and which environment variable
 * changes it. Hidden on hosted.
 */

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
    useRouter: () => ({
        push: vi.fn(),
        refresh: vi.fn(),
        prefetch: vi.fn(),
        back: vi.fn(),
    }),
}));

import { ConfirmDialogProvider } from "@/components/confirm-dialog";
import { SettingsPageContent } from "@/components/settings/settings-page-content";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SignUpStatus } from "@/types/sign-up";

function renderStorage({
    signUp,
    isHosted = false,
    hash = "#storage",
}: {
    signUp: SignUpStatus | null;
    isHosted?: boolean;
    hash?: string;
}) {
    window.history.replaceState(null, "", `/settings${hash}`);
    return render(
        <ConfirmDialogProvider>
            <TooltipProvider>
                <SettingsPageContent
                    initialProviders={[]}
                    isHosted={isHosted}
                    devices={[]}
                    plaudLastSyncAt={null}
                    hasPlaudConnection={false}
                    signUp={signUp}
                />
            </TooltipProvider>
        </ConfirmDialogProvider>,
    );
}

async function signUpGroup() {
    const heading = await screen.findByRole("heading", {
        level: 2,
        name: "Sign-ups",
    });
    return within(heading.closest("section") as HTMLElement);
}

beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.scrollTo = vi.fn() as typeof Element.prototype.scrollTo;
    window.scrollTo = vi.fn() as typeof window.scrollTo;
    vi.spyOn(global, "fetch").mockImplementation(() =>
        Promise.resolve(
            new Response(JSON.stringify({}), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            }),
        ),
    );
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe("#340 sign-up status in Settings", () => {
    it("says sign-ups closed after the first account and how to reopen them", async () => {
        renderStorage({
            signUp: { open: false, reason: "first-account-exists" },
        });
        const group = await signUpGroup();
        expect(group.getByText("Closed")).not.toBeNull();
        expect(
            group.getByText(/turned off once the first account was created/),
        ).not.toBeNull();
        expect(group.getByText("DISABLE_REGISTRATION=false")).not.toBeNull();
    });

    it("says a fresh server closes sign-ups with its first account", async () => {
        renderStorage({
            signUp: { open: true, reason: "awaiting-first-account" },
        });
        const group = await signUpGroup();
        expect(group.getByText("Open")).not.toBeNull();
        expect(group.getByText(/first account created here/)).not.toBeNull();
    });

    it("explains why an existing install stays open and how to close it", async () => {
        renderStorage({ signUp: { open: true, reason: "existing-install" } });
        const group = await signUpGroup();
        expect(group.getByText("Open")).not.toBeNull();
        expect(group.getByText(/had accounts before/)).not.toBeNull();
        expect(group.getByText("DISABLE_REGISTRATION=true")).not.toBeNull();
    });

    it("names the explicit override when DISABLE_REGISTRATION=true", async () => {
        renderStorage({ signUp: { open: false, reason: "env-closed" } });
        const group = await signUpGroup();
        expect(group.getByText("Closed")).not.toBeNull();
        expect(group.getByText("DISABLE_REGISTRATION=true")).not.toBeNull();
        expect(group.getByText("DISABLE_REGISTRATION=false")).not.toBeNull();
    });

    it("names the explicit override when DISABLE_REGISTRATION=false", async () => {
        renderStorage({ signUp: { open: true, reason: "env-open" } });
        const group = await signUpGroup();
        expect(group.getByText("Open")).not.toBeNull();
        expect(group.getByText(/Kept open by/)).not.toBeNull();
    });

    it("is hidden on hosted", async () => {
        renderStorage({ signUp: null, isHosted: true });
        await screen.findByRole("heading", {
            level: 1,
            name: "Server & storage",
        });
        expect(
            screen.queryByRole("heading", { level: 2, name: "Sign-ups" }),
        ).toBeNull();
    });

    it("opens Server & storage for the #sign-up link", async () => {
        renderStorage({
            signUp: { open: false, reason: "first-account-exists" },
            hash: "#sign-up",
        });
        expect(
            await screen.findByRole("heading", {
                level: 1,
                name: "Server & storage",
            }),
        ).not.toBeNull();
        expect(await signUpGroup()).not.toBeNull();
    });
});
