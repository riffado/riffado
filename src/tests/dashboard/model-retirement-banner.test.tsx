/**
 * @vitest-environment jsdom
 *
 * The library notice for a summaries model OpenAI is retiring: who sees
 * it, when a dismissal wears off, and that its button opens the provider.
 */

import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
    within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/toast", () => ({
    toast: { success: vi.fn(), error: vi.fn() },
}));

import { ConfirmDialogProvider } from "@/components/confirm-dialog";
import { ModelRetirementBanner } from "@/components/dashboard/model-retirement-banner";
import {
    type Provider,
    ProvidersSection,
} from "@/components/settings-sections/providers-section";

const OPENAI: Provider = {
    id: "cred-openai",
    provider: "OpenAI",
    baseUrl: null,
    defaultModel: "gpt-4o-mini",
    isDefaultTranscription: false,
    isDefaultEnhancement: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

const GROQ: Provider = {
    ...OPENAI,
    id: "cred-groq",
    provider: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "whisper-large-v3-turbo",
    isDefaultEnhancement: false,
    createdAt: new Date("2026-02-01T00:00:00.000Z"),
};

let now: Date;
const onChanged = vi.fn();
let fetchMock: ReturnType<typeof vi.fn>;

function banner(providers: Provider[]) {
    return (
        <ConfirmDialogProvider>
            <ModelRetirementBanner
                providers={providers}
                isHosted={false}
                onChanged={onChanged}
            />
        </ConfirmDialogProvider>
    );
}

const upcoming = () => screen.queryByText(/OpenAI retires gpt-4o-mini/);
const ended = () => screen.queryByText("gpt-4o-mini has stopped working");
const dismiss = () =>
    fireEvent.click(
        screen.getByRole("button", { name: "Dismiss model notice" }),
    );

function moveClock(to: Date) {
    now = to;
    act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
    });
}

beforeEach(() => {
    now = new Date(2026, 11, 29, 12);
    vi.spyOn(Date, "now").mockImplementation(() => now.getTime());
    global.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
    fetchMock = vi.fn(async () => Response.json({ success: true }));
    vi.stubGlobal("fetch", fetchMock);
    localStorage.clear();
    onChanged.mockReset();
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("ModelRetirementBanner", () => {
    it("shows for the provider that writes summaries", () => {
        render(banner([OPENAI, GROQ]));
        expect(upcoming()).not.toBeNull();
    });

    it("doesn't show when another provider writes them", () => {
        render(
            banner([
                { ...OPENAI, isDefaultEnhancement: false },
                { ...GROQ, isDefaultEnhancement: true },
            ]),
        );
        expect(upcoming()).toBeNull();
    });

    it("doesn't show without a saved model", () => {
        render(banner([{ ...OPENAI, defaultModel: null }]));
        expect(upcoming()).toBeNull();
    });

    it("stays dismissed until a week before the date, then again until it ends", () => {
        render(banner([OPENAI]));
        dismiss();
        expect(upcoming()).toBeNull();

        cleanup();
        render(banner([OPENAI]));
        expect(upcoming()).toBeNull();

        moveClock(new Date(2027, 0, 6, 12));
        expect(upcoming()).toBeNull();
        moveClock(new Date(2027, 0, 7, 12));
        expect(upcoming()).not.toBeNull();

        dismiss();
        moveClock(new Date(2027, 0, 14, 12));
        expect(upcoming()).toBeNull();
        moveClock(new Date(2027, 0, 15, 12));
        expect(ended()).not.toBeNull();
    });

    it("still works when browser storage is blocked", () => {
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("blocked");
        });
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("blocked");
        });
        render(banner([OPENAI]));
        expect(upcoming()).not.toBeNull();
        dismiss();
        expect(upcoming()).toBeNull();
    });

    it("returns focus to its button when the dialog is cancelled", async () => {
        render(banner([OPENAI]));
        const button = screen.getByRole("button", { name: "Choose a model" });
        button.focus();
        fireEvent.click(button);
        fireEvent.click(
            within(screen.getByRole("dialog")).getByRole("button", {
                name: "Cancel",
            }),
        );
        await vi.waitFor(() => expect(document.activeElement).toBe(button));
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("opens the provider, suggests a model and saves only on Save", async () => {
        const { rerender } = render(banner([OPENAI, GROQ]));
        fireEvent.click(screen.getByRole("button", { name: "Choose a model" }));
        const dialog = screen.getByRole("dialog", { name: "OpenAI" });
        const model = within(dialog).getByLabelText<HTMLInputElement>("Model");
        expect(model.value).toBe("gpt-4o-mini");

        fireEvent.click(
            within(dialog).getByRole("button", { name: "Use gpt-6-luna" }),
        );
        expect(model.value).toBe("gpt-6-luna");
        expect(fetchMock).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();

        fireEvent.click(
            within(dialog).getByRole("button", { name: "Save changes" }),
        );
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe("/api/settings/ai/providers/cred-openai");
        expect(JSON.parse(String(init.body))).toMatchObject({
            defaultModel: "gpt-6-luna",
            isDefaultEnhancement: true,
        });

        rerender(banner([{ ...OPENAI, defaultModel: "gpt-6-luna" }, GROQ]));
        expect(upcoming()).toBeNull();
    });
});

describe("the notice in Settings", () => {
    function section(providers: Provider[]) {
        return (
            <ConfirmDialogProvider>
                <ProvidersSection
                    providers={providers}
                    onProvidersChange={vi.fn()}
                />
            </ConfirmDialogProvider>
        );
    }

    it("can't be dismissed and goes once the model changes", () => {
        const { rerender } = render(section([OPENAI, GROQ]));
        expect(upcoming()).not.toBeNull();
        expect(screen.queryByRole("button", { name: /Dismiss/ })).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Choose a model" }));
        expect(screen.getByRole("dialog", { name: "OpenAI" })).not.toBeNull();

        rerender(section([{ ...OPENAI, defaultModel: "gpt-6-luna" }, GROQ]));
        expect(upcoming()).toBeNull();
    });

    it("says it stopped working after the date", () => {
        now = new Date(2027, 0, 15, 12);
        render(section([OPENAI]));
        expect(ended()).not.toBeNull();
    });
});
