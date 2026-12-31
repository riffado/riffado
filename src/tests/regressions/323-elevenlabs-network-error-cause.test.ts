/**
 * Regression test for issue #323:
 *   "ElevenLabs transcription always fails with 'Failed to reach
 *    ElevenLabs'"
 *
 * The network-failure catch in `postSpeechToText` threw a generic
 * `ElevenLabsTranscribeError(502, "Failed to reach ElevenLabs.")` and
 * dropped the original fetch error, so neither the retry warnings nor the
 * final error said why the request failed (ECONNRESET, UND_ERR_*, ...).
 *
 * These tests pin:
 *   1. The retry warnings and the final log line carry the underlying
 *      error's name, message and code down its `cause` chain.
 *   2. The thrown error's `cause` carries the same description, without
 *      the API key, while the user-facing message stays the same.
 *   3. Nothing logged contains the API key, the `xi-api-key` header or the
 *      uploaded audio.
 *   4. The shared `fetchTranscription` retry warning (OpenAI-compatible,
 *      Gemini, Mynah) also carries the cause chain.
 */

import { inspect } from "node:util";
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    type MockInstance,
    vi,
} from "vitest";
import { describeFetchError } from "@/lib/transcription/describe-error";
import {
    ElevenLabsTranscribeError,
    elevenLabsTranscribe,
} from "@/lib/transcription/elevenlabs-transcribe";
import { fetchTranscription } from "@/lib/transcription/fetch";

const API_KEY = "sk_live_323_secret_key_value";
const AUDIO_MARKER = "AUDIO_BYTES_MARKER_323";

function audioFile(): File {
    return new File([AUDIO_MARKER], "audio.mp3", { type: "audio/mpeg" });
}

function undiciSocketError(): TypeError {
    return new TypeError("fetch failed", {
        cause: Object.assign(new Error("other side closed"), {
            name: "SocketError",
            code: "UND_ERR_SOCKET",
        }),
    });
}

function loggedText(spy: { mock: { calls: unknown[][] } }): string {
    return spy.mock.calls
        .flat()
        .map((arg) => (arg instanceof Error ? describeFetchError(arg) : arg))
        .map(String)
        .join("\n");
}

let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
    vi.useFakeTimers();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function transcribeExpectingFailure(apiKey = API_KEY): Promise<unknown> {
    const pending = elevenLabsTranscribe({
        apiKey,
        model: "scribe_v2",
        file: audioFile(),
        diarize: true,
        timeoutMs: 60_000,
    }).catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    return pending;
}

describe("ElevenLabs network failure keeps the underlying cause (#323)", () => {
    it("logs the cause chain on each retry and on the final failure", async () => {
        const fetchMock = vi.fn().mockImplementation(async () => {
            throw undiciSocketError();
        });
        vi.stubGlobal("fetch", fetchMock);

        await transcribeExpectingFailure();

        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(warn).toHaveBeenCalledTimes(2);
        for (const [line] of warn.mock.calls) {
            expect(line).toContain("failed to reach ElevenLabs");
            expect(line).toContain(
                "TypeError: fetch failed <- SocketError: other side closed (UND_ERR_SOCKET)",
            );
        }
        const finalLines = error.mock.calls.map(([line]) => String(line));
        expect(finalLines).toEqual([
            expect.stringContaining(
                "TypeError: fetch failed <- SocketError: other side closed (UND_ERR_SOCKET)",
            ),
        ]);
    });

    it("describes the original error as cause and keeps the user-facing message", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockImplementation(async () => {
                throw undiciSocketError();
            }),
        );

        const thrown = await transcribeExpectingFailure();

        expect(thrown).toBeInstanceOf(ElevenLabsTranscribeError);
        const err = thrown as ElevenLabsTranscribeError;
        expect(err.status).toBe(502);
        expect(err.message).toBe("Failed to reach ElevenLabs.");
        expect((err.cause as Error).message).toBe(
            "TypeError: fetch failed <- SocketError: other side closed (UND_ERR_SOCKET)",
        );
    });

    it("logs Bun's top-level error code", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockImplementation(async () => {
                throw Object.assign(
                    new Error(
                        "Unable to connect. Is the computer able to access the url?",
                    ),
                    { code: "ConnectionRefused" },
                );
            }),
        );

        await transcribeExpectingFailure();

        expect(String(warn.mock.calls[0][0])).toContain(
            "Error: Unable to connect. Is the computer able to access the url? (ConnectionRefused)",
        );
    });

    it("keeps the cause on the timeout error too", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockImplementation(
                (_url: string, init: { signal: AbortSignal }) =>
                    new Promise<Response>((_resolve, reject) => {
                        init.signal.addEventListener("abort", () => {
                            const abort = new Error(
                                "This operation was aborted",
                            );
                            abort.name = "AbortError";
                            reject(abort);
                        });
                    }),
            ),
        );

        const thrown = await transcribeExpectingFailure();

        expect(thrown).toBeInstanceOf(ElevenLabsTranscribeError);
        const err = thrown as ElevenLabsTranscribeError;
        expect(err.status).toBe(504);
        expect((err.cause as Error).message).toBe(
            "AbortError: This operation was aborted",
        );
        expect(String(warn.mock.calls[0][0])).toContain(
            "timed out, retrying in 1000ms (attempt 1/2): AbortError: This operation was aborted",
        );
    });

    it("never logs the API key, the auth header or the uploaded audio", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockImplementation(async () => {
                throw new TypeError("fetch failed", {
                    cause: new Error(
                        `request with xi-api-key ${API_KEY} reset by peer`,
                    ),
                });
            }),
        );

        const thrown = await transcribeExpectingFailure();

        const logs = `${loggedText(warn)}\n${loggedText(error)}`;
        expect(logs).toContain("reset by peer");
        expect(logs).toContain("[redacted]");
        expect(logs).not.toContain(API_KEY);
        expect(logs).not.toContain(AUDIO_MARKER);
        expect((thrown as Error).message).not.toContain(API_KEY);
        expect(inspect(thrown, { depth: null })).not.toContain(API_KEY);
    });

    it("masks a key that the runtime trimmed before quoting it", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async (_url: string, init: RequestInit) => {
                new Headers(init.headers);
                return new Response();
            }),
        );

        const thrown = await transcribeExpectingFailure("KEY-START\nKEY-END\n");

        const everything = [
            loggedText(warn),
            loggedText(error),
            inspect(thrown, { depth: null }),
        ].join("\n");
        expect(everything).toContain("[redacted]");
        expect(everything).not.toContain("KEY-START");
        expect(everything).not.toContain("KEY-END");
    });
});

describe("fetchTranscription retry warning keeps the underlying cause (#323)", () => {
    it("logs the cause chain, not just the code", async () => {
        const fetchMock = vi
            .fn()
            .mockRejectedValueOnce(
                new TypeError("fetch failed", {
                    cause: Object.assign(new Error("read ECONNRESET"), {
                        code: "ECONNRESET",
                    }),
                }),
            )
            .mockResolvedValueOnce(new Response("{}", { status: 200 }));
        vi.stubGlobal("fetch", fetchMock);

        const pending = fetchTranscription(
            "https://provider.test/v1/audio/transcriptions",
            {
                method: "POST",
                headers: { authorization: `Bearer ${API_KEY}` },
                body: AUDIO_MARKER,
            },
            60_000,
        );
        await vi.runAllTimersAsync();

        expect((await pending).status).toBe(200);
        expect(warn).toHaveBeenCalledOnce();
        const line = String(warn.mock.calls[0][0]);
        expect(line).toContain(
            "TypeError: fetch failed <- Error: read ECONNRESET (ECONNRESET)",
        );
        expect(line).not.toContain(API_KEY);
        expect(line).not.toContain(AUDIO_MARKER);
    });
});

describe("describeFetchError", () => {
    it("stops at a cyclic cause", () => {
        const a = new Error("a");
        const b = new Error("b", { cause: a });
        a.cause = b;
        expect(describeFetchError(a)).toBe("Error: a <- Error: b");
    });

    it("reads only name, message and code from a non-Error cause", () => {
        const err = new Error("outer", {
            cause: {
                code: "UND_ERR_CONNECT_TIMEOUT",
                message: "Connect Timeout Error",
                headers: { "xi-api-key": API_KEY },
            },
        });
        const description = describeFetchError(err);
        expect(description).toBe(
            "Error: outer <- Connect Timeout Error (UND_ERR_CONNECT_TIMEOUT)",
        );
        expect(description).not.toContain(API_KEY);
    });

    it("describes thrown non-objects", () => {
        expect(describeFetchError("socket hang up")).toBe("socket hang up");
    });
});
