/**
 * Unit tests for the MiniMax speech-to-text module.
 *
 * MiniMax is not OpenAI-compatible: the endpoint is `/speech_to_text`, the
 * language hint travels as an HTTP header, and audio longer than 500
 * seconds is rejected. These tests pin the request shape, the splitting
 * into parts, the joining of plain and speaker-labelled results, and the
 * error mapping.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { transcodeToMp3Segments } = vi.hoisted(() => ({
    transcodeToMp3Segments: vi.fn(),
}));

vi.mock("@/lib/transcription/ffmpeg", () => ({
    transcodeToMp3Segments,
}));

import {
    MINIMAX_BASE_URL_MESSAGE,
    MINIMAX_HOSTED_BASE_URL_MESSAGE,
    MINIMAX_SEGMENT_SECONDS,
    MiniMaxTranscribeError,
    minimaxTranscribe,
    resolveMiniMaxBaseUrl,
    validateMiniMaxBaseUrl,
} from "@/lib/transcription/minimax-transcribe";

const audioBuffer = Buffer.from("plaud-ogg-opus");

function mockParts(count: number) {
    transcodeToMp3Segments.mockReturnValue(
        (async function* () {
            for (let index = 0; index < count; index += 1) {
                yield { buffer: Buffer.from(`part-${index}`), index, count };
            }
        })(),
    );
}

function stubFetch(
    ...responses: Array<{ status?: number; body: unknown } | Error>
) {
    const fetchSpy = vi.fn();
    for (const response of responses) {
        if (response instanceof Error) {
            fetchSpy.mockRejectedValueOnce(response);
        } else {
            fetchSpy.mockResolvedValueOnce(
                new Response(
                    typeof response.body === "string"
                        ? response.body
                        : JSON.stringify(response.body),
                    { status: response.status ?? 200 },
                ),
            );
        }
    }
    vi.stubGlobal("fetch", fetchSpy);
    return fetchSpy;
}

function baseArgs() {
    return {
        apiKey: "mm-key",
        model: "asr-1.0",
        audioBuffer,
        filename: "meeting.ogg",
        diarize: false,
        timeoutMs: 5000,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    mockParts(1);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("minimaxTranscribe -- request shape", () => {
    it("posts each part to /speech_to_text with a bearer key", async () => {
        const fetchSpy = stubFetch({ body: { text: "hello" } });

        const result = await minimaxTranscribe(baseArgs());

        expect(transcodeToMp3Segments).toHaveBeenCalledWith(audioBuffer, 480);
        expect(fetchSpy).toHaveBeenCalledOnce();
        const [url, init] = fetchSpy.mock.calls[0];
        expect(url).toBe("https://api.minimax.io/v1/speech_to_text");
        expect(init.method).toBe("POST");
        expect(init.headers.Authorization).toBe("Bearer mm-key");
        expect(init.headers.language).toBeUndefined();
        expect(init.redirect).toBe("error");
        const form = init.body as FormData;
        expect(form.get("model")).toBe("asr-1.0");
        expect(form.get("response_format")).toBe("json");
        const file = form.get("file") as File;
        expect(file.name).toBe("meeting.mp3");
        expect(file.type).toBe("audio/mpeg");
        expect(result).toEqual({ text: "hello", detectedLanguage: null });
    });

    it("splits at 480 seconds, under MiniMax's 500 second limit", () => {
        expect(MINIMAX_SEGMENT_SECONDS).toBe(480);
    });

    it("uses the credential's base URL, without a trailing slash", async () => {
        const fetchSpy = stubFetch({ body: { text: "你好" } });

        await minimaxTranscribe({
            ...baseArgs(),
            baseUrl: "https://api.minimaxi.com/v1/",
        });

        expect(fetchSpy.mock.calls[0][0]).toBe(
            "https://api.minimaxi.com/v1/speech_to_text",
        );
    });

    it("rejects a base URL that is not plain http(s)", async () => {
        const fetchSpy = stubFetch();

        for (const baseUrl of [
            "ftp://api.minimax.io/v1",
            "https://user:pass@api.minimax.io/v1",
            "not a url",
        ]) {
            await expect(
                minimaxTranscribe({ ...baseArgs(), baseUrl }),
            ).rejects.toMatchObject({
                name: "MiniMaxTranscribeError",
                status: 400,
            });
        }
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("refuses a proxy base URL on hosted before any request", async () => {
        const fetchSpy = stubFetch();

        await expect(
            minimaxTranscribe({
                ...baseArgs(),
                baseUrl: "https://proxy.example.com/v1",
                isHosted: true,
            }),
        ).rejects.toMatchObject({
            status: 400,
            message: MINIMAX_HOSTED_BASE_URL_MESSAGE,
        });
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("rejects a malformed model id before any request", async () => {
        const fetchSpy = stubFetch();

        await expect(
            minimaxTranscribe({ ...baseArgs(), model: "asr 1.0\n" }),
        ).rejects.toMatchObject({ status: 400 });
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("sends a supported language as a header, by primary subtag", async () => {
        const fetchSpy = stubFetch(
            { body: { text: "a" } },
            { body: { text: "b" } },
        );

        await minimaxTranscribe({ ...baseArgs(), language: "zh" });
        mockParts(1);
        await minimaxTranscribe({ ...baseArgs(), language: "ZH-CN" });

        expect(fetchSpy.mock.calls[0][1].headers.language).toBe("zh");
        expect(fetchSpy.mock.calls[1][1].headers.language).toBe("zh");
    });

    it("omits a language MiniMax does not support", async () => {
        const fetchSpy = stubFetch({ body: { text: "hallo" } });

        await minimaxTranscribe({ ...baseArgs(), language: "nl" });

        expect(fetchSpy.mock.calls[0][1].headers.language).toBeUndefined();
    });
});

describe("resolveMiniMaxBaseUrl", () => {
    it("defaults to the global API when the credential has no base URL", () => {
        for (const input of [null, undefined, "", "  "]) {
            for (const isHosted of [false, true]) {
                expect(resolveMiniMaxBaseUrl(input, { isHosted })).toEqual({
                    ok: true,
                    baseUrl: "https://api.minimax.io/v1",
                });
            }
        }
    });

    it("accepts both official origins on hosted", () => {
        expect(
            resolveMiniMaxBaseUrl("https://api.minimax.io/v1/", {
                isHosted: true,
            }),
        ).toEqual({ ok: true, baseUrl: "https://api.minimax.io/v1" });
        expect(
            resolveMiniMaxBaseUrl("https://api.minimaxi.com/v1", {
                isHosted: true,
            }),
        ).toEqual({ ok: true, baseUrl: "https://api.minimaxi.com/v1" });
    });

    it("rejects anything but the official API on hosted", () => {
        for (const input of [
            "https://proxy.example.com/v1",
            "http://api.minimax.io/v1",
            "https://api.minimax.io/v2",
            "https://api.minimax.io/v1?x=1",
            "https://api.minimax.io.example.com/v1",
            "http://169.254.169.254/v1",
            "not a url",
            42,
        ]) {
            expect(validateMiniMaxBaseUrl(input, { isHosted: true })).toEqual({
                ok: false,
                message: MINIMAX_HOSTED_BASE_URL_MESSAGE,
            });
        }
    });

    it("accepts an http(s) proxy on self-host", () => {
        expect(
            resolveMiniMaxBaseUrl("http://10.0.0.5:8080/minimax/v1/", {
                isHosted: false,
            }),
        ).toEqual({ ok: true, baseUrl: "http://10.0.0.5:8080/minimax/v1" });
    });

    it("rejects credentials and other schemes on self-host", () => {
        for (const input of [
            "ftp://api.minimax.io/v1",
            "https://user:pass@api.minimax.io/v1",
            "not a url",
        ]) {
            expect(validateMiniMaxBaseUrl(input, { isHosted: false })).toEqual({
                ok: false,
                message: MINIMAX_BASE_URL_MESSAGE,
            });
        }
    });
});

describe("minimaxTranscribe -- joining parts", () => {
    it("transcribes parts in order and joins their text", async () => {
        mockParts(3);
        const fetchSpy = stubFetch(
            { body: { text: " first " } },
            { body: { text: "" } },
            { body: { text: "third" } },
        );

        const result = await minimaxTranscribe(baseArgs());

        expect(fetchSpy).toHaveBeenCalledTimes(3);
        const names = fetchSpy.mock.calls.map(
            (call) => ((call[1].body as FormData).get("file") as File).name,
        );
        expect(names).toEqual([
            "meeting-part-1.mp3",
            "meeting-part-2.mp3",
            "meeting-part-3.mp3",
        ]);
        expect(result.text).toBe("first\n\nthird");
    });

    it("requests verbose_json and formats speaker turns when diarizing", async () => {
        const fetchSpy = stubFetch({
            body: {
                text: "Hello everyone. Let me check.",
                n_speakers: 2,
                segments: [
                    { id: 0, start: 0.1, end: 1.6, speaker: "S1", text: "Hi" },
                    { id: 1, start: 1.7, end: 2, speaker: "S1", text: "all" },
                    { id: 2, start: 62, end: 66, speaker: "S2", text: "Yes" },
                ],
            },
        });

        const result = await minimaxTranscribe({
            ...baseArgs(),
            diarize: true,
        });

        const form = fetchSpy.mock.calls[0][1].body as FormData;
        expect(form.get("response_format")).toBe("verbose_json");
        expect(result.text).toBe(
            "[00:00] Speaker 1\nHi all\n\n[01:02] Speaker 2\nYes",
        );
    });

    it("offsets timestamps by part and labels the part", async () => {
        mockParts(2);
        stubFetch(
            {
                body: {
                    segments: [{ start: 3, speaker: "S1", text: "First" }],
                },
            },
            {
                body: {
                    segments: [{ start: 5, speaker: "S1", text: "Second" }],
                },
            },
        );

        const result = await minimaxTranscribe({
            ...baseArgs(),
            diarize: true,
        });

        expect(result.text).toBe(
            "[00:03] Speaker 1 · Part 1\nFirst\n\n[08:05] Speaker 1 · Part 2\nSecond",
        );
    });

    it("falls back to plain text when segments carry no speaker", async () => {
        stubFetch({
            body: {
                text: "plain text",
                segments: [{ start: 0, text: "plain text" }],
            },
        });

        const result = await minimaxTranscribe({
            ...baseArgs(),
            diarize: true,
        });

        expect(result.text).toBe("plain text");
    });

    it("drops speaker segments with no text", async () => {
        stubFetch({
            body: {
                text: "Hi there",
                segments: [
                    { start: 0, speaker: "S1", text: "Hi" },
                    { start: 1, speaker: "S2", text: "   " },
                    { start: 2, speaker: "S1", text: "there" },
                ],
            },
        });

        const result = await minimaxTranscribe({
            ...baseArgs(),
            diarize: true,
        });

        expect(result.text).toBe("[00:00] Speaker 1\nHi there");
    });

    it("joins segment text when a response has no top-level text", async () => {
        stubFetch({
            body: {
                segments: [
                    { start: 0, text: " one " },
                    { start: 1, text: "" },
                    { start: 2, text: "two" },
                ],
            },
        });

        const result = await minimaxTranscribe(baseArgs());

        expect(result.text).toBe("one two");
    });

    it("fails instead of skipping a part whose response has no transcript", async () => {
        mockParts(2);
        const fetchSpy = stubFetch({ body: { text: "first" } }, { body: {} });

        await expect(minimaxTranscribe(baseArgs())).rejects.toMatchObject({
            name: "MiniMaxTranscribeError",
            status: 502,
            message: "MiniMax returned an invalid transcription response.",
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("throws when every part comes back empty", async () => {
        mockParts(2);
        stubFetch({ body: { text: "" } }, { body: { text: "  " } });

        await expect(minimaxTranscribe(baseArgs())).rejects.toThrow(
            /empty transcription/,
        );
    });
});

describe("minimaxTranscribe -- errors", () => {
    it("reports a rejected API key without the provider's detail", async () => {
        stubFetch({
            status: 401,
            body: { type: "error", error: { message: "login fail (1004)" } },
        });

        await expect(minimaxTranscribe(baseArgs())).rejects.toMatchObject({
            name: "MiniMaxTranscribeError",
            status: 401,
            message: "MiniMax rejected the API key.",
        });
    });

    it("surfaces the provider's message and stops at the failing part", async () => {
        mockParts(3);
        const fetchSpy = stubFetch(
            { body: { text: "first" } },
            {
                status: 400,
                body: {
                    type: "error",
                    error: {
                        type: "bad_request_error",
                        message: "audio duration exceeds limit (2013)",
                    },
                },
            },
        );

        const error = await minimaxTranscribe(baseArgs()).catch((e) => e);

        expect(error).toBeInstanceOf(MiniMaxTranscribeError);
        expect(error.status).toBe(400);
        expect(error.message).toBe(
            "MiniMax returned 400 while transcribing: audio duration exceeds limit (2013)",
        );
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("treats a non-zero base_resp in a 200 response as a failure", async () => {
        stubFetch({
            body: {
                base_resp: { status_code: 1008, status_msg: "no balance" },
            },
        });

        await expect(minimaxTranscribe(baseArgs())).rejects.toMatchObject({
            status: 502,
            message:
                "MiniMax reported error 1008 while transcribing: no balance",
        });
    });

    it("reports an API key rejected inside a 200 response as a 401", async () => {
        for (const statusCode of [1004, 2049]) {
            stubFetch({
                body: {
                    base_resp: {
                        status_code: statusCode,
                        status_msg: "auth failed",
                    },
                },
            });
            mockParts(1);

            await expect(minimaxTranscribe(baseArgs())).rejects.toMatchObject({
                name: "MiniMaxTranscribeError",
                status: 401,
                message: "MiniMax rejected the API key.",
            });
        }
    });

    it("rejects a response that is not the expected JSON", async () => {
        stubFetch({ body: "<html>gateway</html>" });

        await expect(minimaxTranscribe(baseArgs())).rejects.toMatchObject({
            status: 502,
            message: "MiniMax returned an invalid transcription response.",
        });
    });

    it("maps a timeout to a 504", async () => {
        stubFetch(new DOMException("timed out", "TimeoutError"));

        const error = await minimaxTranscribe(baseArgs()).catch((e) => e);

        expect(error).toBeInstanceOf(MiniMaxTranscribeError);
        expect(error.status).toBe(504);
        expect(error.message).toBe(
            "Timed out waiting for MiniMax to transcribe the audio.",
        );
    });

    it("maps a network failure to a 502", async () => {
        stubFetch(new TypeError("fetch failed"));

        const error = await minimaxTranscribe(baseArgs()).catch((e) => e);

        expect(error).toBeInstanceOf(MiniMaxTranscribeError);
        expect(error.status).toBe(502);
        expect(error.message).toBe("Failed to reach MiniMax.");
    });
});
