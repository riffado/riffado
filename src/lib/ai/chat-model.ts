import { type ChatFallback, findChatFallback } from "./provider-presets";

/** Chat model used when no usable one is saved and the endpoint has no fallback of its own. */
export const DEFAULT_CHAT_MODEL = "gpt-6-luna";

/**
 * Pick the chat-completions model for an enhancement call (summaries,
 * titles) from an AI credential, with the request options it needs.
 *
 * A credential's `defaultModel` is often a Whisper id because the same
 * credential is used for transcription. Whisper ids cannot serve
 * `chat.completions`, so they, and a missing model, are swapped for a
 * lightweight chat model the credential's endpoint serves, or
 * {@link DEFAULT_CHAT_MODEL}. Any other model is returned unchanged and
 * without options.
 */
export function resolveChat(credential: {
    defaultModel: string | null;
    baseUrl: string | null;
}): ChatFallback {
    const model = credential.defaultModel;
    if (model && !model.includes("whisper")) return { model };
    return (
        findChatFallback(credential.baseUrl) ?? { model: DEFAULT_CHAT_MODEL }
    );
}

/** The model {@link resolveChat} picks. */
export function resolveChatModel(
    credential: Parameters<typeof resolveChat>[0],
): string {
    return resolveChat(credential).model;
}
