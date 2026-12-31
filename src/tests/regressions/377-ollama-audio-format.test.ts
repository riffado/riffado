/**
 * Regression: issue #377
 *
 * Ollama's `/v1/audio/transcriptions` only decodes WAV (its media sniff
 * also lets MP3 through, but only WAV is split into the model's 30 s
 * clips). Riffado uploaded the stored Plaud Ogg/Opus as is, and Ollama
 * answered "400 Failed to load image or audio file".
 *
 * After the fix, presets that declare `acceptedAudioFormats` get their
 * audio transcoded to the first accepted format before upload, the Opus
 * size compression is skipped for them, and a missing ffmpeg binary
 * produces a clear, permanent error. Presets without the field (Custom
 * included) still receive the stored audio unchanged.
 */

import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type * as ffmpegModule from "@/lib/transcription/ffmpeg";

const { mockEnv, transcodeToWavMock, ffmpegToOpusMock, downloadFileMock } =
    vi.hoisted(() => ({
        mockEnv: {
            WHISPER_MAX_BYTES: 24 * 1024 * 1024,
            WHISPER_COMPRESS_BITRATE_KBPS: 12,
            WHISPER_COMPRESS: "auto" as "auto" | "off",
            WHISPER_REQUEST_TIMEOUT_MS: 60 * 60 * 1000,
            IS_HOSTED: false,
        },
        transcodeToWavMock: vi.fn(),
        ffmpegToOpusMock: vi.fn(),
        downloadFileMock: vi.fn(),
    }));

vi.mock("@/db", () => ({
    db: {
        select: vi.fn(),
        insert: vi.fn(),
        update: vi.fn(),
        transaction: vi.fn(),
    },
}));

vi.mock("@/lib/encryption", () => ({
    decrypt: vi.fn().mockReturnValue("fake-api-key"),
    encrypt: vi.fn((plaintext: string) => `encrypted:${plaintext}`),
}));

vi.mock("@/lib/encryption/fields", () => ({
    decryptText: vi.fn((value: string) => value),
    encryptText: vi.fn((value: string) => `enc:${value}`),
}));

vi.mock("@/lib/storage/factory", () => ({
    createUserStorageProvider: vi.fn().mockResolvedValue({
        downloadFile: downloadFileMock,
    }),
}));

const audioCreate = vi.fn();

vi.mock("openai", () => ({
    // biome-ignore lint/complexity/useArrowFunction: mock must be constructable
    OpenAI: vi.fn(function () {
        return {
            audio: { transcriptions: { create: audioCreate } },
            chat: { completions: { create: vi.fn() } },
        };
    }),
}));

vi.mock("@/lib/webhooks/emit", () => ({
    emitEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/entitlements", () => ({
    isHostedLockedOut: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/lib/env", () => ({ env: mockEnv }));

vi.mock("@/lib/hosted/transcription/mynah", () => ({
    isMynahConfigured: vi.fn().mockReturnValue(false),
    transcribeViaMynah: vi.fn(),
}));

vi.mock("@/lib/transcription/ffmpeg", async (importOriginal) => {
    const actual = await importOriginal<typeof ffmpegModule>();
    return {
        ...actual,
        transcodeToWav: transcodeToWavMock,
        ffmpegToOpus: ffmpegToOpusMock,
    };
});

vi.mock("@/lib/ai/generate-title", () => ({
    generateTitleFromTranscription: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/plaud/client-factory", () => ({
    createPlaudClient: vi.fn(),
}));

import { db } from "@/db";
import {
    getAcceptedAudioFormats,
    PROVIDER_PRESETS,
} from "@/lib/ai/provider-presets";
import { classifyTranscribeError } from "@/lib/transcription/failure-kind";
import { FfmpegNotFoundError } from "@/lib/transcription/ffmpeg";
import { transcribeRecording } from "@/lib/transcription/transcribe-recording";
import { AudioTranscodeError } from "@/lib/transcription/upload-format";

const FIXTURE = path.join(__dirname, "..", "fixtures", "sample.mp3");

function oggOpusBytes(): Buffer {
    const buf = Buffer.alloc(64, 0);
    buf.write("OggS", 0);
    buf.write("OpusHead", 28);
    return buf;
}

function wavBytes(): Buffer {
    const buf = Buffer.alloc(64, 0);
    buf.write("RIFF", 0);
    buf.writeUInt32LE(56, 4);
    buf.write("WAVE", 8);
    return buf;
}

function hasCommand(command: string): boolean {
    return spawnSync(command, ["-version"], { stdio: "ignore" }).status === 0;
}

const itIfFfmpeg = hasCommand("ffmpeg") ? it : it.skip;

function mockDbFor(provider: string, baseUrl: string) {
    const chain = (rows: unknown[]) => ({
        from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValue(rows),
            }),
        }),
    });
    (db.select as Mock)
        .mockReturnValueOnce(
            chain([
                {
                    id: "rec-377",
                    userId: "user-377",
                    plaudFileId: "plaud-377",
                    filename: "2026-12-01 09-00-00.mp3",
                    storagePath: "user-377/rec-377.mp3",
                    duration: 60_000,
                    filesize: 64,
                    deletedAt: null,
                },
            ]),
        )
        .mockReturnValueOnce(chain([]))
        .mockReturnValueOnce(
            chain([
                {
                    id: "creds-377",
                    provider,
                    apiKey: "encrypted-key",
                    baseUrl,
                    defaultModel: "lfm3-audio",
                },
            ]),
        )
        .mockReturnValueOnce(
            chain([
                {
                    autoGenerateTitle: false,
                    syncTitleToPlaud: false,
                    transcriptionQuality: "balanced",
                },
            ]),
        );

    const tx = {
        select: vi
            .fn()
            .mockReturnValueOnce({
                from: vi.fn().mockReturnValue({
                    where: vi.fn().mockReturnValue({
                        for: vi.fn().mockReturnValue({
                            limit: vi
                                .fn()
                                .mockResolvedValue([{ deletedAt: null }]),
                        }),
                    }),
                }),
            })
            .mockReturnValueOnce(chain([])),
        insert: vi.fn().mockReturnValue({
            values: vi.fn().mockResolvedValue(undefined),
        }),
        update: vi.fn().mockReturnValue({
            set: vi.fn().mockReturnValue({
                where: vi.fn().mockResolvedValue(undefined),
            }),
        }),
    };
    (db.transaction as Mock).mockImplementation(
        async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    );
}

async function uploadedFile(): Promise<{
    name: string;
    type: string;
    bytes: Buffer;
}> {
    const file = audioCreate.mock.calls[0]?.[0]?.file as File;
    return {
        name: file.name,
        type: file.type,
        bytes: Buffer.from(await file.arrayBuffer()),
    };
}

describe("issue #377: Ollama transcription audio format", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockEnv.WHISPER_MAX_BYTES = 24 * 1024 * 1024;
        audioCreate.mockResolvedValue({
            text: "transcript from ollama",
            language: "en",
        });
    });

    it("only the Ollama preset declares accepted audio formats", () => {
        expect(getAcceptedAudioFormats("Ollama")).toEqual(["wav"]);
        for (const preset of PROVIDER_PRESETS) {
            if (preset.name === "Ollama") continue;
            expect(getAcceptedAudioFormats(preset.name)).toBeUndefined();
        }
        expect(getAcceptedAudioFormats("Some unknown provider")).toBe(
            undefined,
        );
    });

    it("transcodes Ogg/Opus to WAV before uploading to Ollama", async () => {
        const ogg = oggOpusBytes();
        const wav = wavBytes();
        downloadFileMock.mockResolvedValue(ogg);
        transcodeToWavMock.mockResolvedValue(wav);
        mockDbFor("Ollama", "http://localhost:11434/v1");

        const result = await transcribeRecording("user-377", "rec-377");

        expect(result.success).toBe(true);
        expect(result.text).toBe("transcript from ollama");
        expect(transcodeToWavMock).toHaveBeenCalledWith(ogg);
        expect(audioCreate).toHaveBeenCalledTimes(1);
        const file = await uploadedFile();
        expect(file.name).toBe("2026-12-01 09-00-00.wav");
        expect(file.type).toBe("audio/wav");
        expect(file.bytes.equals(wav)).toBe(true);
    });

    it("skips the Opus size compression for Ollama so the upload stays WAV", async () => {
        mockEnv.WHISPER_MAX_BYTES = 16;
        downloadFileMock.mockResolvedValue(oggOpusBytes());
        transcodeToWavMock.mockResolvedValue(wavBytes());
        mockDbFor("Ollama", "http://localhost:11434/v1");

        const result = await transcribeRecording("user-377", "rec-377");

        expect(result.success).toBe(true);
        expect(ffmpegToOpusMock).not.toHaveBeenCalled();
        expect((await uploadedFile()).type).toBe("audio/wav");
    });

    it("sends audio that is already WAV to Ollama unchanged", async () => {
        const wav = wavBytes();
        downloadFileMock.mockResolvedValue(wav);
        mockDbFor("Ollama", "http://localhost:11434/v1");

        const result = await transcribeRecording("user-377", "rec-377");

        expect(result.success).toBe(true);
        expect(transcodeToWavMock).not.toHaveBeenCalled();
        expect((await uploadedFile()).bytes.equals(wav)).toBe(true);
    });

    it("keeps sending the stored Ogg/Opus to a Custom provider", async () => {
        const ogg = oggOpusBytes();
        downloadFileMock.mockResolvedValue(ogg);
        mockDbFor("Custom", "http://whisper.local:8000/v1");

        const result = await transcribeRecording("user-377", "rec-377");

        expect(result.success).toBe(true);
        expect(transcodeToWavMock).not.toHaveBeenCalled();
        const file = await uploadedFile();
        expect(file.type).toBe("audio/ogg");
        expect(file.bytes.equals(ogg)).toBe(true);
    });

    it("fails with a clear, permanent error when ffmpeg is missing", async () => {
        downloadFileMock.mockResolvedValue(oggOpusBytes());
        transcodeToWavMock.mockRejectedValue(new FfmpegNotFoundError());
        mockDbFor("Ollama", "http://localhost:11434/v1");

        const result = await transcribeRecording("user-377", "rec-377");

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe("TRANSCRIPTION_FAILED");
        expect(result.failureKind).toBe("permanent");
        expect(result.error).toContain("only accepts WAV audio");
        expect(result.error).toContain("ffmpeg");
        expect(result.error).toContain("not installed");
        expect(audioCreate).not.toHaveBeenCalled();
    });

    it("classifies a failed conversion as permanent", () => {
        expect(
            classifyTranscribeError(
                new AudioTranscodeError("wav", false, "invalid data"),
            ),
        ).toEqual({ kind: "permanent" });
    });

    itIfFfmpeg(
        "transcodeToWav writes mono 16 kHz 16-bit PCM with real chunk sizes",
        async () => {
            const real = await vi.importActual<typeof ffmpegModule>(
                "@/lib/transcription/ffmpeg",
            );
            const ogg = await real.ffmpegToOpus(await readFile(FIXTURE), 16);
            const wav = await real.transcodeToWav(ogg);

            expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
            expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
            expect(wav.readUInt32LE(4)).toBe(wav.length - 8);

            let offset = 12;
            let fmt: Buffer | null = null;
            let dataSize: number | null = null;
            while (offset + 8 <= wav.length) {
                const id = wav.toString("ascii", offset, offset + 4);
                const size = wav.readUInt32LE(offset + 4);
                if (id === "fmt ") {
                    fmt = wav.subarray(offset + 8, offset + 8 + size);
                }
                if (id === "data") {
                    dataSize = size;
                    expect(offset + 8 + size).toBe(wav.length);
                }
                offset += 8 + size + (size % 2);
            }
            expect(fmt?.readUInt16LE(0)).toBe(1);
            expect(fmt?.readUInt16LE(2)).toBe(1);
            expect(fmt?.readUInt32LE(4)).toBe(16_000);
            expect(fmt?.readUInt16LE(14)).toBe(16);
            expect(dataSize).toBeGreaterThan(0);
        },
    );

    it("runFfmpeg rejects with FfmpegNotFoundError when the binary is missing", async () => {
        const real = await vi.importActual<typeof ffmpegModule>(
            "@/lib/transcription/ffmpeg",
        );
        const emptyDir = await mkdtemp(path.join(tmpdir(), "riffado-377-"));
        const originalPath = process.env.PATH;
        process.env.PATH = emptyDir;
        try {
            await expect(
                real.runFfmpeg(Buffer.from("x"), ["-version"]),
            ).rejects.toBeInstanceOf(real.FfmpegNotFoundError);
        } finally {
            process.env.PATH = originalPath;
            await rm(emptyDir, { recursive: true, force: true });
        }
    });
});
