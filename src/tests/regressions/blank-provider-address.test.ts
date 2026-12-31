/**
 * Regression: a provider saved without an address used the OpenAI SDK's
 * default. Google Gemini is saved that way, so its summaries and titles
 * sent the user's Google key and the transcript to api.openai.com. The same
 * happened to any other provider whose address was cleared.
 *
 * The OpenAI SDK is real here and `fetch` is stubbed, so these tests see
 * where each request goes and what it carries.
 */

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/lib/env", () => ({
    env: {
        IS_HOSTED: false,
        LLM_REQUEST_TIMEOUT_MS: 60_000,
        WHISPER_REQUEST_TIMEOUT_MS: 60_000,
    },
}));

vi.mock("@/db", () => ({
    db: {
        select: vi.fn(),
        transaction: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
    },
}));

vi.mock("@/lib/auth-server", () => ({
    requireApiSession: vi.fn().mockResolvedValue({ user: { id: "user-1" } }),
}));

vi.mock("@/lib/encryption", () => ({
    decrypt: vi.fn().mockReturnValue("saved-key"),
    encrypt: vi.fn((value: string) => value),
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
    isMynahConfigured: vi.fn().mockReturnValue(false),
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

vi.mock("@/lib/ai/set-default-transcription", () => ({
    setDefaultTranscriptionProvider: vi.fn(),
}));

import { PUT } from "@/app/api/settings/ai/providers/[id]/route";
import { POST } from "@/app/api/settings/ai/providers/route";
import { db } from "@/db";
import {
    apiCredentials,
    recordings,
    transcriptions,
    userSettings,
} from "@/db/schema";
import { generateTitleFromTranscription } from "@/lib/ai/generate-title";
import { ErrorCode } from "@/lib/errors";
import { generateSummaryForRecording } from "@/lib/summary/generate-summary";
import { transcribeRecording } from "@/lib/transcription/transcribe-recording";
import { emitEvent } from "@/lib/webhooks/emit";

const GOOGLE_CHAT =
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

interface Sent {
    url: string;
    authorization: string | null;
    body: unknown;
}

function stubFetch(respond: () => Response): Sent[] {
    const sent: Sent[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init: RequestInit) => {
            // The SDK's own check for FormData support, before an upload.
            if (String(input) === "data:,") return new Response();
            sent.push({
                url: String(input),
                authorization: new Headers(init.headers).get("authorization"),
                body:
                    typeof init.body === "string"
                        ? JSON.parse(init.body)
                        : init.body,
            });
            return respond();
        }),
    );
    return sent;
}

function chatAnswer(content: string) {
    return () => Response.json({ choices: [{ message: { content } }] });
}

function savedRows({
    credential,
    transcript,
}: {
    credential: Record<string, unknown>;
    transcript?: string;
}) {
    const rows = new Map<unknown, unknown[]>([
        [
            recordings,
            [
                {
                    id: "rec-1",
                    userId: "user-1",
                    filename: "Recording",
                    storagePath: "rec-1.mp3",
                    duration: 60_000,
                    filesize: 1000,
                    deletedAt: null,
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
                    userId: "user-1",
                    apiKey: "enc",
                    baseUrl: null,
                    defaultModel: null,
                    isDefaultTranscription: true,
                    isDefaultEnhancement: true,
                    createdAt: new Date("2026-01-01"),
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

beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("Google Gemini without a saved address", () => {
    const messages = [
        expect.objectContaining({ role: "system" }),
        expect.objectContaining({ role: "user" }),
    ];

    it("sends summaries to Google, with only the fields Google documents", async () => {
        const sent = stubFetch(chatAnswer(JSON.stringify({ summary: "S" })));
        savedRows({
            credential: {
                provider: "Google Gemini",
                defaultModel: "gemini-3.8-flash",
            },
            transcript: "secret transcript",
        });

        const result = await generateSummaryForRecording("user-1", "rec-1");

        expect(result.summary).toBe("S");
        expect(sent).toEqual([
            {
                url: GOOGLE_CHAT,
                authorization: "Bearer saved-key",
                body: { model: "gemini-3.8-flash", messages },
            },
        ]);
    });

    it("sends titles to Google, with a Gemini model when none is saved", async () => {
        const sent = stubFetch(chatAnswer("Weekly planning"));
        savedRows({ credential: { provider: "Google Gemini" } });

        await expect(
            generateTitleFromTranscription("user-1", "secret transcript"),
        ).resolves.toBe("Weekly planning");
        expect(sent).toEqual([
            {
                url: GOOGLE_CHAT,
                authorization: "Bearer saved-key",
                body: { model: "gemini-3.5-flash-lite", messages },
            },
        ]);
    });

    it("keeps an address the user saved", async () => {
        const sent = stubFetch(chatAnswer("Weekly planning"));
        savedRows({
            credential: {
                provider: "Google Gemini",
                baseUrl: "https://gateway.example.com/v1",
                defaultModel: "gemini-3.8-flash",
            },
        });

        await generateTitleFromTranscription("user-1", "transcript");

        expect(sent[0]?.url).toBe(
            "https://gateway.example.com/v1/chat/completions",
        );
        expect(sent[0]?.body).toMatchObject({ max_tokens: 50 });
    });

    it("reads Google's errors, which come wrapped in a list", async () => {
        stubFetch(() =>
            Response.json(
                [
                    {
                        error: {
                            code: 400,
                            message: "Please pass a valid API key",
                            status: "INVALID_ARGUMENT",
                        },
                    },
                ],
                { status: 400 },
            ),
        );
        savedRows({
            credential: { provider: "Google Gemini" },
            transcript: "transcript",
        });

        await expect(
            generateSummaryForRecording("user-1", "rec-1"),
        ).rejects.toMatchObject({
            status: 400,
            message: "400 Please pass a valid API key",
        });
    });
});

describe("OpenAI without a saved address", () => {
    it.each(["OpenAI", "openai"])("uses OpenAI for %s", async (provider) => {
        const sent = stubFetch(chatAnswer("Weekly planning"));
        savedRows({ credential: { provider } });

        await generateTitleFromTranscription("user-1", "transcript");

        expect(sent[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    });

    it("still follows OPENAI_BASE_URL, which the SDK reads itself", async () => {
        vi.stubEnv("OPENAI_BASE_URL", "https://proxy.example.com/v1");
        const sent = stubFetch(chatAnswer("Weekly planning"));
        savedRows({ credential: { provider: "OpenAI" } });

        await generateTitleFromTranscription("user-1", "transcript");

        expect(sent[0]?.url).toBe(
            "https://proxy.example.com/v1/chat/completions",
        );
    });
});

describe.each([
    ["Groq", null],
    ["Together AI", ""],
    ["OpenRouter", null],
    ["LM Studio", null],
    ["Ollama", "  "],
    ["Custom", null],
    ["My proxy", null],
])("%s without a saved address", (provider, baseUrl) => {
    const message = `${provider} has no address saved. Add its address in Settings. If its key is from OpenAI, use https://api.openai.com/v1.`;

    it("sends no transcript anywhere for a summary", async () => {
        const sent = stubFetch(chatAnswer("{}"));
        savedRows({
            credential: { provider, baseUrl },
            transcript: "secret transcript",
        });

        await expect(
            generateSummaryForRecording("user-1", "rec-1"),
        ).rejects.toMatchObject({
            code: ErrorCode.AI_PROVIDER_ADDRESS_MISSING,
            statusCode: 400,
            message,
        });
        expect(sent).toEqual([]);
    });

    it("sends no transcript anywhere for a title", async () => {
        const sent = stubFetch(chatAnswer("Title"));
        savedRows({ credential: { provider, baseUrl } });

        await expect(
            generateTitleFromTranscription("user-1", "secret transcript"),
        ).resolves.toBeNull();
        expect(sent).toEqual([]);
    });

    it("sends no audio anywhere", async () => {
        const sent = stubFetch(() => Response.json({ text: "hello" }));
        savedRows({
            credential: { provider, baseUrl, defaultModel: "whisper-1" },
        });

        await expect(
            transcribeRecording("user-1", "rec-1"),
        ).resolves.toMatchObject({
            success: false,
            errorCode: "AI_PROVIDER_ADDRESS_MISSING",
            error: message,
        });
        expect(sent).toEqual([]);
        expect(emitEvent).toHaveBeenCalledWith(
            "transcription.failed",
            "user-1",
            "rec-1",
            { error: message },
        );
    });
});

it("transcribes with OpenAI when an OpenAI provider has no address", async () => {
    const sent = stubFetch(() => Response.json({ text: "hello" }));
    savedRows({
        credential: { provider: "OpenAI", defaultModel: "whisper-1" },
    });

    await expect(transcribeRecording("user-1", "rec-1")).resolves.toMatchObject(
        { success: true, text: "hello" },
    );
    expect(sent[0]?.url).toBe("https://api.openai.com/v1/audio/transcriptions");
});

it("sends an OpenAI key to OpenAI once the address from the error is saved", async () => {
    const sent = stubFetch(chatAnswer("Weekly planning"));
    savedRows({
        credential: { provider: "Groq", baseUrl: "https://api.openai.com/v1" },
    });

    await generateTitleFromTranscription("user-1", "transcript");

    expect(sent[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(sent[0]?.body).toMatchObject({ model: "gpt-6-luna" });
});

describe("saving a provider", () => {
    function add(body: Record<string, unknown>) {
        return POST(
            new Request("http://x/api/settings/ai/providers", {
                method: "POST",
                body: JSON.stringify({ apiKey: "key", ...body }),
            }),
        );
    }

    beforeEach(() => {
        (db.transaction as Mock).mockResolvedValue([{ id: "cred-1" }]);
    });

    it.each([
        "Custom",
        "Groq",
        "Ollama",
        "My proxy",
    ])("asks for the address when %s is added without one", async (provider) => {
        const response = await add({ provider, baseUrl: " " });

        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
            error: "Enter the service's address",
            details: { field: "baseUrl" },
        });
        expect(db.transaction).not.toHaveBeenCalled();
    });

    it.each([
        "OpenAI",
        "Google Gemini",
        "ElevenLabs",
    ])("adds %s without an address", async (provider) => {
        expect((await add({ provider, baseUrl: null })).status).toBe(200);
    });

    it("asks for the address when an edit clears it", async () => {
        savedRows({
            credential: {
                provider: "Groq",
                baseUrl: "https://api.groq.com/openai/v1",
            },
        });

        const response = await PUT(
            new Request("http://x/api/settings/ai/providers/cred-1", {
                method: "PUT",
                body: JSON.stringify({ baseUrl: null }),
            }),
            { params: Promise.resolve({ id: "cred-1" }) },
        );

        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
            details: { field: "baseUrl" },
        });
        expect(db.transaction).not.toHaveBeenCalled();
    });
});
