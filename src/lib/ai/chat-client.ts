import { OpenAI } from "openai";
import { requireBaseURL } from "./openai-address";

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/**
 * Google wraps the errors of its OpenAI-compatible API in a list, which
 * the SDK can't read: it would report them without a code or message.
 */
async function fetchWithPlainErrors(
    input: string | URL | Request,
    init?: RequestInit,
): Promise<Response> {
    const response = await fetch(input, init);
    if (response.ok) return response;
    const text = await response.text();
    const body = parseJson(text);
    return new Response(
        Array.isArray(body) && body.length > 0 ? JSON.stringify(body[0]) : text,
        response,
    );
}

/**
 * Create the client for a provider's summaries and titles. Throws when the
 * provider has no address to send them to.
 */
export function createChatClient(
    credential: { provider: string; baseUrl: string | null },
    apiKey: string,
): OpenAI {
    return new OpenAI({
        apiKey,
        baseURL: requireBaseURL(credential),
        fetch: fetchWithPlainErrors,
    });
}
