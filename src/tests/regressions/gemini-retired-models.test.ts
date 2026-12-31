/**
 * Regression: Google shut down gemini-2.0-flash on 1 June 2026, and it was
 * the default for new Gemini providers, so they failed at the first
 * transcription. A saved model is never switched, so a dead one has to say
 * that another model is needed, for transcription as well as summaries.
 *
 * Dates from https://ai.google.dev/gemini-api/docs/deprecations, read on
 * 29 December 2026.
 */

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/lib/env", () => ({
    env: {
        IS_HOSTED: false,
        LLM_REQUEST_TIMEOUT_MS: 60_000,
        WHISPER_REQUEST_TIMEOUT_MS: 60_000,
    },
}));

vi.mock("@/db", () => ({ db: { select: vi.fn() } }));

vi.mock("@/lib/auth-server", () => ({
    requireApiSession: vi.fn().mockResolvedValue({ user: { id: "user-1" } }),
}));

vi.mock("@/lib/encryption", () => ({
    decrypt: vi.fn().mockReturnValue("saved-key"),
}));

vi.mock("@/lib/encryption/fields", () => ({
    decryptJsonField: vi.fn().mockReturnValue(null),
    decryptText: vi.fn((value: string) => value),
    encryptText: vi.fn((value: string) => value),
}));

vi.mock("@/lib/posthog-server", () => ({
    captureServerEvent: vi.fn(),
    captureServerException: vi.fn(),
}));

vi.mock("@/lib/entitlements", () => ({
    isHostedLockedOut: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/lib/hosted/transcription/mynah", () => ({
    transcribeViaMynah: vi.fn(),
}));

vi.mock("@/lib/plaud/client-factory", () => ({ createPlaudClient: vi.fn() }));

vi.mock("@/lib/webhooks/emit", () => ({
    emitEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/storage/factory", () => ({
    createUserStorageProvider: vi.fn().mockResolvedValue({
        downloadFile: vi.fn().mockResolvedValue(Buffer.from("ID3-audio")),
    }),
}));

vi.mock("@/lib/transcription/compress-audio", () => ({
    maybeCompressForWhisper: vi.fn().mockResolvedValue({ compressed: false }),
}));

vi.mock("@/lib/transcription/persist", () => ({
    upsertEnhancement: vi.fn().mockResolvedValue({ committed: true }),
    upsertTranscription: vi.fn().mockResolvedValue({ committed: true }),
}));

import { POST } from "@/app/api/recordings/[id]/transcribe/route";
import { db } from "@/db";
import {
    apiCredentials,
    recordings,
    transcriptions,
    userSettings,
} from "@/db/schema";
import { findPreset } from "@/lib/ai/provider-presets";
import { ErrorCode, mapErrorToAppError } from "@/lib/errors";
import { generateSummaryForRecording } from "@/lib/summary/generate-summary";
import { transcribeRecording } from "@/lib/transcription/transcribe-recording";

const CHOOSE_ANOTHER =
    "The AI provider doesn't offer this model. It may have been retired. Choose another model in Settings.";

const SHUT_DOWN_OR_REROUTED = [
    "gemini-1.5-flash",
    "gemini-1.5-pro",
    "gemini-2.0-flash",
    "gemini-2.5-flash",
    "gemini-2.5-pro",
];

const googleNotFound = {
    error: {
        code: 404,
        message: "The requested resource wasn't found.",
        status: "NOT_FOUND",
    },
};

function savedCredential(
    credential: Record<string, unknown>,
    transcript?: string,
) {
    const rows = new Map<unknown, unknown[]>([
        [
            recordings,
            [
                {
                    id: "rec-1",
                    filename: "Recording",
                    storagePath: "rec-1.mp3",
                    duration: 60_000,
                    filesize: 1000,
                },
            ],
        ],
        [transcriptions, transcript ? [{ text: transcript }] : []],
        [userSettings, [{ autoGenerateTitle: false }]],
        [
            apiCredentials,
            [
                {
                    id: "cred-1",
                    apiKey: "enc",
                    baseUrl: null,
                    defaultModel: null,
                    isDefaultTranscription: true,
                    isDefaultEnhancement: true,
                    ...credential,
                },
            ],
        ],
    ]);
    (db.select as Mock).mockImplementation(() => ({
        from: (table: unknown) => ({
            where: () =>
                Object.assign(Promise.resolve(rows.get(table) ?? []), {
                    limit: async () => rows.get(table) ?? [],
                    orderBy: async () => rows.get(table) ?? [],
                }),
        }),
    }));
}

function stubFetch(respond: () => Response) {
    const urls: string[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
            if (String(input) === "data:,") return new Response();
            urls.push(String(input));
            return respond();
        }),
    );
    return urls;
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the Gemini preset", () => {
    const gemini = findPreset("Google Gemini");

    it("offers no model that Google shut down or answers with another one", () => {
        const offered = [
            gemini?.defaultModel,
            gemini?.chatFallback?.model,
            ...(gemini?.knownTranscriptionModels ?? []),
        ];
        for (const model of SHUT_DOWN_OR_REROUTED) {
            expect(offered).not.toContain(model);
        }
        expect(gemini?.knownTranscriptionModels).toContain(
            gemini?.defaultModel,
        );
    });

    it("transcribes with its default when no model is saved", async () => {
        const urls = stubFetch(() =>
            Response.json({
                candidates: [{ content: { parts: [{ text: "hello" }] } }],
            }),
        );
        savedCredential({ provider: "Google Gemini" });

        await expect(
            transcribeRecording("user-1", "rec-1"),
        ).resolves.toMatchObject({ success: true, text: "hello" });
        expect(urls).toEqual([
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        ]);
    });
});

describe("a saved model the provider no longer has", () => {
    it.each([
        [
            "Google Gemini",
            "gemini-2.0-flash",
            () => Response.json(googleNotFound, { status: 404 }),
        ],
        [
            "OpenAI",
            "gpt-4o-transcribe",
            () =>
                Response.json(
                    {
                        error: {
                            message:
                                "The model `gpt-4o-transcribe` does not exist",
                            code: "model_not_found",
                        },
                    },
                    { status: 404 },
                ),
        ],
    ])("asks for another model when %s can't transcribe with it", async (provider, defaultModel, respond) => {
        const urls = stubFetch(respond);
        savedCredential({ provider, defaultModel });

        const result = await transcribeRecording("user-1", "rec-1");

        expect(result).toEqual({
            success: false,
            errorCode: "AI_MODEL_UNAVAILABLE",
            error: CHOOSE_ANOTHER,
            providerStatus: 404,
        });
        expect(urls).toHaveLength(1);
    });

    it("answers the Transcribe button with the same error", async () => {
        stubFetch(() => Response.json(googleNotFound, { status: 404 }));
        savedCredential({
            provider: "Google Gemini",
            defaultModel: "gemini-2.0-flash",
        });

        const response = await POST(
            new Request("http://x/api/recordings/rec-1/transcribe", {
                method: "POST",
            }),
            { params: Promise.resolve({ id: "rec-1" }) },
        );

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
            code: "AI_MODEL_UNAVAILABLE",
            error: CHOOSE_ANOTHER,
        });
    });

    it("asks for another model when Gemini can't summarize with it", async () => {
        stubFetch(() => Response.json([googleNotFound], { status: 404 }));
        savedCredential(
            { provider: "Google Gemini", defaultModel: "gemini-2.0-flash" },
            "transcript",
        );

        const error = await generateSummaryForRecording(
            "user-1",
            "rec-1",
        ).catch((e: unknown) => e);

        expect(mapErrorToAppError(error)).toMatchObject({
            code: ErrorCode.AI_MODEL_UNAVAILABLE,
            message: CHOOSE_ANOTHER,
        });
    });

    it("keeps other failures as they were", async () => {
        stubFetch(() =>
            Response.json(
                { error: { message: "Bad audio", status: "INVALID_ARGUMENT" } },
                { status: 400 },
            ),
        );
        savedCredential({
            provider: "Google Gemini",
            defaultModel: "gemini-3.5-flash-lite",
        });

        await expect(
            transcribeRecording("user-1", "rec-1"),
        ).resolves.toMatchObject({
            errorCode: "TRANSCRIPTION_FAILED",
            failureKind: "permanent",
        });
    });
});
