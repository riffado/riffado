import { z } from "zod";
import {
    type DiarizedSegment,
    formatDiarizedTurns,
} from "@/lib/transcription/diarized-turns";
import { fetchTranscription } from "@/lib/transcription/fetch";
import { transcodeToMp3Segments } from "@/lib/transcription/ffmpeg";

const DEFAULT_BASE_URL = "https://api.minimax.io/v1";
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_TRANSCRIPT_CHARS = 1_000_000;
const MAX_SEGMENTS = 50_000;
const MAX_ERROR_DETAIL_CHARS = 300;

/**
 * Length of each MP3 part sent to MiniMax. The API rejects audio longer
 * than 500 seconds; 480 leaves room for container rounding.
 */
export const MINIMAX_SEGMENT_SECONDS = 480;

const SUPPORTED_LANGUAGES: ReadonlySet<string> = new Set([
    "zh",
    "yue",
    "en",
    "ja",
    "ko",
    "th",
    "vi",
    "id",
    "ms",
    "fil",
    "ar",
    "tr",
    "fr",
    "de",
    "es",
    "it",
    "pt",
    "pl",
    "ru",
    "uk",
]);

export const MINIMAX_BASE_URL_MESSAGE =
    "MiniMax base URL must be an http(s) URL without credentials.";

export class MiniMaxTranscribeError extends Error {
    constructor(
        public status: number,
        message: string,
        options?: ErrorOptions,
    ) {
        super(message, options);
        this.name = "MiniMaxTranscribeError";
    }
}

const segmentSchema = z.object({
    start: z.number(),
    speaker: z.string().max(128).nullish(),
    text: z.string().max(MAX_TRANSCRIPT_CHARS),
});

const responseSchema = z.object({
    text: z.string().max(MAX_TRANSCRIPT_CHARS).nullish(),
    segments: z.array(segmentSchema).max(MAX_SEGMENTS).nullish(),
    base_resp: z
        .object({
            status_code: z.number(),
            status_msg: z.string().nullish(),
        })
        .nullish(),
});

const errorSchema = z.object({
    error: z.object({ message: z.string() }),
});

type MiniMaxResponse = z.infer<typeof responseSchema>;

export interface MiniMaxTranscribeArgs {
    apiKey: string;
    model: string;
    audioBuffer: Buffer;
    filename: string;
    /** Base URL from the stored credential; falls back to the global API. */
    baseUrl?: string | null;
    /** ISO language code. Sent only when MiniMax supports it; otherwise auto-detect. */
    language?: string;
    /** Request speaker-labelled segments instead of plain text. */
    diarize: boolean;
    /** Deadline for each part's request, retries included. */
    timeoutMs: number;
}

export interface MiniMaxTranscribeResult {
    text: string;
    detectedLanguage: null;
}

/**
 * Resolve the `speech_to_text` endpoint under a credential's base URL.
 * Mainland China accounts use `https://api.minimaxi.com/v1`.
 */
export function minimaxSpeechToTextUrl(baseUrl?: string | null): string {
    const trimmed = baseUrl?.trim();
    if (!trimmed) return `${DEFAULT_BASE_URL}/speech_to_text`;

    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        throw new MiniMaxTranscribeError(400, MINIMAX_BASE_URL_MESSAGE);
    }
    if (
        (url.protocol !== "https:" && url.protocol !== "http:") ||
        url.username !== "" ||
        url.password !== ""
    ) {
        throw new MiniMaxTranscribeError(400, MINIMAX_BASE_URL_MESSAGE);
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}/speech_to_text`;
}

function supportedLanguage(language: string | undefined): string | undefined {
    const primary = language?.trim().toLowerCase().split("-")[0];
    return primary && SUPPORTED_LANGUAGES.has(primary) ? primary : undefined;
}

function isTimeout(error: unknown): boolean {
    return (
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError")
    );
}

async function readBoundedText(response: Response): Promise<string | null> {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) {
            await reader.cancel().catch(() => undefined);
            return null;
        }
        chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, totalBytes).toString("utf8");
}

function errorDetail(body: string | null): string {
    if (!body) return "";
    let json: unknown;
    try {
        json = JSON.parse(body);
    } catch {
        return "";
    }
    const parsed = errorSchema.safeParse(json);
    if (!parsed.success) return "";
    return parsed.data.error.message.trim().slice(0, MAX_ERROR_DETAIL_CHARS);
}

function buildMp3Part(
    buffer: Buffer,
    filename: string,
    index: number,
    count: number,
): File {
    const stem = filename.replace(/\.[^.]+$/, "");
    const suffix = count > 1 ? `-part-${index + 1}` : "";
    const view = new Uint8Array(
        buffer.buffer as ArrayBuffer,
        buffer.byteOffset,
        buffer.byteLength,
    );
    return new File([view], `${stem}${suffix}.mp3`, { type: "audio/mpeg" });
}

async function postSpeechToText(args: {
    url: string;
    apiKey: string;
    model: string;
    file: File;
    language: string | undefined;
    diarize: boolean;
    timeoutMs: number;
}): Promise<MiniMaxResponse> {
    const { url, apiKey, model, file, language, diarize, timeoutMs } = args;

    const form = new FormData();
    form.append("model", model);
    form.append("file", file);
    form.append("response_format", diarize ? "verbose_json" : "json");

    const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
    };
    if (language) headers.language = language;

    let response: Response;
    let body: string | null;
    try {
        response = await fetchTranscription(
            url,
            { method: "POST", headers, body: form, redirect: "error" },
            timeoutMs,
        );
        body = await readBoundedText(response);
    } catch (error) {
        if (isTimeout(error)) {
            throw new MiniMaxTranscribeError(
                504,
                "Timed out waiting for MiniMax to transcribe the audio.",
                { cause: error },
            );
        }
        throw new MiniMaxTranscribeError(502, "Failed to reach MiniMax.", {
            cause: error,
        });
    }

    if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
            throw new MiniMaxTranscribeError(
                response.status,
                "MiniMax rejected the API key.",
            );
        }
        const detail = errorDetail(body);
        throw new MiniMaxTranscribeError(
            response.status,
            `MiniMax returned ${response.status} while transcribing${detail ? `: ${detail}` : "."}`,
        );
    }

    let json: unknown;
    try {
        json = JSON.parse(body ?? "");
    } catch {
        throw new MiniMaxTranscribeError(
            502,
            "MiniMax returned an invalid transcription response.",
        );
    }
    const parsed = responseSchema.safeParse(json);
    if (!parsed.success) {
        throw new MiniMaxTranscribeError(
            502,
            "MiniMax returned an invalid transcription response.",
        );
    }

    const baseResp = parsed.data.base_resp;
    if (baseResp && baseResp.status_code !== 0) {
        const detail = (baseResp.status_msg ?? "")
            .trim()
            .slice(0, MAX_ERROR_DETAIL_CHARS);
        throw new MiniMaxTranscribeError(
            502,
            `MiniMax reported error ${baseResp.status_code} while transcribing${detail ? `: ${detail}` : "."}`,
        );
    }
    return parsed.data;
}

function speakerSegments(response: MiniMaxResponse): DiarizedSegment[] | null {
    const segments = response.segments ?? [];
    if (segments.length === 0) return null;
    const labelled: DiarizedSegment[] = [];
    for (const segment of segments) {
        if (!segment.speaker) return null;
        labelled.push({
            speaker: segment.speaker,
            start: segment.start,
            text: segment.text,
        });
    }
    return labelled;
}

/**
 * Transcribe a recording with MiniMax `speech_to_text`.
 *
 * The audio is re-encoded to mono MP3 and split into parts of
 * {@link MINIMAX_SEGMENT_SECONDS}, sent one at a time and joined in order.
 * A part that fails fails the whole transcription; nothing partial is
 * returned. With `diarize`, speaker numbers are assigned per part.
 */
export async function minimaxTranscribe(
    args: MiniMaxTranscribeArgs,
): Promise<MiniMaxTranscribeResult> {
    const { apiKey, model, audioBuffer, filename, diarize, timeoutMs } = args;

    if (typeof model !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(model)) {
        throw new MiniMaxTranscribeError(
            400,
            "Invalid MiniMax transcription model.",
        );
    }
    const url = minimaxSpeechToTextUrl(args.baseUrl);
    const language = supportedLanguage(args.language);

    const parts: string[] = [];
    for await (const segment of transcodeToMp3Segments(
        audioBuffer,
        MINIMAX_SEGMENT_SECONDS,
    )) {
        const response = await postSpeechToText({
            url,
            apiKey,
            model,
            file: buildMp3Part(
                segment.buffer,
                filename,
                segment.index,
                segment.count,
            ),
            language,
            diarize,
            timeoutMs,
        });

        const labelled = diarize ? speakerSegments(response) : null;
        if (labelled) {
            parts.push(
                ...formatDiarizedTurns(
                    labelled,
                    segment.index,
                    segment.count,
                    segment.index * MINIMAX_SEGMENT_SECONDS,
                ),
            );
            continue;
        }
        const text = (response.text ?? "").trim();
        if (text) parts.push(text);
    }

    const text = parts.join("\n\n");
    if (!text) {
        throw new Error(
            "MiniMax returned an empty transcription. The audio may be silent or the model may not have recognised the content.",
        );
    }
    return { text, detectedLanguage: null };
}
