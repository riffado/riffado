/**
 * @vitest-environment jsdom
 *
 * "Recordings per page" rejected every keystroke outside 10 to 100, so no
 * number could be typed: the first digit is always below 10. Saving while
 * typing isn't an option either, because 250 passes through 25.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplaySection } from "@/components/settings-sections/display-section";

let saved: Record<string, unknown> = {};

beforeEach(() => {
    saved = {};
    vi.spyOn(global, "fetch").mockImplementation((_input, init) => {
        if (init?.method === "PUT") {
            Object.assign(saved, JSON.parse(String(init.body)));
        }
        return Promise.resolve(new Response("{}"));
    });
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

async function field() {
    return (await screen.findByRole("spinbutton", {
        name: "Recordings per page",
    })) as HTMLInputElement;
}

function type(input: HTMLInputElement, value: string) {
    fireEvent.change(input, { target: { value } });
}

describe("recordings per page", () => {
    it("accepts a number typed digit by digit", async () => {
        const { unmount } = render(<DisplaySection />);
        const input = await field();
        type(input, "2");
        expect(input.value).toBe("2");
        type(input, "25");
        fireEvent.blur(input);
        expect(input.value).toBe("25");
        unmount();
        expect(saved).toEqual({ itemsPerPage: 25 });
    });

    it("returns to the saved number when left empty or out of range", async () => {
        const { unmount } = render(<DisplaySection />);
        const input = await field();
        for (const value of ["", "5", "500"]) {
            type(input, value);
            fireEvent.blur(input);
            expect(input.value).toBe("50");
        }
        unmount();
        expect(saved).toEqual({});
    });

    it("doesn't save the valid start of a number that ends out of range", async () => {
        const { unmount } = render(<DisplaySection />);
        const input = await field();
        for (const value of ["2", "25", "250"]) type(input, value);
        fireEvent.blur(input);
        expect(input.value).toBe("50");
        unmount();
        expect(saved).toEqual({});
    });

    it("saves on Enter", async () => {
        render(<DisplaySection />);
        const input = await field();
        type(input, "25");
        fireEvent.keyDown(input, { key: "Enter" });
        expect(saved).toEqual({ itemsPerPage: 25 });
        expect(input.value).toBe("25");
    });
});
