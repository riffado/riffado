/**
 * Integration: `transcribeRecording` routes a "MiniMax" credential to
 * `minimaxTranscribe` instead of the OpenAI SDK, skips the Whisper-only
 * compression step, and forwards the base URL, language and diarization
 * settings.
 */

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/db", () => ({
    db: {
        select: vi.fn(),
        insert: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        transaction: vi.fn(),
    },
}));

vi.mock("@/lib/encryption", () => ({
    decrypt: vi.fn().mockReturnValue("fake-api-key"),
    encrypt: vi.fn((plaintext: string) => `encrypted:${plaintext}`),
}));

vi.mock("@/lib/encryption/fields", async () => {
    const actual = await vi.importActual<
        typeof import("@/lib/encryption/fields")
    >("@/lib/encryption/fields");
    return {
        ...actual,
        decryptText: vi.fn((value: string) => value),
        encryptText: vi.fn((value: string) => `enc:${value}`),
    };
});

const audioBytes = Buffer.from("fake-ogg-bytes");

vi.mock("@/lib/storage/factory", () => ({
    createUserStorageProvider: vi.fn().mockResolvedValue({
        downloadFile: vi.fn().mockImplementation(async () => audioBytes),
    }),
}));

const { openaiConstructed, minimaxTranscribeMock, compressMock } = vi.hoisted(
    () => ({
        openaiConstructed: vi.fn(),
        minimaxTranscribeMock: vi.fn(),
        compressMock: vi.fn(),
    }),
);

vi.mock("openai", () => {
    const MockOpenAI = vi.fn(function (this: unknown, ...args: unknown[]) {
        openaiConstructed(...args);
        return {
            audio: { transcriptions: { create: vi.fn() } },
            chat: { completions: { create: vi.fn() } },
        };
    });
    return { OpenAI: MockOpenAI };
});

vi.mock("@/lib/transcription/minimax-transcribe", async (importOriginal) => {
    const actual =
        await importOriginal<
            typeof import("@/lib/transcription/minimax-transcribe")
        >();
    return {
        ...actual,
        minimaxTranscribe: minimaxTranscribeMock,
    };
});

vi.mock("@/lib/transcription/compress-audio", () => ({
    maybeCompressForWhisper: compressMock,
}));

vi.mock("@/lib/webhooks/emit", () => ({
    emitEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/entitlements", () => ({
    isHostedLockedOut: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/lib/env", () => ({
    env: {
        WHISPER_MAX_BYTES: 24 * 1024 * 1024,
        WHISPER_COMPRESS_BITRATE_KBPS: 12,
        WHISPER_REQUEST_TIMEOUT_MS: 60 * 60 * 1000,
        IS_HOSTED: false,
    },
}));

vi.mock("@/lib/hosted/transcription/mynah", () => ({
    isMynahConfigured: vi.fn().mockReturnValue(false),
    transcribeViaMynah: vi.fn(),
}));

vi.mock("@/lib/ai/generate-title", () => ({
    generateTitleFromTranscription: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/plaud/client-factory", () => ({
    createPlaudClient: vi.fn(),
}));

import { db } from "@/db";
import { MiniMaxTranscribeError } from "@/lib/transcription/minimax-transcribe";
import { transcribeRecording } from "@/lib/transcription/transcribe-recording";

const userId = "user-mm";
const recordingId = "rec-mm";

function mockRecordingFlow(
    settingsOverrides: Record<string, unknown> = {},
    credentialsOverrides: Record<string, unknown> = {},
) {
    const recordingRow = {
        id: recordingId,
        userId,
        plaudFileId: "plaud-1",
        filename: "Weekly sync",
        storagePath: "rec-mm.ogg",
        filesize: 1024,
        duration: 4_826_000,
        deletedAt: null,
    };
    const credsRow = {
        id: "creds-mm",
        provider: "MiniMax",
        apiKey: "encrypted-key",
        baseUrl: "https://api.minimaxi.com/v1",
        defaultModel: "asr-1.0",
        ...credentialsOverrides,
    };
    const settingsRow = {
        autoGenerateTitle: false,
        syncTitleToPlaud: false,
        transcriptionQuality: "balanced",
        defaultTranscriptionLanguage: null,
        speakerDiarization: true,
        diarizationSpeakerCount: null,
        ...settingsOverrides,
    };

    const selectRows = (rows: unknown[]) => ({
        from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValue(rows),
            }),
        }),
    });

    (db.select as Mock)
        .mockReturnValueOnce(selectRows([recordingRow]))
        .mockReturnValueOnce(selectRows([]))
        .mockReturnValueOnce(selectRows([credsRow]))
        .mockReturnValueOnce(selectRows([settingsRow]));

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
            .mockReturnValueOnce(selectRows([])),
        insertValues: vi.fn().mockResolvedValue(undefined),
        insert: undefined as unknown as Mock,
        update: vi.fn().mockReturnValue({
            set: vi.fn().mockReturnValue({
                where: vi.fn().mockResolvedValue(undefined),
            }),
        }),
    };
    tx.insert = vi.fn().mockReturnValue({ values: tx.insertValues });
    (db.transaction as Mock).mockImplementation(
        async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    );
    (db.delete as Mock).mockReturnValue({
        where: vi.fn().mockResolvedValue(undefined),
    });
    return tx;
}

beforeEach(() => {
    vi.clearAllMocks();
    minimaxTranscribeMock.mockResolvedValue({
        text: "[00:00] Speaker 1 · Part 1\n你好",
        detectedLanguage: null,
    });
});

describe("transcribeRecording -- MiniMax routing", () => {
    it("calls minimaxTranscribe and never touches the OpenAI path", async () => {
        mockRecordingFlow();

        const result = await transcribeRecording(userId, recordingId);

        expect(result.success).toBe(true);
        expect(result.text).toBe("[00:00] Speaker 1 · Part 1\n你好");
        expect(minimaxTranscribeMock).toHaveBeenCalledOnce();
        expect(openaiConstructed).not.toHaveBeenCalled();
        expect(compressMock).not.toHaveBeenCalled();
    });

    it("forwards the audio, base URL, model and default settings", async () => {
        mockRecordingFlow();

        await transcribeRecording(userId, recordingId);

        const args = minimaxTranscribeMock.mock.calls[0][0];
        expect(args.apiKey).toBe("fake-api-key");
        expect(args.audioBuffer).toBe(audioBytes);
        expect(args.filename).toBe("Weekly sync");
        expect(args.baseUrl).toBe("https://api.minimaxi.com/v1");
        expect(args.isHosted).toBe(false);
        expect(args.model).toBe("asr-1.0");
        expect(args.diarize).toBe(true);
        expect(args.language).toBeUndefined();
        expect(args.timeoutMs).toBe(60 * 60 * 1000);
    });

    it("forwards the language and a disabled speaker-label setting", async () => {
        mockRecordingFlow({
            defaultTranscriptionLanguage: "zh",
            speakerDiarization: false,
        });

        await transcribeRecording(userId, recordingId);

        const args = minimaxTranscribeMock.mock.calls[0][0];
        expect(args.language).toBe("zh");
        expect(args.diarize).toBe(false);
    });

    it("uses the preset model when the credential has no default", async () => {
        mockRecordingFlow({}, { defaultModel: null, baseUrl: null });

        await transcribeRecording(userId, recordingId);

        const args = minimaxTranscribeMock.mock.calls[0][0];
        expect(args.model).toBe("asr-1.0");
        expect(args.baseUrl).toBeNull();
    });

    it("persists the transcript under the MiniMax provider and model", async () => {
        const tx = mockRecordingFlow();

        await transcribeRecording(userId, recordingId);

        expect(tx.insertValues.mock.calls[0][0]).toMatchObject({
            recordingId,
            userId,
            text: "enc:[00:00] Speaker 1 · Part 1\n你好",
            detectedLanguage: null,
            provider: "MiniMax",
            model: "asr-1.0",
            source: "riffado",
        });
    });

    it("leaves a rejected API key unclassified so retries resume after a fix", async () => {
        minimaxTranscribeMock.mockRejectedValue(
            new MiniMaxTranscribeError(401, "MiniMax rejected the API key."),
        );
        mockRecordingFlow();

        const result = await transcribeRecording(userId, recordingId);

        expect(result).toMatchObject({
            success: false,
            errorCode: "TRANSCRIPTION_FAILED",
            providerStatus: 401,
        });
        expect(result.failureKind).toBeUndefined();
    });

    it("reports a rejected request as a permanent failure with its status", async () => {
        minimaxTranscribeMock.mockRejectedValue(
            new MiniMaxTranscribeError(
                400,
                "MiniMax returned 400 while transcribing: bad audio",
            ),
        );
        mockRecordingFlow();

        const result = await transcribeRecording(userId, recordingId);

        expect(result).toMatchObject({
            success: false,
            errorCode: "TRANSCRIPTION_FAILED",
            error: "MiniMax returned 400 while transcribing: bad audio",
            failureKind: "permanent",
            providerStatus: 400,
            managedProvider: false,
        });
    });
});
