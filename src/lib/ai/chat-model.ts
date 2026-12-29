/** Chat model used when a credential has no model configured, or on OpenAI-compatible endpoints we don't special-case. */
export const DEFAULT_CHAT_MODEL = "gpt-6-luna";

/**
 * Pick the chat-completions model for an enhancement call (summaries,
 * titles) from an AI credential.
 *
 * A credential's `defaultModel` is often a Whisper id because the same
 * credential is used for transcription. Whisper ids cannot serve
 * `chat.completions`, so they are swapped for a lightweight chat model the
 * credential's endpoint actually serves (matched on `baseUrl`). Any other
 * model is returned unchanged; a missing model falls back to
 * {@link DEFAULT_CHAT_MODEL}.
 */
export function resolveChatModel(credential: {
    defaultModel: string | null;
    baseUrl: string | null;
}): string {
    const model = credential.defaultModel || DEFAULT_CHAT_MODEL;
    if (!model.includes("whisper")) {
        return model;
    }

    const baseUrl = credential.baseUrl || "";
    if (baseUrl.includes("groq")) {
        return "llama-3.1-8b-instant";
    }
    if (baseUrl.includes("together")) {
        return "meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo";
    }
    if (baseUrl.includes("openrouter")) {
        return `openai/${DEFAULT_CHAT_MODEL}`;
    }
    return DEFAULT_CHAT_MODEL;
}
