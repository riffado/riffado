/**
 * Regression: a local model server (LM Studio, Ollama, vLLM) with no saved
 * chat model got the new OpenAI fallback, gpt-6-luna, and with it
 * `max_completion_tokens` and `reasoning_effort` instead of the
 * `max_tokens` and `temperature` it got up to v0.7.1.
 */

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/db", () => ({ db: { select: vi.fn() } }));

vi.mock("@/lib/env", () => ({
    env: { LLM_REQUEST_TIMEOUT_MS: 10 * 60 * 1000 },
}));

vi.mock("@/lib/encryption", () => ({
    decrypt: vi.fn().mockReturnValue("saved-key"),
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
import { apiCredentials, recordings, transcriptions } from "@/db/schema";
import { isPrivateServer } from "@/lib/ai/provider-presets";
import { modelRetirementFor } from "@/lib/ai/retiring-models";
import { ErrorCode, mapErrorToAppError } from "@/lib/errors";
import { generateSummaryForRecording } from "@/lib/summary/generate-summary";

function savedCredential(credential: Record<string, unknown>) {
    const rows = new Map<unknown, unknown[]>([
        [recordings, [{ id: "rec-1" }]],
        [transcriptions, [{ text: "transcript" }]],
        [
            apiCredentials,
            [
                {
                    id: "cred-1",
                    apiKey: "enc",
                    defaultModel: null,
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

async function sentBody(credential: Record<string, unknown>) {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init: RequestInit) => {
            bodies.push(JSON.parse(String(init.body)));
            return Response.json({
                choices: [{ message: { content: '{"summary":"S"}' } }],
            });
        }),
    );
    savedCredential(credential);
    await generateSummaryForRecording("user-1", "rec-1");
    expect(bodies).toHaveLength(1);
    const { messages: _messages, ...params } = bodies[0];
    return params;
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("isPrivateServer", () => {
    it.each([
        ["LM Studio", "http://localhost:1234/v1"],
        ["Ollama", "https://ollama.example.com/v1"],
        ["Custom", "http://localhost:8000/v1"],
        ["Custom", "http://127.0.0.1:8000/v1"],
        ["Custom", "http://10.0.0.5:8000/v1"],
        ["Custom", "http://172.16.0.1/v1"],
        ["Custom", "http://192.168.1.20:8000/v1"],
        ["Custom", "http://100.100.1.2:8000/v1"],
        ["Custom", "http://[::1]:8000/v1"],
        ["Custom", "http://[fd12:3456::1]:8000/v1"],
        ["Custom", "http://[fe80::1]:8000/v1"],
        ["Custom", "http://[::ffff:192.168.1.20]:8000/v1"],
        ["Custom", "http://host.docker.internal:11434/v1"],
        ["Custom", "http://litellm:4000"],
        ["OpenAI", "http://nas.local:8000/v1"],
        ["Custom", "http://ai.lan/v1"],
        ["Custom", "http://ai.home.arpa/v1"],
    ])("is true for %s at %s", (provider, baseURL) => {
        expect(isPrivateServer(provider, baseURL)).toBe(true);
    });

    it.each([
        ["OpenAI", undefined],
        ["OpenAI", "https://api.openai.com/v1"],
        ["Custom", "https://litellm.example.com/v1"],
        ["Custom", "http://172.32.0.1/v1"],
        ["Custom", "http://8.8.8.8/v1"],
        ["Custom", "http://[2606:4700::1111]/v1"],
        ["Custom", "https://10.example.com/v1"],
        ["Custom", "https://localhost.example.com/v1"],
        ["Custom", "not a url"],
    ])("is false for %s at %s", (provider, baseURL) => {
        expect(isPrivateServer(provider, baseURL)).toBe(false);
    });
});

describe("a private server without a usable chat model", () => {
    it.each([
        ["LM Studio", "http://localhost:1234/v1", null],
        ["Ollama", "http://ollama:11434/v1", ""],
        ["Custom", "http://192.168.1.20:8000/v1", null],
        ["Custom", "http://192.168.1.20:8000/v1", "whisper-large-v3"],
        ["Custom", "http://litellm:4000", "gpt-4o-transcribe"],
    ])("gets the same request as in v0.7.1 (%s, %s, %s)", async (provider, baseUrl, defaultModel) => {
        await expect(
            sentBody({ provider, baseUrl, defaultModel }),
        ).resolves.toEqual({
            model: "gpt-4o-mini",
            temperature: 0.5,
            max_tokens: 2000,
        });
    });

    it.each([
        ["Ollama", 404, 'model "gpt-4o-mini" not found, try pulling it first'],
        [
            "a proxy to OpenAI, once it's retired",
            404,
            "litellm.NotFoundError: OpenAIException - The model `gpt-4o-mini` does not exist or you do not have access to it.",
        ],
        [
            "LiteLLM without that model",
            400,
            "/chat/completions: Invalid model name passed in model=gpt-4o-mini. Call `/v1/models` to view available models for your key.",
        ],
    ])("asks for another model when %s doesn't have it", async (_name, status, message) => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () =>
                Response.json({ error: { message } }, { status }),
            ),
        );
        savedCredential({
            provider: "Custom",
            baseUrl: "http://litellm:4000",
        });

        const error = await generateSummaryForRecording(
            "user-1",
            "rec-1",
        ).catch((e: unknown) => e);

        expect(mapErrorToAppError(error)).toMatchObject({
            code: ErrorCode.AI_MODEL_UNAVAILABLE,
            message: expect.stringContaining("Choose another model"),
        });
    });

    it.each([
        ["Custom", "http://litellm:4000"],
        ["OpenAI", "http://192.168.1.20:8000/v1"],
        ["LM Studio", "http://localhost:1234/v1"],
    ])("shows no retirement notice (%s, %s)", (provider, baseUrl) => {
        expect(
            modelRetirementFor({ provider, baseUrl, defaultModel: null }),
        ).toBeNull();
    });
});

describe("everything else keeps the parameters for OpenAI's models", () => {
    it.each([
        ["OpenAI", null, null],
        ["Custom", "https://litellm.example.com/v1", null],
        ["Custom", "http://litellm:4000", "gpt-6-luna"],
    ])("%s, %s, %s", async (provider, baseUrl, defaultModel) => {
        const body = await sentBody({ provider, baseUrl, defaultModel });

        expect(body).toMatchObject({
            model: "gpt-6-luna",
            reasoning_effort: "low",
        });
        expect(body).toHaveProperty("max_completion_tokens");
        expect(body).not.toHaveProperty("max_tokens");
        expect(body).not.toHaveProperty("temperature");
    });
});
