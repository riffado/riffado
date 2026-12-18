/**
 * Unit tests for the MiniMax speech-to-text module.
 *
 * MiniMax is not OpenAI-compatible: the endpoint is `/speech_to_text`
 * (OpenAI's `/audio/transcriptions` 404s there), the language goes in a
 * request header, errors can arrive as HTTP 200 with a non-zero
 * `base_resp.status_code`, and each request is capped at 500 seconds of
 * audio. These tests pin the request shape, base URL handling, splitting,
 * speaker formatting and error mapping. ffmpeg is mocked out.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const segments = vi.hoisted(() => ({ count: 1 }));

vi.mock("@/lib/transcription/ffmpeg", () => ({
    transcodeToMp3Segments: async function* () {
        for (let index = 0; index < segments.count; index += 1) {
            yield {
                buffer: Buffer.from([index + 1]),
                index,
                count: segments.count,
            };
        }
    },
}));

import {
    MINIMAX_SEGMENT_SECONDS,
    MiniMaxTranscribeError,
    minimaxSpeechToTextUrl,
    minimaxTranscribe,
} from "@/lib/transcription/minimax-transcribe";

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status });
}

function baseArgs(
    overrides: Partial<Parameters<typeof minimaxTranscribe>[0]> = {},
) {
    return {
        apiKey: "mm_test",
        model: "asr-1.0",
        audioBuffer: Buffer.from([0]),
        filename: "meeting.ogg",
        diarize: false,
        timeoutMs: 5000,
        ...overrides,
    };
}

beforeEach(() => {
    segments.count = 1;
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("minimaxSpeechToTextUrl", () => {
    it("defaults to the global API", () => {
        expect(minimaxSpeechToTextUrl(undefined)).toBe(
            "https://api.minimax.io/v1/speech_to_text",
        );
        expect(minimaxSpeechToTextUrl("  ")).toBe(
            "https://api.minimax.io/v1/speech_to_text",
        );
    });

    it("uses the credential's base URL, e.g. the mainland China API", () => {
        expect(minimaxSpeechToTextUrl("https://api.minimaxi.com/v1/")).toBe(
            "https://api.minimaxi.com/v1/speech_to_text",
        );
    });

    it("rejects non-http URLs and URLs with credentials", () => {
        expect(() => minimaxSpeechToTextUrl("ftp://example.com/v1")).toThrow(
            MiniMaxTranscribeError,
        );
        expect(() =>
            minimaxSpeechToTextUrl("https://user:pass@example.com/v1"),
        ).toThrow(MiniMaxTranscribeError);
        expect(() => minimaxSpeechToTextUrl("not a url")).toThrow(
            MiniMaxTranscribeError,
        );
    });
});

describe("minimaxTranscribe -- request shape", () => {
    it("posts multipart to /speech_to_text with a Bearer key", async () => {
        const fetchSpy = vi
            .fn()
            .mockResolvedValue(jsonResponse({ text: "hello" }));
        vi.stubGlobal("fetch", fetchSpy);

        const result = await minimaxTranscribe(
            baseArgs({ baseUrl: "https://api.minimaxi.com/v1" }),
        );

        expect(result).toEqual({ text: "hello", detectedLanguage: null });
        expect(fetchSpy).toHaveBeenCalledOnce();
        const [url, init] = fetchSpy.mock.calls[0];
        expect(url).toBe("https://api.minimaxi.com/v1/speech_to_text");
        expect(init.method).toBe("POST");
        expect(init.redirect).toBe("error");
        expect(init.headers.Authorization).toBe("Bearer mm_test");
        const form = init.body as FormData;
        expect(form.get("model")).toBe("asr-1.0");
        expect(form.get("response_format")).toBe("json");
        expect((form.get("file") as File).name).toBe("meeting.mp3");
    });

    it("sends a supported language as a header and drops unsupported ones", async () => {
        const fetchSpy = vi
            .fn()
            .mockImplementation(async () => jsonResponse({ text: "ok" }));
        vi.stubGlobal("fetch", fetchSpy);

        await minimaxTranscribe(baseArgs({ language: "zh-CN" }));
        await minimaxTranscribe(baseArgs({ language: "nl" }));

        expect(fetchSpy.mock.calls[0][1].headers.language).toBe("zh");
        expect(fetchSpy.mock.calls[1][1].headers.language).toBeUndefined();
    });

    it("rejects a malformed model name before calling MiniMax", async () => {
        const fetchSpy = vi.fn();
        vi.stubGlobal("fetch", fetchSpy);

        await expect(
            minimaxTranscribe(baseArgs({ model: "asr 1.0/../x" })),
        ).rejects.toThrow("Invalid MiniMax transcription model.");
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});

describe("minimaxTranscribe -- splitting and speakers", () => {
    it("sends each part in order and joins the text", async () => {
        segments.count = 2;
        const fetchSpy = vi
            .fn()
            .mockResolvedValueOnce(jsonResponse({ text: "first" }))
            .mockResolvedValueOnce(jsonResponse({ text: "second" }));
        vi.stubGlobal("fetch", fetchSpy);

        const result = await minimaxTranscribe(baseArgs());

        expect(result.text).toBe("first\n\nsecond");
        const names = fetchSpy.mock.calls.map(
            ([, init]) => ((init.body as FormData).get("file") as File).name,
        );
        expect(names).toEqual(["meeting-part-1.mp3", "meeting-part-2.mp3"]);
    });

    it("formats speaker turns with part-relative offsets when diarizing", async () => {
        segments.count = 2;
        const fetchSpy = vi
            .fn()
            .mockResolvedValueOnce(
                jsonResponse({
                    segments: [
                        { start: 0, speaker: "A", text: "Hi." },
                        { start: 2, speaker: "A", text: "Welcome." },
                        { start: 5, speaker: "B", text: "Thanks." },
                    ],
                }),
            )
            .mockResolvedValueOnce(
                jsonResponse({
                    segments: [{ start: 10, speaker: "B", text: "Bye." }],
                }),
            );
        vi.stubGlobal("fetch", fetchSpy);

        const result = await minimaxTranscribe(baseArgs({ diarize: true }));

        expect(
            (fetchSpy.mock.calls[0][1].body as FormData).get("response_format"),
        ).toBe("verbose_json");
        const secondPartStart = MINIMAX_SEGMENT_SECONDS + 10;
        const mm = String(Math.floor(secondPartStart / 60)).padStart(2, "0");
        const ss = String(secondPartStart % 60).padStart(2, "0");
        expect(result.text).toBe(
            [
                "[00:00] Speaker 1 · Part 1\nHi. Welcome.",
                "[00:05] Speaker 2 · Part 1\nThanks.",
                `[${mm}:${ss}] Speaker 1 · Part 2\nBye.`,
            ].join("\n\n"),
        );
    });

    it("falls back to plain text when segments carry no speaker", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue(
                jsonResponse({
                    text: "plain",
                    segments: [{ start: 0, text: "plain" }],
                }),
            ),
        );

        const result = await minimaxTranscribe(baseArgs({ diarize: true }));
        expect(result.text).toBe("plain");
    });
});

describe("minimaxTranscribe -- errors", () => {
    it("maps 401 to a rejected-key error", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue(jsonResponse({}, 401)),
        );

        const error = await minimaxTranscribe(baseArgs()).catch((e) => e);
        expect(error).toBeInstanceOf(MiniMaxTranscribeError);
        expect(error.status).toBe(401);
        expect(error.message).toBe("MiniMax rejected the API key.");
    });

    it("includes a bounded error message from a 4xx body", async () => {
        vi.stubGlobal(
            "fetch",
            vi
                .fn()
                .mockResolvedValue(
                    jsonResponse({ error: { message: "audio too long" } }, 400),
                ),
        );

        await expect(minimaxTranscribe(baseArgs())).rejects.toThrow(
            "MiniMax returned 400 while transcribing: audio too long",
        );
    });

    it("treats a non-zero base_resp status as a failure even on HTTP 200", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue(
                jsonResponse({
                    base_resp: { status_code: 1004, status_msg: "auth failed" },
                }),
            ),
        );

        await expect(minimaxTranscribe(baseArgs())).rejects.toThrow(
            "MiniMax reported error 1004 while transcribing: auth failed",
        );
    });

    it("fails the whole transcription when one part fails", async () => {
        segments.count = 2;
        vi.stubGlobal(
            "fetch",
            vi
                .fn()
                .mockResolvedValueOnce(jsonResponse({ text: "first" }))
                .mockResolvedValueOnce(jsonResponse({}, 401)),
        );

        await expect(minimaxTranscribe(baseArgs())).rejects.toThrow(
            "MiniMax rejected the API key.",
        );
    });

    it("rejects an empty transcription", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue(jsonResponse({ text: "  " })),
        );

        await expect(minimaxTranscribe(baseArgs())).rejects.toThrow(
            /empty transcription/,
        );
    });

    it("rejects a response that does not match the schema", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue(jsonResponse({ text: 42 })),
        );

        await expect(minimaxTranscribe(baseArgs())).rejects.toThrow(
            "MiniMax returned an invalid transcription response.",
        );
    });
});
