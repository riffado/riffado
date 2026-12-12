import { describe, expect, it } from "vitest";
import {
    buildChatCompletionParams,
    isClaudeModel,
} from "@/lib/ai/chat-completion-params";

const messages = [{ role: "user" as const, content: "hi" }];

describe("buildChatCompletionParams for Claude models", () => {
    it("detects claude- model ids", () => {
        expect(isClaudeModel("claude-haiku-5-5")).toBe(true);
        expect(isClaudeModel("Claude-Opus-5-5")).toBe(true);
        expect(isClaudeModel("gpt-4o-mini")).toBe(false);
        expect(isClaudeModel("anthropic/claude-sonnet-5-5")).toBe(false);
    });

    it("omits temperature and raises max_tokens to leave room for thinking", () => {
        const params = buildChatCompletionParams({
            model: "claude-haiku-5-5",
            messages,
            temperature: 0.7,
            maxTokens: 50,
        });
        expect(params).not.toHaveProperty("temperature");
        expect(params).not.toHaveProperty("max_completion_tokens");
        expect(params.max_tokens).toBe(16_000);
    });

    it("keeps temperature for other models", () => {
        const params = buildChatCompletionParams({
            model: "gpt-4o-mini",
            messages,
            temperature: 0.5,
            maxTokens: 2000,
        });
        expect(params.temperature).toBe(0.5);
        expect(params.max_tokens).toBe(2000);
    });
});
