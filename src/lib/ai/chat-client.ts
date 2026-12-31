import { OpenAI } from "openai";
import { env } from "@/lib/env";
import { fetchTranscription } from "@/lib/transcription/fetch";
import { requireBaseURL } from "./openai-address";

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function unwrapErrorList(text: string): string {
    const body = parseJson(text);
    return Array.isArray(body) && body.length > 0
        ? JSON.stringify(body[0])
        : text;
}

/**
 * Fetch a chat response including its body: the SDK only reports a timeout
 * or a dropped connection as a provider error when `fetch` itself fails.
 * Google wraps the errors of its OpenAI-compatible API in a list, which
 * the SDK can't read: it would report them without a code or message.
 */
async function fetchChatResponse(
    input: string | URL | Request,
    init: RequestInit | undefined,
    timeoutMs: number,
): Promise<Response> {
    const response = await fetchTranscription(input, init ?? {}, timeoutMs);
    const text = await response.text();
    return new Response(
        (response.ok ? text : unwrapErrorList(text)) || null,
        response,
    );
}

/**
 * Create the client for a provider's summaries and titles. Throws when the
 * provider has no address to send them to. Each request is bounded by
 * `LLM_REQUEST_TIMEOUT_MS`, including the response body, and is not resent
 * by the SDK after a timeout or error.
 */
export function createChatClient(
    credential: { provider: string; baseUrl: string | null },
    apiKey: string,
): OpenAI {
    const timeoutMs = env.LLM_REQUEST_TIMEOUT_MS;
    return new OpenAI({
        apiKey,
        baseURL: requireBaseURL(credential),
        timeout: timeoutMs,
        maxRetries: 0,
        fetch: (input, init) => fetchChatResponse(input, init, timeoutMs),
    });
}
