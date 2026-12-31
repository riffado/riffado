/**
 * Regression: with a Plaud transcript and the user's own on one recording,
 * summaries, exports and the recording API used whichever row the database
 * returned, and the full backup kept only one. They now follow the "Primary
 * transcript" setting, and the backup keeps both.
 */

import { PassThrough, type Readable } from "node:stream";
import { getTableName, type Table } from "drizzle-orm";
import unzipper from "unzipper";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { rows, createCompletion } = vi.hoisted(() => ({
    rows: { current: {} as Record<string, Record<string, unknown>[]> },
    createCompletion: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ env: { IS_HOSTED: false } }));
vi.mock("@/db", () => ({
    db: {
        select: (fields?: Record<string, unknown>) => ({
            from: (table: Table) => {
                const stored = rows.current[getTableName(table)] ?? [];
                const columns = Object.entries(table);
                const all = fields
                    ? stored.map((row) =>
                          Object.fromEntries(
                              Object.entries(fields).map(([alias, column]) => [
                                  alias,
                                  row[
                                      columns.find(
                                          ([, c]) => c === column,
                                      )?.[0] ?? alias
                                  ],
                              ]),
                          ),
                      )
                    : stored;
                const query = Object.assign(Promise.resolve(all), {
                    where: () => query,
                    orderBy: () => query,
                    limit: async (count: number) => all.slice(0, count),
                });
                return query;
            },
        }),
    },
}));
vi.mock("@/lib/auth-server", () => ({
    requireApiSession: async () => ({ user: { id: "user-1" } }),
}));
vi.mock("@/lib/encryption", () => ({ decrypt: (value: string) => value }));
vi.mock("@/lib/encryption/fields", () => ({
    decryptText: (value: string) => value,
    encryptText: (value: string) => value,
    decryptJsonField: (value: unknown) => value ?? null,
}));
vi.mock("@/lib/posthog-server", () => ({
    captureServerEvent: vi.fn(),
    captureServerException: vi.fn(),
}));
vi.mock("@/lib/storage/factory", () => ({
    createUserStorageProvider: vi.fn(),
}));
vi.mock("@/lib/webhooks/emit", () => ({ emitEvent: vi.fn() }));
vi.mock("@/lib/transcription/persist", () => ({
    upsertEnhancement: vi.fn(async () => ({ committed: true })),
}));
vi.mock("openai", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    OpenAI: class {
        chat = { completions: { create: createCompletion } };
    },
}));

import { GET as exportRecordings } from "@/app/api/export/route";
import { GET as getRecording } from "@/app/api/recordings/[id]/route";
import { buildAndUploadExportArchive } from "@/lib/export/build-archive";
import type { StorageProvider } from "@/lib/storage/types";
import { generateSummaryForRecording } from "@/lib/summary/generate-summary";

const startTime = new Date("2026-01-01T10:00:00Z");

const transcript = (source: string) => ({
    id: `t-${source}`,
    recordingId: "rec-1",
    userId: "user-1",
    text: `from ${source}`,
    source,
    provider: source,
});

function given(preferred: string | null, sources: string[]) {
    rows.current = {
        recordings: [
            {
                id: "rec-1",
                userId: "user-1",
                filename: "Memo",
                startTime,
                endTime: startTime,
                duration: 60_000,
                filesize: 1,
                deviceSn: "SN",
                storagePath: "a.mp3",
            },
        ],
        transcriptions: sources.map(transcript),
        user_settings: preferred
            ? [{ preferredTranscriptSource: preferred }]
            : [],
        api_credentials: [
            {
                provider: "OpenAI",
                apiKey: "k",
                defaultModel: "gpt-4o-mini",
                isDefaultEnhancement: true,
            },
        ],
    };
}

async function summaryInput(): Promise<string> {
    await generateSummaryForRecording("user-1", "rec-1");
    return createCompletion.mock.calls[0][0].messages[1].content;
}

async function exported(format: string): Promise<string> {
    const response = await exportRecordings(
        new Request(`http://localhost/api/export?format=${format}`),
    );
    return response.text();
}

async function recordingDetail(): Promise<string> {
    const response = await getRecording(
        new Request("http://localhost/api/recordings/rec-1"),
        { params: Promise.resolve({ id: "rec-1" }) },
    );
    return JSON.stringify((await response.json()).transcription);
}

async function backup() {
    const chunks: Buffer[] = [];
    const storage = {
        exists: async () => false,
        uploadStream: async (key: string, stream: Readable) => {
            for await (const chunk of stream.pipe(new PassThrough())) {
                chunks.push(chunk);
            }
            return key;
        },
    } as unknown as StorageProvider;
    await buildAndUploadExportArchive({
        userId: "user-1",
        storage,
        storageKey: "backup.zip",
    });
    const { files } = await unzipper.Open.buffer(Buffer.concat(chunks));
    const texts: Record<string, string> = {};
    for (const file of files) {
        const name = file.path.split("/").at(-1) as string;
        texts[name] = (await file.buffer()).toString();
    }
    const { "manifest.json": manifest, ...transcripts } = texts;
    return { transcripts, entry: JSON.parse(manifest).recordings[0] };
}

beforeEach(() => {
    vi.clearAllMocks();
    createCompletion.mockResolvedValue({
        choices: [{ message: { content: '{"summary":"s"}' } }],
    });
});

const readers: Record<string, () => Promise<string>> = {
    summary: summaryInput,
    "json export": () => exported("json"),
    "txt export": () => exported("txt"),
    "srt export": () => exported("srt"),
    "vtt export": () => exported("vtt"),
    "recording API": recordingDetail,
    "transcript.txt in the backup": async () =>
        (await backup()).transcripts["transcript.txt"],
};

describe.each(Object.keys(readers))("%s", (name) => {
    it.each([
        ["plaud", "riffado", ["plaud", "riffado"]],
        ["plaud", "riffado", ["riffado", "plaud"]],
        ["riffado", "plaud", ["plaud", "riffado"]],
        ["riffado", "plaud", ["riffado", "plaud"]],
    ])("uses the preferred transcript (%s, not %s) in row order %j", async (preferred, other, sources) => {
        given(preferred, sources);
        const text = await readers[name]();
        expect(text).toContain(`from ${preferred}`);
        expect(text).not.toContain(`from ${other}`);
    });

    it("uses the only transcript there is", async () => {
        given("riffado", ["plaud"]);
        expect(await readers[name]()).toContain("from plaud");
    });

    it("prefers Plaud when nothing was chosen", async () => {
        given(null, ["riffado", "plaud"]);
        expect(await readers[name]()).toContain("from plaud");
    });
});

describe("full backup", () => {
    const folder = "2026-01-01T10-00-00-000Z_rec-1";

    it("keeps every transcript and says which is which", async () => {
        given("riffado", ["plaud", "riffado"]);
        const { transcripts, entry } = await backup();

        expect(transcripts).toEqual({
            "transcript.txt": "from riffado",
            "transcript-plaud.txt": "from plaud",
        });
        expect(entry.transcript).toEqual({
            included: true,
            path: `${folder}/transcript.txt`,
        });
        expect(entry.transcripts).toEqual([
            { source: "riffado", path: `${folder}/transcript.txt` },
            { source: "plaud", path: `${folder}/transcript-plaud.txt` },
        ]);
    });

    it("keeps the same layout for a single transcript", async () => {
        given("riffado", ["plaud"]);
        const { transcripts, entry } = await backup();

        expect(transcripts).toEqual({ "transcript.txt": "from plaud" });
        expect(entry.transcripts).toEqual([
            { source: "plaud", path: `${folder}/transcript.txt` },
        ]);
    });
});
