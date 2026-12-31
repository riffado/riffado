/**
 * Regression for #372: summary and title clients were created with only
 * `apiKey` and `baseURL`, so they ran at the OpenAI SDK defaults (600 s per
 * attempt, `maxRetries: 2`). A timed-out summary was resent up to three
 * times, and on the Docker image Bun closed the connection after ~300 s of
 * silence before the SDK timeout could fire, which the SDK also retried.
 *
 * Both call sites now use `createChatClient`, which applies
 * `LLM_REQUEST_TIMEOUT_MS` through response-body reading, disables SDK
 * retries and routes through the transcription fetch that lifts the
 * transport idle limit.
 */

import { createServer, type RequestListener, type Server } from "node:http";
import {
    afterAll,
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    type Mock,
    vi,
} from "vitest";

const { testEnv, originalNextPhase } = vi.hoisted(() => {
    const originalNextPhase = process.env.NEXT_PHASE;
    process.env.NEXT_PHASE = "phase-production-build";
    return {
        testEnv: { LLM_REQUEST_TIMEOUT_MS: 10 * 60 * 1000 },
        originalNextPhase,
    };
});

vi.mock("@/lib/env", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    env: testEnv,
}));

vi.mock("@/db", () => ({
    db: {
        select: vi.fn(),
    },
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

import { APIConnectionError, APIConnectionTimeoutError } from "openai";
import { db } from "@/db";
import { createChatClient } from "@/lib/ai/chat-client";
import { generateTitleFromTranscription } from "@/lib/ai/generate-title";
import { envSchema } from "@/lib/env";
import { ErrorCode, mapErrorToAppError } from "@/lib/errors";
import { generateSummaryForRecording } from "@/lib/summary/generate-summary";

afterAll(() => {
    if (originalNextPhase === undefined) {
        delete process.env.NEXT_PHASE;
    } else {
        process.env.NEXT_PHASE = originalNextPhase;
    }
});

const servers: Server[] = [];

async function serve(handler: RequestListener): Promise<string> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
        throw new Error("Expected a TCP server address");
    }
    return `http://127.0.0.1:${address.port}`;
}

function chatCompletion(content: string): Response {
    return new Response(
        JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion",
            created: 0,
            model: "gpt-4o-mini",
            choices: [
                {
                    index: 0,
                    finish_reason: "stop",
                    message: { role: "assistant", content },
                },
            ],
        }),
        { headers: { "content-type": "application/json" } },
    );
}

function chatCalls(fetchMock: Mock) {
    return fetchMock.mock.calls.filter(([input]) =>
        String(input).endsWith("/chat/completions"),
    );
}

const credential = {
    id: "creds-1",
    provider: "OpenAI",
    apiKey: "enc-1",
    baseUrl: "http://localhost:9876/v1",
    defaultModel: "gpt-4o-mini",
    isDefaultEnhancement: true,
    createdAt: new Date("2026-01-01"),
};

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

function mockSummaryLookups(saved: Record<string, unknown> = {}) {
    mockLimit([{ id: "rec-1", userId: "user-1" }]);
    mockLimit([{ text: "raw transcript" }]);
    mockLimit([]);
    mockCredentials([{ ...credential, ...saved }]);
}

function mockTitleLookups(saved: Record<string, unknown> = {}) {
    mockLimit([]);
    mockCredentials([{ ...credential, ...saved }]);
}

beforeEach(() => {
    vi.clearAllMocks();
    testEnv.LLM_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
});

afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await Promise.all(
        servers.splice(0).map(
            (server) =>
                new Promise<void>((resolve, reject) => {
                    server.closeAllConnections();
                    server.close((error) =>
                        error ? reject(error) : resolve(),
                    );
                }),
        ),
    );
});

describe("LLM_REQUEST_TIMEOUT_MS env contract", () => {
    it("defaults to the previous SDK timeout of 10 minutes", () => {
        expect(envSchema.parse({}).LLM_REQUEST_TIMEOUT_MS).toBe(600_000);
    });

    it("parses an operator override", () => {
        expect(
            envSchema.parse({ LLM_REQUEST_TIMEOUT_MS: "1800000" })
                .LLM_REQUEST_TIMEOUT_MS,
        ).toBe(30 * 60 * 1000);
    });

    it.each(["0", "-1", "10m", "1.5"])("rejects %s", (value) => {
        expect(() =>
            envSchema.parse({ LLM_REQUEST_TIMEOUT_MS: value }),
        ).toThrow();
    });
});

describe("summary and title requests", () => {
    it("sends summaries with the idle limit lifted and a deadline signal", async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            chatCompletion(
                JSON.stringify({
                    summary: "A summary",
                    keyPoints: [],
                    actionItems: [],
                }),
            ),
        );
        vi.stubGlobal("fetch", fetchMock);
        mockSummaryLookups();

        const result = await generateSummaryForRecording("user-1", "rec-1");

        expect(result.summary).toBe("A summary");
        const calls = chatCalls(fetchMock);
        expect(calls).toHaveLength(1);
        expect(String(calls[0]?.[0])).toBe(
            "http://localhost:9876/v1/chat/completions",
        );
        expect(calls[0]?.[1]).toMatchObject({ timeout: false });
        expect(calls[0]?.[1].signal).toBeInstanceOf(AbortSignal);
    });

    it("sends titles with the idle limit lifted and a deadline signal", async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValue(chatCompletion("Weekly planning"));
        vi.stubGlobal("fetch", fetchMock);
        mockTitleLookups();

        const title = await generateTitleFromTranscription(
            "user-1",
            "some transcript text",
        );

        expect(title).toBe("Weekly planning");
        const calls = chatCalls(fetchMock);
        expect(calls).toHaveLength(1);
        expect(calls[0]?.[1]).toMatchObject({ timeout: false });
        expect(calls[0]?.[1].signal).toBeInstanceOf(AbortSignal);
    });

    it.each([
        ["Google Gemini", null, "gemini-3.8-flash"],
        ["Ollama", "http://localhost:11434/v1", null],
        ["Groq", "https://api.groq.com/openai/v1", "whisper-large-v3"],
    ])("sends %s summaries and titles the same way", async (provider, baseUrl, defaultModel) => {
        const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) =>
            chatCompletion("Weekly planning"),
        );
        vi.stubGlobal("fetch", fetchMock);
        const saved = { provider, baseUrl, defaultModel };

        mockSummaryLookups(saved);
        await generateSummaryForRecording("user-1", "rec-1");
        mockTitleLookups(saved);
        await generateTitleFromTranscription("user-1", "some transcript text");

        const calls = chatCalls(fetchMock);
        expect(calls).toHaveLength(2);
        for (const [, init] of calls) {
            expect(init).toMatchObject({ timeout: false });
            expect(init.signal).toBeInstanceOf(AbortSignal);
        }
    });

    it("does not resend a summary after a provider error", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const fetchMock = vi
            .fn()
            .mockResolvedValue(new Response("overloaded", { status: 503 }));
        vi.stubGlobal("fetch", fetchMock);
        mockSummaryLookups();

        await expect(
            generateSummaryForRecording("user-1", "rec-1"),
        ).rejects.toMatchObject({ status: 503 });
        expect(chatCalls(fetchMock)).toHaveLength(1);
    });

    it("does not resend a title after a provider error", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const fetchMock = vi
            .fn()
            .mockResolvedValue(new Response("overloaded", { status: 503 }));
        vi.stubGlobal("fetch", fetchMock);
        mockTitleLookups();

        await expect(
            generateTitleFromTranscription("user-1", "some transcript text"),
        ).resolves.toBeNull();
        expect(chatCalls(fetchMock)).toHaveLength(1);
    });

    it("still retries a rate limit, which the provider never processed", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(
                new Response("slow down", {
                    status: 429,
                    headers: { "retry-after": "0" },
                }),
            )
            .mockResolvedValueOnce(chatCompletion("ok"));
        vi.stubGlobal("fetch", fetchMock);

        const client = createChatClient(credential, "test-key");
        const response = await client.chat.completions.create({
            model: "gpt-4o-mini",
            messages: [{ role: "user", content: "hi" }],
        });

        expect(response.choices[0]?.message.content).toBe("ok");
        expect(chatCalls(fetchMock)).toHaveLength(2);
    });
});

describe("LLM_REQUEST_TIMEOUT_MS over HTTP", () => {
    it("aborts a model that never answers once, without resending the prompt", async () => {
        testEnv.LLM_REQUEST_TIMEOUT_MS = 200;
        let chatRequests = 0;
        const url = await serve((request) => {
            request.resume();
            chatRequests += 1;
        });
        const client = createChatClient(
            { provider: "Custom", baseUrl: `${url}/v1` },
            "test-key",
        );

        await expect(
            client.chat.completions.create({
                model: "local-model",
                messages: [{ role: "user", content: "long transcript" }],
            }),
        ).rejects.toBeInstanceOf(APIConnectionTimeoutError);
        expect(chatRequests).toBe(1);
    });

    it("keeps the deadline active while the response body is read", async () => {
        testEnv.LLM_REQUEST_TIMEOUT_MS = 200;
        let chatRequests = 0;
        const url = await serve((request, response) => {
            request.resume();
            chatRequests += 1;
            response.writeHead(200, { "content-type": "application/json" });
            response.write('{"choices":');
        });
        const client = createChatClient(
            { provider: "Custom", baseUrl: `${url}/v1` },
            "test-key",
        );

        await expect(
            client.chat.completions.create({
                model: "local-model",
                messages: [{ role: "user", content: "long transcript" }],
            }),
        ).rejects.toBeInstanceOf(APIConnectionTimeoutError);
        expect(chatRequests).toBe(1);
    });

    it.each([
        ["stalls until the deadline", false],
        ["drops the connection", true],
    ])("reports a summary as a provider failure when the server sends headers and then %s", async (_name, drops) => {
        testEnv.LLM_REQUEST_TIMEOUT_MS = drops ? 5000 : 200;
        const error = vi
            .spyOn(console, "error")
            .mockImplementation(() => undefined);
        let chatRequests = 0;
        const url = await serve((request, response) => {
            request.resume();
            chatRequests += 1;
            response.writeHead(200, { "content-type": "application/json" });
            response.write('{"choices":', () => {
                if (drops) response.destroy();
            });
        });
        mockSummaryLookups({ provider: "Custom", baseUrl: `${url}/v1` });

        const failure = await generateSummaryForRecording(
            "user-1",
            "rec-1",
        ).catch((e: unknown) => e);

        expect(failure).toBeInstanceOf(APIConnectionError);
        expect(mapErrorToAppError(failure)).toMatchObject({
            code: ErrorCode.UPSTREAM_BAD_RESPONSE,
            statusCode: 502,
        });
        expect(error).toHaveBeenCalledOnce();
        expect(String(error.mock.calls[0]?.[0])).toContain(
            "[ai] summary request failed: no response",
        );
        expect(chatRequests).toBe(1);
    });

    it("passes on a response that has no body", async () => {
        const url = await serve((request, response) => {
            request.resume();
            response.writeHead(204).end();
        });
        const client = createChatClient(
            { provider: "Custom", baseUrl: `${url}/v1` },
            "test-key",
        );

        await expect(
            client.chat.completions.create({
                model: "local-model",
                messages: [{ role: "user", content: "hi" }],
            }),
        ).resolves.toBeNull();
    });

    it("waits for a slow model that answers within the deadline", async () => {
        testEnv.LLM_REQUEST_TIMEOUT_MS = 5000;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const url = await serve((request, response) => {
            request.resume();
            timers.push(
                setTimeout(() => {
                    response.writeHead(200, {
                        "content-type": "application/json",
                    });
                    void chatCompletion("done")
                        .text()
                        .then((body) => response.end(body));
                }, 300),
            );
        });
        const client = createChatClient(
            { provider: "Custom", baseUrl: `${url}/v1` },
            "test-key",
        );

        try {
            const response = await client.chat.completions.create({
                model: "local-model",
                messages: [{ role: "user", content: "long transcript" }],
            });
            expect(response.choices[0]?.message.content).toBe("done");
        } finally {
            for (const timer of timers) clearTimeout(timer);
        }
    });
});
