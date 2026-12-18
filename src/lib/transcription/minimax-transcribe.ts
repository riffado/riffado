import { z } from "zod";
import {
    type DiarizedSegment,
    formatDiarizedTurns,
} from "@/lib/transcription/diarized-turns";
import { fetchTranscription } from "@/lib/transcription/fetch";
import { transcodeToMp3Segments } from "@/lib/transcription/ffmpeg";

const DEFAULT_BASE_URL = "https://api.minimax.io/v1";
const OFFICIAL_MINIMAX_ORIGINS = [
    "https://api.minimax.io",
    "https://api.minimaxi.com",
] as const;
/** `base_resp.status_code` values MiniMax documents for a rejected API key. */
const AUTH_STATUS_CODES: ReadonlySet<number> = new Set([1004, 2049]);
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

export const MINIMAX_HOSTED_BASE_URL_MESSAGE =
    "Hosted MiniMax transcription only supports MiniMax's official API (https://api.minimax.io/v1 or https://api.minimaxi.com/v1). Self-host Riffado to use a custom proxy.";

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
    /** Hosted deployments only call MiniMax's official API. */
    isHosted?: boolean;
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
 * Resolve a credential's base URL. Empty input means the global API;
 * mainland China accounts use `https://api.minimaxi.com/v1`. Self-host
 * accepts any http(s) URL without credentials, so a proxy works. Hosted
 * accepts only MiniMax's official origins.
 */
export function resolveMiniMaxBaseUrl(
    input: unknown,
    { isHosted }: { isHosted: boolean },
): { ok: true; baseUrl: string } | { ok: false; message: string } {
    const invalid = {
        ok: false as const,
        message: isHosted
            ? MINIMAX_HOSTED_BASE_URL_MESSAGE
            : MINIMAX_BASE_URL_MESSAGE,
    };
    if (input == null) return { ok: true, baseUrl: DEFAULT_BASE_URL };
    if (typeof input !== "string") return invalid;
    const trimmed = input.trim();
    if (!trimmed) return { ok: true, baseUrl: DEFAULT_BASE_URL };

    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        return invalid;
    }
    if (
        (url.protocol !== "https:" && url.protocol !== "http:") ||
        url.username !== "" ||
        url.password !== ""
    ) {
        return invalid;
    }
    const pathname = url.pathname.replace(/\/+$/, "");
    if (
        isHosted &&
        !(
            (OFFICIAL_MINIMAX_ORIGINS as readonly string[]).includes(
                url.origin,
            ) &&
            pathname === "/v1" &&
            url.search === "" &&
            url.hash === ""
        )
    ) {
        return invalid;
    }
    return { ok: true, baseUrl: `${url.origin}${pathname}` };
}

/** Check a MiniMax credential's base URL before it is stored. */
export function validateMiniMaxBaseUrl(
    input: unknown,
    { isHosted }: { isHosted: boolean },
): { ok: true } | { ok: false; message: string } {
    const resolved = resolveMiniMaxBaseUrl(input, { isHosted });
    return resolved.ok ? { ok: true } : resolved;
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
        if (AUTH_STATUS_CODES.has(baseResp.status_code)) {
            throw new MiniMaxTranscribeError(
                401,
                "MiniMax rejected the API key.",
            );
        }
        const detail = (baseResp.status_msg ?? "")
            .trim()
            .slice(0, MAX_ERROR_DETAIL_CHARS);
        throw new MiniMaxTranscribeError(
            502,
            `MiniMax reported error ${baseResp.status_code} while transcribing${detail ? `: ${detail}` : "."}`,
        );
    }
    if (parsed.data.text == null && parsed.data.segments == null) {
        throw new MiniMaxTranscribeError(
            502,
            "MiniMax returned an invalid transcription response.",
        );
    }
    return parsed.data;
}

function plainText(response: MiniMaxResponse): string {
    if (response.text != null) return response.text.trim();
    return (response.segments ?? [])
        .map((segment) => segment.text.trim())
        .filter(Boolean)
        .join(" ");
}

function speakerSegments(response: MiniMaxResponse): DiarizedSegment[] | null {
    const segments = response.segments ?? [];
    if (segments.length === 0) return null;
    const labelled: DiarizedSegment[] = [];
    for (const segment of segments) {
        if (!segment.speaker) return null;
        if (!segment.text.trim()) continue;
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
    const resolved = resolveMiniMaxBaseUrl(args.baseUrl, {
        isHosted: args.isHosted ?? false,
    });
    if (!resolved.ok) {
        throw new MiniMaxTranscribeError(400, resolved.message);
    }
    const url = `${resolved.baseUrl}/speech_to_text`;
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
        const text = plainText(response);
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
