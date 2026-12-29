import {
    type ChatFallback,
    chatUsesModelDefaults,
    effectiveBaseURL,
    findChatFallback,
    isPrivateServer,
} from "./provider-presets";

/** Chat model used when no usable one is saved and the endpoint has no fallback of its own. */
export const DEFAULT_CHAT_MODEL = "gpt-6-luna";

/**
 * What a private server gets when no usable chat model is saved. It stays on
 * gpt-4o-mini on purpose, although OpenAI retires that on 14 January 2027:
 * we can't know what the server does with the name, and this keeps the
 * request exactly as it was up to v0.7.1, with `max_tokens` and
 * `temperature`. A newer OpenAI model would switch it to parameters that
 * local servers may not know.
 */
const PRIVATE_SERVER_CHAT_MODEL = "gpt-4o-mini";

/** Models that only transcribe, such as `gpt-4o-transcribe`. */
const TRANSCRIPTION_ONLY = /whisper|transcribe|parakeet|(?:^|\/)scribe_/i;

/** A chat model and what its requests need, for `buildChatCompletionParams`. */
export interface ResolvedChat extends ChatFallback {
    /** Send only the model and the messages. */
    modelDefaults?: boolean;
}

/**
 * Pick the chat-completions model for an enhancement call (summaries,
 * titles) from an AI credential, with the request options it needs.
 *
 * A credential's `defaultModel` is often a transcription model because the
 * same credential is used for transcription. Those cannot serve
 * `chat.completions`, so they, and a missing model, are swapped for a
 * lightweight chat model the credential's endpoint serves,
 * {@link PRIVATE_SERVER_CHAT_MODEL} or {@link DEFAULT_CHAT_MODEL}. Any
 * other model is returned unchanged, with only what its address needs.
 */
export function resolveChat(credential: {
    provider: string;
    defaultModel: string | null;
    baseUrl: string | null;
}): ResolvedChat {
    const baseURL = effectiveBaseURL(credential.provider, credential.baseUrl);
    const saved = credential.defaultModel;
    const chat =
        saved && !TRANSCRIPTION_ONLY.test(saved)
            ? { model: saved }
            : (findChatFallback(baseURL) ?? {
                  model: isPrivateServer(credential.provider, baseURL)
                      ? PRIVATE_SERVER_CHAT_MODEL
                      : DEFAULT_CHAT_MODEL,
              });
    return chatUsesModelDefaults(baseURL)
        ? { ...chat, modelDefaults: true }
        : chat;
}

/** The model {@link resolveChat} picks. */
export function resolveChatModel(
    credential: Parameters<typeof resolveChat>[0],
): string {
    return resolveChat(credential).model;
}
