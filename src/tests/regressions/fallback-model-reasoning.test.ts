/**
 * Regression: a provider saved with only a Whisper model gets a fallback
 * chat model for summaries and titles. Groq shut down
 * llama-3.1-8b-instant on 16 August 2026 and Together removed
 * Meta-Llama-3.1-8B-Instruct-Turbo on 6 March 2026, so both failed.
 *
 * Their replacements reason before they answer, and those tokens count
 * against the limit. The stub below spends them first, as the providers do.
 */

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/db", () => ({ db: { select: vi.fn() } }));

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
    captureServerEvent: vi.fn(),
    captureServerException: vi.fn(),
}));

vi.mock("@/lib/transcription/persist", () => ({
    upsertEnhancement: vi.fn().mockResolvedValue({ committed: true }),
}));

import { db } from "@/db";
import { buildChatCompletionParams } from "@/lib/ai/chat-completion-params";
import { resolveChat } from "@/lib/ai/chat-model";
import { generateTitleFromTranscription } from "@/lib/ai/generate-title";
import { findPreset } from "@/lib/ai/provider-presets";
import { generateSummaryForRecording } from "@/lib/summary/generate-summary";

interface ChatBody {
    model: string;
    max_tokens: number;
    temperature?: number;
    reasoning_effort?: string;
    reasoning?: { enabled: boolean };
}

const VISIBLE_TOKENS = 20;

function reasoningTokens(body: ChatBody): number {
    if (body.reasoning?.enabled === false) return 0;
    return body.reasoning_effort === "low" ? 600 : 3000;
}

function stubProvider(content: string) {
    const bodies: ChatBody[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init: RequestInit) => {
            const body = JSON.parse(String(init.body)) as ChatBody;
            bodies.push(body);
            const fits =
                reasoningTokens(body) + VISIBLE_TOKENS <= body.max_tokens;
            return Response.json({
                choices: [
                    {
                        message: { content: fits ? content : "" },
                        finish_reason: fits ? "stop" : "length",
                    },
                ],
            });
        }),
    );
    return bodies;
}

function selectReturning(terminal: "limit" | "orderBy", rows: unknown[]) {
    (db.select as Mock).mockReturnValueOnce({
        from: () => ({
            where: () =>
                Object.assign(Promise.resolve(rows), {
                    [terminal]: () => Promise.resolve(rows),
                }),
        }),
    });
}

function whisperOnly(provider: string, baseUrl?: string) {
    const preset = findPreset(provider);
    if (!preset) throw new Error(`missing preset ${provider}`);
    return {
        id: "cred-1",
        provider,
        apiKey: "enc",
        baseUrl: baseUrl ?? preset.baseUrl,
        defaultModel: preset.defaultModel,
        isDefaultEnhancement: true,
        createdAt: new Date("2026-01-01"),
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe.each([
    ["Groq", "openai/gpt-oss-20b", undefined],
    ["Together AI", "Qwen/Qwen3.5-9B", undefined],
    ["Together AI", "Qwen/Qwen3.5-9B", "https://api.together.ai/v1"],
    ["Groq", "openai/gpt-oss-20b", "https://gateway.example.com/groq"],
    ["Together AI", "Qwen/Qwen3.5-9B", "https://gateway.example.com/together"],
])("a Whisper-only %s provider (%s, address %s)", (provider, model, baseUrl) => {
    it("gets a title", async () => {
        const bodies = stubProvider("Weekly planning");
        selectReturning("limit", []);
        selectReturning("orderBy", [whisperOnly(provider, baseUrl)]);

        await expect(
            generateTitleFromTranscription("user-1", "transcript"),
        ).resolves.toBe("Weekly planning");
        expect(bodies.map((b) => b.model)).toEqual([model]);
    });

    it("gets a summary", async () => {
        stubProvider(JSON.stringify({ summary: "They planned the week" }));
        selectReturning("limit", [{ id: "rec-1", userId: "user-1" }]);
        selectReturning("limit", [{ text: "transcript" }]);
        selectReturning("limit", []);
        selectReturning("orderBy", [whisperOnly(provider, baseUrl)]);

        const result = await generateSummaryForRecording("user-1", "rec-1");

        expect(result).toMatchObject({
            summary: "They planned the week",
            provider,
            model,
        });
    });
});

describe("fallback options", () => {
    const messages = [{ role: "user" as const, content: "hi" }];
    function request(baseUrl: string, defaultModel: string | null) {
        return buildChatCompletionParams({
            ...resolveChat({ provider: "OpenAI", baseUrl, defaultModel }),
            messages,
            temperature: 0.7,
            maxTokens: 50,
        });
    }

    it("don't apply to the same model when the user saved it", () => {
        expect(
            request("https://api.groq.com/openai/v1", "openai/gpt-oss-20b"),
        ).toEqual({
            model: "openai/gpt-oss-20b",
            messages,
            temperature: 0.7,
            max_tokens: 50,
        });
    });

    it("switch reasoning off on Together's documented address", () => {
        expect(
            request("https://api.together.ai/v1", "openai/whisper-large-v3"),
        ).toEqual(
            request("https://api.together.xyz/v1", "openai/whisper-large-v3"),
        );
    });

    it("leave only room to reason on a proxy, with a model Groq serves", () => {
        expect(
            request("https://gateway.example.com/groq", "whisper-large-v3"),
        ).toEqual({
            model: "openai/gpt-oss-20b",
            messages,
            temperature: 0.7,
            max_tokens: 50 + 16_384,
        });
    });

    it("cover a provider saved without a model", () => {
        expect(request("https://api.groq.com/openai/v1", null)).toMatchObject({
            model: "openai/gpt-oss-20b",
            reasoning_effort: "low",
        });
        expect(request("https://openrouter.ai/api/v1", null).model).toBe(
            "openai/gpt-6-luna",
        );
    });
});
