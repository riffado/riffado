import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";

/**
 * OpenAI deprecated `max_tokens` for newer model families and replaced it
 * with `max_completion_tokens`. Sending `max_tokens` to one of these models
 * is rejected at the API boundary with HTTP 400:
 *   `Unsupported parameter: 'max_tokens' is not supported with this model.
 *    Use 'max_completion_tokens' instead.`
 *
 * The affected families share a stable prefix in their model names:
 *   - `gpt-5*` (gpt-5, gpt-5-mini, gpt-5-nano, ...)
 *   - `o1*`, `o3*`, `o4*` reasoning models
 *
 * Non-OpenAI providers reached through the OpenAI-compatible chat API
 * (Groq, Together, OpenRouter, ...) keep accepting `max_tokens`, so the
 * switch is opt-in by model name rather than blanket.
 */
const MAX_COMPLETION_TOKENS_PREFIXES = ["gpt-5", "o1", "o3", "o4"] as const;

export function usesMaxCompletionTokens(model: string): boolean {
    const m = model.toLowerCase();
    return MAX_COMPLETION_TOKENS_PREFIXES.some((p) => m.startsWith(p));
}

/**
 * Claude models reached through Anthropic's OpenAI-compatible endpoint
 * reject any `temperature` below 1 with HTTP 400, and think by default,
 * which spends from the same `max_tokens` budget as the answer.
 */
const CLAUDE_MIN_MAX_TOKENS = 16_000;

export function isClaudeModel(model: string): boolean {
    return model.toLowerCase().startsWith("claude-");
}

/**
 * Build the parameter object passed to `openai.chat.completions.create`.
 *
 * Centralised so every call site picks the right token-limit parameter for
 * the configured model without each site re-implementing the detection.
 */
export function buildChatCompletionParams(args: {
    model: string;
    messages: ChatCompletionCreateParamsNonStreaming["messages"];
    temperature: number;
    maxTokens: number;
}): ChatCompletionCreateParamsNonStreaming {
    const { model, messages, temperature, maxTokens } = args;

    if (isClaudeModel(model)) {
        return {
            model,
            messages,
            max_tokens: Math.max(maxTokens, CLAUDE_MIN_MAX_TOKENS),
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
