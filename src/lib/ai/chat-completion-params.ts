import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";

const GPT_6_2_PREFIX = "gpt-6.2-";
const GPT_6_2_REASONING_TOKEN_BUDGET = 1024;
const MAX_COMPLETION_TOKENS_PREFIXES = [
    "gpt-5",
    GPT_6_2_PREFIX,
    "o1",
    "o3",
    "o4",
] as const;

/**
 * Whether the model uses OpenAI's `max_completion_tokens` parameter.
 */
export function usesMaxCompletionTokens(model: string): boolean {
    const m = model.toLowerCase();
    return MAX_COMPLETION_TOKENS_PREFIXES.some((p) => m.startsWith(p));
}

/**
 * Build the parameter object passed to `openai.chat.completions.create`.
 *
 * GPT-6.2 rejects `temperature`. Its completion limit counts reasoning
 * tokens as well as visible output, so leave room for both.
 */
export function buildChatCompletionParams(args: {
    model: string;
    messages: ChatCompletionCreateParamsNonStreaming["messages"];
    temperature: number;
    maxTokens: number;
}): ChatCompletionCreateParamsNonStreaming {
    const { model, messages, temperature, maxTokens } = args;

    if (model.toLowerCase().startsWith(GPT_6_2_PREFIX)) {
        return {
            model,
            messages,
            reasoning_effort: "low",
            max_completion_tokens: maxTokens + GPT_6_2_REASONING_TOKEN_BUDGET,
        };
    }

    const base = {
        model,
        messages,
        temperature,
    };

    if (usesMaxCompletionTokens(model)) {
        return { ...base, max_completion_tokens: maxTokens };
    }
    return { ...base, max_tokens: maxTokens };
}
