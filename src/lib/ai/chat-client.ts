import { OpenAI } from "openai";
import { env } from "@/lib/env";
import { fetchTranscription } from "@/lib/transcription/fetch";

interface ChatClientOptions {
    apiKey: string;
    baseURL?: string;
}

/**
 * Create an OpenAI-compatible client for summary and title chat
 * completions. Each request is bounded by `LLM_REQUEST_TIMEOUT_MS`,
 * including the response body, and is not resent by the SDK after a
 * timeout or error.
 */
export function createChatClient({
    apiKey,
    baseURL,
}: ChatClientOptions): OpenAI {
    const timeoutMs = env.LLM_REQUEST_TIMEOUT_MS;
    return new OpenAI({
        apiKey,
        baseURL,
        timeout: timeoutMs,
        maxRetries: 0,
        fetch: (input, init) =>
            fetchTranscription(input, init ?? {}, timeoutMs),
    });
}
