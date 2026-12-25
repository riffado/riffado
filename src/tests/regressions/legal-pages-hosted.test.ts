/**
 * /privacy and /terms were prerendered while the image was built, where
 * IS_HOSTED is unset, so the hosted service served a baked-in 404.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ IS_HOSTED: false }));
vi.mock("@/lib/env", () => ({ env }));
vi.mock("next/navigation", () => ({
    notFound: () => {
        throw new Error("NOT_FOUND");
    },
}));
vi.mock("@/components/landing-footer", () => ({ LandingFooter: () => null }));

import LegalLayout, { dynamic } from "@/app/(legal)/layout";

beforeEach(() => {
    env.IS_HOSTED = false;
});

describe("legal pages", () => {
    it("decide per request, not at build time", () => {
        expect(dynamic).toBe("force-dynamic");
    });

    it("render when hosted and stay hidden on self-host", () => {
        expect(() => LegalLayout({ children: null })).toThrow("NOT_FOUND");
        env.IS_HOSTED = true;
        expect(LegalLayout({ children: null })).toBeTruthy();
    });
});
