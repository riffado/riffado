import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";

/** OpenAI's reasoning families, with or without OpenRouter's `openai/` prefix. */
const REASONING_FAMILY =
    /^(?:openai\/)?(o[134]|gpt-(?:[5-9]|\d{2,})(?:\.\d+)?)(?=$|[-:])/;

/** Families whose default effort is `none`, where `temperature` is accepted. */
const NO_REASONING_BY_DEFAULT: ReadonlySet<string> = new Set([
    "gpt-5.1",
    "gpt-5.2",
    "gpt-5.4",
]);

/** Variants that don't take `reasoning_effort: "low"`. */
const FIXED_EFFORT_VARIANT = /-(?:pro|chat)(?=$|[-:])|^o1-(?:mini|preview)/;

/** ChatGPT snapshots such as `gpt-5.2-chat-latest`. */
const CHAT_VARIANT = /-chat(?=$|[-:])/;

const CHAT_VARIANT_MAX_OUTPUT_TOKENS = 16_384;
const LOW_EFFORT_TOKEN_BUDGET = 4096;
const FIXED_EFFORT_TOKEN_BUDGET = 25_000;

function reasoningFamily(model: string): string | undefined {
    return REASONING_FAMILY.exec(model.toLowerCase())?.[1];
}

/**
 * Whether the model uses OpenAI's `max_completion_tokens` parameter.
 */
export function usesMaxCompletionTokens(model: string): boolean {
    return reasoningFamily(model) !== undefined;
}

/**
 * Build the parameter object passed to `openai.chat.completions.create`.
 *
 * OpenAI's reasoning models reject `max_tokens`, and reject `temperature`
 * while they reason. Their completion limit counts reasoning tokens as well
 * as visible output, so `maxTokens` (the visible part) gets extra room on
 * top. Every other model gets `max_tokens` and `temperature` unchanged,
 * plus the options of a fallback model from `resolveChat`. With
 * `modelDefaults`, only the model and the messages are sent.
 */
export function buildChatCompletionParams(args: {
    model: string;
    messages: ChatCompletionCreateParamsNonStreaming["messages"];
    temperature: number;
    maxTokens: number;
    params?: Readonly<Record<string, unknown>>;
    reasoningTokens?: number;
    modelDefaults?: boolean;
}): ChatCompletionCreateParamsNonStreaming {
    const { model, messages, temperature, maxTokens } = args;
    if (args.modelDefaults) return { model, messages };
    const family = reasoningFamily(model);

    if (family === undefined) {
        return {
            ...args.params,
            model,
            messages,
            temperature,
            max_tokens: maxTokens + (args.reasoningTokens ?? 0),
        };
    }
    if (FIXED_EFFORT_VARIANT.test(model.toLowerCase())) {
        const limit = maxTokens + FIXED_EFFORT_TOKEN_BUDGET;
        return {
            model,
            messages,
            max_completion_tokens: CHAT_VARIANT.test(model.toLowerCase())
                ? Math.min(limit, CHAT_VARIANT_MAX_OUTPUT_TOKENS)
                : limit,
        };
    }
    if (NO_REASONING_BY_DEFAULT.has(family)) {
        return {
            model,
            messages,
            temperature,
            max_completion_tokens: maxTokens,
        };
    }
    return {
        model,
        messages,
        reasoning_effort: "low",
        max_completion_tokens: maxTokens + LOW_EFFORT_TOKEN_BUDGET,
    };
}
