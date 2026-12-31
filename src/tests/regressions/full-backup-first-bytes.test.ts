/**
 * The full backup lost its first bytes when storage took a moment to
 * prepare (creating the user's export folder), so the zip was damaged and
 * the download stopped short of its Content-Length. Runs against the real
 * local storage provider.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import unzipper from "unzipper";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { rows } = vi.hoisted(() => ({
    rows: new Map<string, Record<string, unknown>[]>(),
}));

vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/db", () => ({
    db: {
        select: () => ({
            from: (table: string) => ({
                where: () => Promise.resolve(rows.get(table) ?? []),
            }),
        }),
    },
}));
vi.mock("@/db/schema", () => ({
    recordings: "recordings",
    transcriptions: "transcriptions",
    aiEnhancements: "aiEnhancements",
}));
vi.mock("@/lib/encryption/fields", () => ({
    decryptText: (v: string) => v,
    decryptJsonField: (v: unknown) => v,
}));

import { buildAndUploadExportArchive } from "@/lib/export/build-archive";
import { LocalStorage } from "@/lib/storage/local-storage";

let dir = "";

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "riffado-backup-"));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

it("stores every byte of the first backup and reports its real size", async () => {
    const storage = new LocalStorage(dir);
    const audio = Buffer.alloc(200_000, 7);
    await storage.uploadFile("audio/a.mp3", audio, "audio/mpeg");
    rows.set("recordings", [
        {
            id: "rec-1",
            filename: "One",
            startTime: new Date("2026-01-01T10:00:00Z"),
            endTime: new Date("2026-01-01T10:01:00Z"),
            duration: 60_000,
            filesize: audio.length,
            deviceSn: "SN",
            storagePath: "audio/a.mp3",
        },
    ]);

    const key = "exports/user-1/job-1.zip";
    const result = await buildAndUploadExportArchive({
        userId: "user-1",
        storage,
        storageKey: key,
    });

    const stored = await readFile(join(dir, key));
    expect(stored.length).toBe(result.fileSize);
    const zip = await unzipper.Open.buffer(stored);
    const entry = zip.files.find((f) => f.path.endsWith("audio.mp3"));
    expect((await entry?.buffer())?.equals(audio)).toBe(true);
});
