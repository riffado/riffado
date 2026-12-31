/**
 * @vitest-environment jsdom
 *
 * Settings saved after a short delay were dropped when another change came
 * in before the delay ended, or when the page or the tab closed.
 */

import {
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplaySection } from "@/components/settings-sections/display-section";
import { NotificationsSection } from "@/components/settings-sections/notifications-section";
import { PlaybackSection } from "@/components/settings-sections/playback-section";

let saved: Record<string, unknown> = {};
let saves: RequestInit[] = [];

beforeEach(() => {
    saved = {};
    saves = [];
    global.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
    vi.spyOn(global, "fetch").mockImplementation((_input, init) => {
        if (init?.method === "PUT") {
            Object.assign(saved, JSON.parse(String(init.body)));
            saves.push(init);
        }
        return Promise.resolve(new Response("{}"));
    });
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe("settings saved after a delay", () => {
    it("keeps both of two quick notification changes", async () => {
        render(<NotificationsSection />);
        const [first, second] = await screen.findAllByRole("switch");
        fireEvent.click(first);
        fireEvent.click(second);

        await waitFor(() =>
            expect(saved).toMatchObject({
                browserNotifications: false,
                emailNotifications: true,
            }),
        );
    });

    it("saves a notification change when the page closes at once", async () => {
        const { unmount } = render(<NotificationsSection />);
        fireEvent.click((await screen.findAllByRole("switch"))[0]);
        unmount();

        expect(saved).toMatchObject({ browserNotifications: false });
    });

    it("keeps the volume when another playback setting changes", async () => {
        render(<PlaybackSection />);
        fireEvent.keyDown(await screen.findByRole("slider"), {
            key: "ArrowRight",
        });
        fireEvent.click(screen.getByRole("switch"));

        await waitFor(() =>
            expect(saved).toEqual({ defaultVolume: 76, autoPlayNext: true }),
        );
    });

    it("saves the volume when the page closes at once", async () => {
        const { unmount } = render(<PlaybackSection />);
        fireEvent.keyDown(await screen.findByRole("slider"), {
            key: "ArrowRight",
        });
        unmount();

        expect(saved).toEqual({ defaultVolume: 76 });
    });

    it.each([
        [
            "a notification setting",
            NotificationsSection,
            async () =>
                fireEvent.click((await screen.findAllByRole("switch"))[0]),
            { browserNotifications: false },
        ],
        [
            "the volume",
            PlaybackSection,
            async () =>
                fireEvent.keyDown(await screen.findByRole("slider"), {
                    key: "ArrowRight",
                }),
            { defaultVolume: 76 },
        ],
        [
            "the recordings per page",
            DisplaySection,
            async () =>
                fireEvent.change(await screen.findByRole("spinbutton"), {
                    target: { value: "25" },
                }),
            { itemsPerPage: 25 },
        ],
    ])("saves %s once when the tab closes at once", async (_, Section, change, expected) => {
        const { unmount } = render(<Section />);
        await change();
        fireEvent(window, new Event("pagehide"));

        expect(saved).toEqual(expected);
        expect(saves[0].keepalive).toBe(true);

        unmount();
        expect(saves).toHaveLength(1);
    });
});
