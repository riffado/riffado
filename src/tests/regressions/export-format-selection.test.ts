/**
 * Regression: Settings > Export offers JSON, TXT, SRT and VTT, but the
 * settings route only accepted `json`, `csv` and `zip`. Picking TXT, SRT or
 * VTT was refused and went back to JSON, while a saved `csv` or `zip` made
 * the export itself fail.
 */

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

const saved = vi.hoisted(() => ({ values: vi.fn() }));

vi.mock("@/lib/env", () => ({ env: { IS_HOSTED: false } }));
vi.mock("@/lib/posthog-server", () => ({
    captureServerException: vi.fn(),
    captureServerEvent: vi.fn(),
}));
vi.mock("@/db", () => ({
    db: { select: vi.fn(), insert: () => ({ values: saved.values }) },
}));
vi.mock("@/lib/auth-server", () => ({
    requireApiSession: vi.fn(async () => ({ user: { id: "user-1" } })),
}));
vi.mock("@/lib/encryption/fields", () => ({
    decryptText: (v: unknown) => v,
    decryptJsonField: (v: unknown) => v,
    encryptJsonField: (v: unknown) => v,
}));

import { GET as exportRecordings } from "@/app/api/export/route";
import { PUT as saveSettings } from "@/app/api/settings/user/route";
import { db } from "@/db";
import { resolveExportFormat } from "@/lib/export/formats";

function settingsRow(row: Record<string, unknown> | null) {
    const rows = row ? [row] : [];
    (db.select as Mock).mockReturnValue({
        from: () => ({
            where: () =>
                Object.assign(Promise.resolve([]), { limit: async () => rows }),
        }),
    });
}

function save(defaultExportFormat: string) {
    return saveSettings(
        new Request("http://localhost/api/settings/user", {
            method: "PUT",
            body: JSON.stringify({ defaultExportFormat }),
        }),
    );
}

describe("default export format", () => {
    beforeEach(() => vi.clearAllMocks());

    it.each([
        "json",
        "txt",
        "srt",
        "vtt",
    ])("saves %s and exports in it", async (format) => {
        settingsRow(null);
        expect((await save(format)).status).toBe(200);
        expect(saved.values).toHaveBeenCalledWith(
            expect.objectContaining({ defaultExportFormat: format }),
        );

        settingsRow({ defaultExportFormat: format });
        const response = await exportRecordings(
            new Request("http://localhost/api/export"),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("content-disposition")).toContain(
            `.${format}"`,
        );
    });

    it.each([
        "csv",
        "zip",
    ])("refuses %s, which no export can produce", async (format) => {
        settingsRow(null);
        expect((await save(format)).status).toBe(400);
    });

    it("exports JSON for a saved format that was never supported", async () => {
        settingsRow({ defaultExportFormat: "csv" });
        const response = await exportRecordings(
            new Request("http://localhost/api/export"),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("application/json");
        expect(resolveExportFormat("csv")).toBe("json");
        expect(resolveExportFormat(undefined)).toBe("json");
    });

    it("still refuses an unknown format in the URL", async () => {
        settingsRow(null);
        const response = await exportRecordings(
            new Request("http://localhost/api/export?format=csv"),
        );
        expect(response.status).toBe(400);
    });
});
