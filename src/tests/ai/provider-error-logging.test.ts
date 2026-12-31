/**
 * Provider rejections were logged either not at all (manual summaries map
 * to a 400, and only 500s were logged) or as the raw error object (titles,
 * automatic summaries, provider 5xx), which carries the provider's message
 * and response headers. A provider's message can quote the prompt or part
 * of the key, so logs carry only the fields that identify the failure.
 */

import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    type Mock,
    vi,
} from "vitest";

vi.mock("@/db", () => ({ db: { select: vi.fn() } }));

vi.mock("@/lib/env", () => ({
    env: { LLM_REQUEST_TIMEOUT_MS: 10 * 60 * 1000 },
}));

vi.mock("@/lib/encryption", () => ({
    decrypt: vi.fn().mockReturnValue("sk-test-KEY-MARKER"),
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

import { APIConnectionError } from "openai";
import { db } from "@/db";
import { generateTitleFromTranscription } from "@/lib/ai/generate-title";
import { toLoggableError } from "@/lib/ai/provider-error";
import { apiHandler } from "@/lib/errors";
import { captureServerException } from "@/lib/posthog-server";
import { generateSummaryForRecording } from "@/lib/summary/generate-summary";

const TRANSCRIPT = "TRANSCRIPT-MARKER the merger closes on Friday";
const LEAKS = [
    "MESSAGE-MARKER",
    "TRANSCRIPT-MARKER",
    "KEY-MARKER",
    "COOKIE-MARKER",
];

const credential = {
    id: "creds-1",
    provider: "OpenAI",
    apiKey: "enc",
    baseUrl: null,
    defaultModel: "gpt-6-luna",
    isDefaultEnhancement: true,
    createdAt: new Date("2026-01-01"),
};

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

function mockSummaryLookups() {
    selectReturning("limit", [{ id: "rec-1", userId: "user-1" }]);
    selectReturning("limit", [{ text: TRANSCRIPT }]);
    selectReturning("limit", []);
    selectReturning("orderBy", [credential]);
}

function providerResponds(status: number, error: Record<string, unknown>) {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            Response.json(
                { error },
                {
                    status,
                    headers: {
                        "x-request-id": "req_123",
                        "set-cookie": "session=COOKIE-MARKER",
                        "x-should-retry": "false",
                    },
                },
            ),
        ),
    );
}

function flatten(value: unknown): string {
    if (value instanceof Error) {
        return [
            value.name,
            value.message,
            value.stack,
            ...Object.values(value).map((v) => flatten(v)),
            flatten(value.cause),
        ].join(" ");
    }
    if (value instanceof Headers) return JSON.stringify([...value]);
    return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

let error: ReturnType<typeof vi.spyOn>;
const logged = () => (error.mock.calls as unknown[][]).flat().map(flatten);

beforeEach(() => {
    vi.clearAllMocks();
    error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    error.mockRestore();
    vi.unstubAllGlobals();
});

const rejection = {
    message: `MESSAGE-MARKER bad request near "${TRANSCRIPT}" for sk-test-KEY-MARKER`,
    type: "invalid_request_error",
    code: "unsupported_parameter",
    param: "temperature",
};

const EXPECTED =
    'status=400 type=invalid_request_error code=unsupported_parameter param=temperature request_id=req_123 provider="OpenAI" model="gpt-6-luna"';

describe("provider rejections in the logs", () => {
    it("logs a manual summary's rejection once, without the message", async () => {
        providerResponds(400, rejection);
        mockSummaryLookups();
        const handler = apiHandler(async () =>
            Response.json(await generateSummaryForRecording("user-1", "rec-1")),
        );

        const response = await handler(
            new Request("http://x/api/recordings/rec-1/summary"),
        );

        expect(response.status).toBe(400);
        expect(logged()).toEqual([`[ai] summary request failed: ${EXPECTED}`]);
    });

    it("logs a title's rejection once, without the message", async () => {
        providerResponds(400, rejection);
        selectReturning("limit", []);
        selectReturning("orderBy", [credential]);

        await expect(
            generateTitleFromTranscription("user-1", TRANSCRIPT),
        ).resolves.toBeNull();

        expect(logged()).toEqual([`[ai] title request failed: ${EXPECTED}`]);
    });

    it("keeps the message and headers out of the 5xx log and error report", async () => {
        providerResponds(503, { ...rejection, code: "server_error" });
        mockSummaryLookups();
        const handler = apiHandler(async () =>
            Response.json(await generateSummaryForRecording("user-1", "rec-1")),
        );

        const response = await handler(
            new Request("http://x/api/recordings/rec-1/summary"),
        );

        expect(response.status).toBe(502);
        const reported = (captureServerException as Mock).mock.calls.map(
            ([e]) => flatten(e),
        );
        const everything = [...logged(), ...reported].join("\n");
        expect(everything).toContain("status=503");
        expect(reported).toHaveLength(1);
        for (const leak of LEAKS) expect(everything).not.toContain(leak);
    });

    it("leaves out fields that don't look like identifiers", async () => {
        providerResponds(400, {
            message: "MESSAGE-MARKER",
            type: "TRANSCRIPT-MARKER the merger",
            code: "sk-test-KEY-MARKER",
            param: "line\nbreak",
        });
        mockSummaryLookups();
        await expect(
            generateSummaryForRecording("user-1", "rec-1"),
        ).rejects.toThrow();

        expect(logged()).toEqual([
            '[ai] summary request failed: status=400 type=(omitted) code=(omitted) param=(omitted) request_id=req_123 provider="OpenAI" model="gpt-6-luna"',
        ]);
    });
});

describe("toLoggableError", () => {
    it("names the network failure behind a connection error", () => {
        const cause = new TypeError("fetch failed", {
            cause: Object.assign(new Error("connect 10.0.0.5"), {
                code: "ECONNREFUSED",
            }),
        });
        const loggable = toLoggableError(new APIConnectionError({ cause }));
        expect((loggable as Error).message).toBe(
            "AI provider error: no response cause=ECONNREFUSED",
        );
        expect((loggable as Error).cause).toBeUndefined();
    });

    it("returns every other error as it is", () => {
        const original = new Error("database is down");
        expect(toLoggableError(original)).toBe(original);
    });
});
