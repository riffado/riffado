/**
 * With a Plaud transcript and one from the user's provider, the library
 * showed whichever row the database returned last and ignored the
 * "Primary transcript" setting ("Shown first ... when both exist").
 */

import { getTableName, type Table } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { rows } = vi.hoisted(() => ({
    rows: { current: {} as Record<string, unknown[]> },
}));

vi.mock("@/db", () => ({
    db: {
        select: () => ({
            from: (table: Table) => {
                const result = Promise.resolve(
                    rows.current[getTableName(table)] ?? [],
                );
                const query = Object.assign(result, {
                    where: () => query,
                    orderBy: () => query,
                    limit: () => query,
                });
                return query;
            },
        }),
    },
}));
vi.mock("@/lib/env", () => ({ env: { IS_HOSTED: false } }));
vi.mock("@/lib/auth-server", () => ({
    requireAuth: async () => ({
        user: { id: "user-1", email: "u@example.test", name: "U" },
    }),
}));
vi.mock("@/lib/hosted/admin/guard", () => ({ isAdminEmail: () => false }));
vi.mock("@/lib/encryption/fields", () => ({
    decryptText: (value: string) => value,
    decryptJsonField: () => null,
}));
vi.mock("@/components/dashboard/workstation", () => ({
    Workstation: () => null,
}));

import DashboardPage from "@/app/(app)/dashboard/page";

const transcript = (source: string) => ({
    recordingId: "rec-1",
    text: `from ${source}`,
    language: null,
    source,
    provider: source,
    transcriptionType: "server",
});

async function shownTranscript(preferred: string | null, sources: string[]) {
    rows.current = {
        transcriptions: sources.map(transcript),
        user_settings: preferred
            ? [{ preferredTranscriptSource: preferred }]
            : [],
    };
    const page = await DashboardPage();
    return page.props.transcriptions.get("rec-1")?.text;
}

describe("transcript shown in the library", () => {
    beforeEach(() => {
        rows.current = {};
    });

    it.each([
        ["plaud", ["plaud", "riffado"]],
        ["plaud", ["riffado", "plaud"]],
        ["riffado", ["plaud", "riffado"]],
        ["riffado", ["riffado", "plaud"]],
    ])("is the preferred one (%s) in any row order", async (preferred, sources) => {
        expect(await shownTranscript(preferred, sources)).toBe(
            `from ${preferred}`,
        );
    });

    it("falls back to the only one there is", async () => {
        expect(await shownTranscript("riffado", ["plaud"])).toBe("from plaud");
        expect(await shownTranscript(null, ["riffado"])).toBe("from riffado");
    });
});
