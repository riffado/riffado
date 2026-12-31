/**
 * Regression: in v0.7.1 the Edit provider dialog let people pick another
 * service and filled in its address and model, but the new name was never
 * saved. Such a row is stored as "OpenAI" with Groq's address, so it was
 * shown as OpenAI, and everything that depends on the name (transcription
 * style, summaries support) followed the wrong service.
 *
 * The saved address now decides when it is exactly a preset's address.
 */

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/lib/env", () => ({
    env: { IS_HOSTED: false, LLM_REQUEST_TIMEOUT_MS: 10 * 60 * 1000 },
}));

vi.mock("@/db", () => ({
    db: { select: vi.fn(), transaction: vi.fn() },
}));

vi.mock("@/lib/hosted/transcription/mynah", () => ({
    isMynahConfigured: vi.fn().mockReturnValue(false),
}));

vi.mock("@/lib/entitlements", () => ({ getEntitlements: vi.fn() }));

vi.mock("@/lib/auth-server", () => ({
    requireApiSession: vi.fn().mockResolvedValue({ user: { id: "user-1" } }),
}));

vi.mock("@/lib/encryption", () => ({
    decrypt: vi.fn().mockReturnValue("fake-api-key"),
    encrypt: vi.fn(),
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

vi.mock("@/lib/ai/set-default-transcription", () => ({
    setDefaultTranscriptionProvider: vi.fn(),
}));

import { PUT } from "@/app/api/settings/ai/providers/[id]/route";
import { db } from "@/db";
import { listUserProviders } from "@/lib/ai/list-providers";
import {
    getTranscriptionStyle,
    PROVIDER_PRESETS,
    withActualService,
} from "@/lib/ai/provider-presets";
import { generateSummaryForRecording } from "@/lib/summary/generate-summary";

const GROQ_URL = "https://api.groq.com/openai/v1";
const ELEVENLABS_URL = "https://api.elevenlabs.io/v1";

function row(overrides: Record<string, unknown>) {
    return {
        id: "cred-1",
        userId: "user-1",
        provider: "OpenAI",
        apiKey: "enc",
        baseUrl: null as string | null,
        defaultModel: "whisper-1",
        isDefaultTranscription: false,
        isDefaultEnhancement: false,
        createdAt: new Date("2026-01-01"),
        ...overrides,
    };
}

function selectReturning(
    terminal: "limit" | "orderBy" | null,
    rows: unknown[],
) {
    (db.select as Mock).mockReturnValueOnce({
        from: () => ({
            where: () =>
                Object.assign(Promise.resolve(rows), {
                    ...(terminal && { [terminal]: async () => rows }),
                }),
        }),
    });
}

function service(provider: string, baseUrl: string | null) {
    return withActualService({ provider, baseUrl }).provider;
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe("withActualService", () => {
    it.each(
        PROVIDER_PRESETS.filter((p) => p.baseUrl !== ""),
    )("names an OpenAI row with $name's address $name", ({ name, baseUrl }) => {
        expect(service("OpenAI", baseUrl)).toBe(name);
        expect(service("OpenAI", `${baseUrl}/`)).toBe(name);
    });

    it("knows Together's other address", () => {
        expect(service("OpenAI", "https://api.together.ai/v1/")).toBe(
            "Together AI",
        );
    });

    it("follows the service's transcription style", () => {
        expect(
            getTranscriptionStyle(
                service("OpenAI", "https://openrouter.ai/api/v1"),
            ),
        ).toBe("chat");
        expect(getTranscriptionStyle(service("ElevenLabs", GROQ_URL))).toBe(
            "whisper",
        );
    });

    it.each([
        ["OpenAI", null],
        ["OpenAI", ""],
        ["OpenAI", "https://api.openai.com/v1"],
        ["OpenAI", "https://litellm.example.com/v1"],
        ["OpenAI", "https://api.groq.com.example.com/openai/v1"],
        ["OpenAI", "https://gateway.example.com/api.groq.com/openai/v1"],
        ["OpenAI", "http://api.groq.com/openai/v1"],
        ["OpenAI", "https://api.groq.com/openai/v1?team=a"],
        ["OpenAI", "not a url"],
        ["ElevenLabs", "https://api.eu.elevenlabs.io/v1"],
        ["Google Gemini", null],
        ["Custom", GROQ_URL],
        ["Custom", "https://openrouter.ai/api/v1"],
        ["My proxy", GROQ_URL],
    ])("keeps %s at %s", (provider, baseUrl) => {
        expect(service(provider, baseUrl)).toBe(provider);
    });
});

describe("a provider switched to another service in v0.7.1", () => {
    it("is listed under the service it uses", async () => {
        selectReturning("limit", []);
        selectReturning(null, [
            { ...row({ baseUrl: GROQ_URL }), legacyDefault: false },
        ]);

        const [provider] = await listUserProviders("user-1");

        expect(provider.provider).toBe("Groq");
        expect(provider.baseUrl).toBe(GROQ_URL);
    });

    it("is skipped for summaries when the service only transcribes", async () => {
        const fetchMock = vi.fn(async (_input: unknown) =>
            Response.json({
                choices: [
                    { message: { content: JSON.stringify({ summary: "S" }) } },
                ],
            }),
        );
        vi.stubGlobal("fetch", fetchMock);
        selectReturning("limit", [{ id: "rec-1", userId: "user-1" }]);
        selectReturning("limit", [{ text: "transcript" }]);
        selectReturning("limit", []);
        selectReturning("orderBy", [
            row({ baseUrl: ELEVENLABS_URL, isDefaultEnhancement: true }),
            row({ id: "cred-2", baseUrl: GROQ_URL }),
        ]);

        const result = await generateSummaryForRecording("user-1", "rec-1");

        expect(result.provider).toBe("Groq");
        expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
            `${GROQ_URL}/chat/completions`,
        );
    });

    it("can't be made the summaries provider when the service only transcribes", async () => {
        selectReturning("limit", [row({ baseUrl: ELEVENLABS_URL })]);

        const response = await PUT(
            new Request("http://x/api/settings/ai/providers/cred-1", {
                method: "PUT",
                body: JSON.stringify({
                    baseUrl: ELEVENLABS_URL,
                    isDefaultEnhancement: true,
                }),
            }),
            { params: Promise.resolve({ id: "cred-1" }) },
        );

        expect(response.status).toBe(400);
        expect((await response.json()).error).toBe(
            "ElevenLabs does not support AI enhancements (transcription only)",
        );
        expect(db.transaction).not.toHaveBeenCalled();
    });
});
