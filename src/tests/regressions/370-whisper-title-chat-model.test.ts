/**
 * Regression for #370: automatic titles fell back to `gpt-4o-mini` whenever
 * the credential's default model was a Whisper id, regardless of provider.
 * Groq and Together don't serve that model and OpenRouter expects
 * `openai/gpt-4o-mini`, so title generation failed there while summaries
 * (which already picked a per-provider chat model) worked.
 *
 * Both call sites now go through `resolveChatModel`. These tests pin each
 * provider branch, the non-Whisper passthrough, and that titles and
 * summaries actually send the resolved model.
 */

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/db", () => ({
    db: {
        select: vi.fn(),
    },
}));

vi.mock("@/lib/env", () => ({
    env: { LLM_REQUEST_TIMEOUT_MS: 10 * 60 * 1000 },
}));

vi.mock("@/lib/encryption", () => ({
    decrypt: vi.fn().mockReturnValue("fake-api-key"),
}));

vi.mock("@/lib/encryption/fields", () => ({
    decryptJsonField: vi.fn().mockReturnValue(null),
    decryptText: vi.fn((value: string) => value),
}));

vi.mock("@/lib/posthog-server", () => ({
    captureServerEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/transcription/persist", () => ({
    upsertEnhancement: vi.fn().mockResolvedValue({ committed: true }),
}));

const { chatCompletionsCreate } = vi.hoisted(() => ({
    chatCompletionsCreate: vi.fn(),
}));

vi.mock("openai", () => {
    // biome-ignore lint/complexity/useArrowFunction: mock must be constructable
    const MockOpenAI = vi.fn(function () {
        return {
            chat: { completions: { create: chatCompletionsCreate } },
        };
    });
    return { OpenAI: MockOpenAI };
});

import { db } from "@/db";
import { DEFAULT_CHAT_MODEL, resolveChatModel } from "@/lib/ai/chat-model";
import { generateTitleFromTranscription } from "@/lib/ai/generate-title";
import { findPreset } from "@/lib/ai/provider-presets";
import { generateSummaryForRecording } from "@/lib/summary/generate-summary";

function preset(name: string) {
    const p = findPreset(name);
    if (!p) throw new Error(`missing preset ${name}`);
    return p;
}

const groq = preset("Groq");
const together = preset("Together AI");
const openRouter = preset("OpenRouter");

const whisperCases = [
    {
        provider: "Groq",
        baseUrl: groq.baseUrl,
        defaultModel: groq.defaultModel,
        expected: "openai/gpt-oss-20b",
    },
    {
        provider: "Together AI",
        baseUrl: together.baseUrl,
        defaultModel: together.defaultModel,
        expected: "Qwen/Qwen3.5-9B",
    },
    {
        provider: "OpenRouter",
        baseUrl: openRouter.baseUrl,
        defaultModel: "openai/whisper-large-v3",
        expected: "openai/gpt-6-luna",
    },
    {
        provider: "OpenAI",
        baseUrl: null,
        defaultModel: "whisper-1",
        expected: "gpt-6-luna",
    },
] as const;

describe("resolveChatModel", () => {
    it("uses the Whisper-default presets this fix depends on", () => {
        expect(groq.defaultModel).toContain("whisper");
        expect(together.defaultModel).toContain("whisper");
    });

    it.each(
        whisperCases,
    )("swaps a Whisper default for a chat model on $provider", ({
        provider,
        baseUrl,
        defaultModel,
        expected,
    }) => {
        expect(resolveChatModel({ provider, baseUrl, defaultModel })).toBe(
            expected,
        );
    });

    it("keeps the v0.7.1 model on a local server", () => {
        expect(
            resolveChatModel({
                provider: "LM Studio",
                baseUrl: "http://localhost:1234/v1",
                defaultModel: "whisper-large-v3",
            }),
        ).toBe("gpt-4o-mini");
    });

    it.each([
        { baseUrl: groq.baseUrl, defaultModel: "llama-3.3-70b-versatile" },
        {
            baseUrl: together.baseUrl,
            defaultModel: "Qwen/Qwen2.5-72B-Instruct-Turbo",
        },
        {
            baseUrl: openRouter.baseUrl,
            defaultModel: "google/gemini-2.5-flash-lite",
        },
        { baseUrl: null, defaultModel: "gpt-5-mini" },
    ])("passes a non-Whisper model through unchanged ($defaultModel)", (credential) => {
        expect(resolveChatModel({ provider: "OpenAI", ...credential })).toBe(
            credential.defaultModel,
        );
    });

    it.each([
        ["OpenAI", null, "gpt-4o-transcribe", "gpt-6-luna"],
        ["OpenAI", null, "gpt-4o-mini-transcribe", "gpt-6-luna"],
        ["OpenAI", null, "gpt-4o-transcribe-diarize", "gpt-6-luna"],
        [
            "OpenRouter",
            openRouter.baseUrl,
            "openai/gpt-4o-transcribe",
            "openai/gpt-6-luna",
        ],
        [
            "Together AI",
            together.baseUrl,
            "nvidia/parakeet-tdt-0.6b-v3",
            "Qwen/Qwen3.5-9B",
        ],
        ["Google Gemini", null, "gemini-transcribe-1", "gemini-3.5-flash-lite"],
        ["Groq", groq.baseUrl, "Whisper-Large-V3", "openai/gpt-oss-20b"],
    ])("swaps other transcription-only models too (%s, %s, %s)", (provider, baseUrl, defaultModel, expected) => {
        expect(resolveChatModel({ provider, baseUrl, defaultModel })).toBe(
            expected,
        );
    });

    it("falls back to the default chat model when no model is set", () => {
        expect(
            resolveChatModel({
                provider: "OpenAI",
                baseUrl: null,
                defaultModel: null,
            }),
        ).toBe(DEFAULT_CHAT_MODEL);
        expect(
            resolveChatModel({
                provider: "OpenAI",
                baseUrl: null,
                defaultModel: "",
            }),
        ).toBe(DEFAULT_CHAT_MODEL);
    });
});

function credentialRow(c: {
    provider: string;
    baseUrl: string | null;
    defaultModel: string;
}) {
    return {
        id: "creds-1",
        provider: c.provider,
        apiKey: "enc-1",
        baseUrl: c.baseUrl,
        defaultModel: c.defaultModel,
        isDefaultEnhancement: true,
        createdAt: new Date("2026-01-01"),
    };
}

function mockLimit(rows: unknown[]) {
    (db.select as Mock).mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue(
                Object.assign(Promise.resolve(rows), {
                    limit: vi.fn().mockResolvedValue(rows),
                }),
            ),
        }),
    });
}

function mockCredentials(rows: unknown[]) {
    (db.select as Mock).mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
                orderBy: vi.fn().mockResolvedValue(rows),
            }),
        }),
    });
}

function sentModel(): string {
    expect(chatCompletionsCreate).toHaveBeenCalledOnce();
    return (chatCompletionsCreate.mock.calls[0][0] as { model: string }).model;
}

describe("enhancement call sites use the resolved chat model", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it.each(
        whisperCases,
    )("titles on $provider with a Whisper default send $expected", async (c) => {
        chatCompletionsCreate.mockResolvedValue({
            choices: [{ message: { content: "Weekly Planning Sync" } }],
        });
        mockLimit([]); // user settings
        mockCredentials([credentialRow(c)]);

        const title = await generateTitleFromTranscription(
            "user-1",
            "some transcript text",
        );

        expect(title).toBe("Weekly Planning Sync");
        expect(sentModel()).toBe(c.expected);
    });

    it.each(
        whisperCases,
    )("summaries on $provider with a Whisper default send $expected", async (c) => {
        chatCompletionsCreate.mockResolvedValue({
            choices: [
                {
                    message: {
                        content: JSON.stringify({
                            summary: "A summary",
                            keyPoints: [],
                            actionItems: [],
                        }),
                    },
                },
            ],
        });
        mockLimit([{ id: "rec-1", userId: "user-1" }]); // recording
        mockLimit([{ text: "raw transcript" }]); // transcription
        mockLimit([]); // user settings
        mockCredentials([credentialRow(c)]);

        const result = await generateSummaryForRecording("user-1", "rec-1");

        expect(sentModel()).toBe(c.expected);
        expect(result.model).toBe(c.expected);
    });
});
