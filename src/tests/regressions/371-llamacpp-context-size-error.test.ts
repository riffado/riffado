/**
 * Regression test split from issue #371:
 *   llama.cpp's context-size refusal surfaced as the generic "The AI
 *   provider rejected the request." instead of the "Transcript is too long"
 *   message added for #213 / #216.
 *
 * llama.cpp's server (tools/server) does not use OpenAI's
 * `context_length_exceeded` code or "context length" wording. Payloads
 * below are copied from its source:
 *   - current master: HTTP 400, `type: "exceed_context_size_error"`,
 *     "request (N tokens) exceeds the available context size (M tokens),
 *     try increasing it", or "input (N tokens) is larger than the max
 *     context size (M tokens). skipping"; the body also carries
 *     `n_prompt_tokens` and `n_ctx`.
 *   - older builds (b4000..b6000): the same phrases without token counts,
 *     under `invalid_request_error` (400) or `server_error` (500).
 *   - "Context size has been exceeded." (500) when the KV cache fills
 *     during decoding.
 */

import { APIError } from "openai";
import { describe, expect, it, vi } from "vitest";
import { ErrorCode, mapErrorToAppError } from "@/lib/errors";

vi.mock("@/lib/posthog-server", () => ({
    captureServerException: vi.fn(),
    captureServerEvent: vi.fn(),
}));

const TOO_LONG =
    "Transcript is too long for the selected model's context window. Choose a model with a larger context or a different provider.";

function llamaCppError(
    status: number,
    error: Record<string, unknown>,
): APIError {
    return APIError.generate(
        status,
        { error },
        undefined,
        new Headers({ "content-type": "application/json" }),
    );
}

describe("mapErrorToAppError — llama.cpp context-size refusal (#371)", () => {
    it.each([
        [
            "current exceed_context_size_error (request exceeds available context)",
            400,
            {
                code: 400,
                message:
                    "request (12970 tokens) exceeds the available context size (12288 tokens), try increasing it",
                type: "exceed_context_size_error",
                n_prompt_tokens: 12970,
                n_ctx: 12288,
            },
        ],
        [
            "current exceed_context_size_error (input larger than max context)",
            400,
            {
                code: 400,
                message:
                    "input (12970 tokens) is larger than the max context size (12288 tokens). skipping",
                type: "exceed_context_size_error",
                n_prompt_tokens: 12970,
                n_ctx: 12288,
            },
        ],
        [
            "older invalid_request_error wording",
            400,
            {
                code: 400,
                message:
                    "the request exceeds the available context size. try increasing the context size or enable context shift",
                type: "invalid_request_error",
            },
        ],
        [
            "older server_error wording",
            500,
            {
                code: 500,
                message: "input is larger than the max context size. skipping",
                type: "server_error",
            },
        ],
        [
            "KV cache full during decode",
            500,
            {
                code: 500,
                message: "Context size has been exceeded.",
                type: "server_error",
            },
        ],
    ])("maps %s to AI_CONTEXT_LENGTH_EXCEEDED", (_label, status, error) => {
        const app = mapErrorToAppError(llamaCppError(status, error));
        expect(app.code).toBe(ErrorCode.AI_CONTEXT_LENGTH_EXCEEDED);
        expect(app.statusCode).toBe(400);
        expect(app.message).toBe(TOO_LONG);
    });

    it("matches on the type alone when the message is reworded", () => {
        const app = mapErrorToAppError(
            llamaCppError(400, {
                code: 400,
                message: "prompt does not fit",
                type: "exceed_context_size_error",
            }),
        );
        expect(app.code).toBe(ErrorCode.AI_CONTEXT_LENGTH_EXCEEDED);
    });

    it("keeps other llama.cpp 400s as a generic provider rejection", () => {
        const app = mapErrorToAppError(
            llamaCppError(400, {
                code: 400,
                message: '"messages" must be an array',
                type: "invalid_request_error",
            }),
        );
        expect(app.code).toBe(ErrorCode.AI_PROVIDER_API_ERROR);
        expect(app.message).toBe("The AI provider rejected the request.");
    });

    it("keeps other llama.cpp 500s as an upstream error", () => {
        const app = mapErrorToAppError(
            llamaCppError(500, {
                code: 500,
                message: "Compute error.",
                type: "server_error",
            }),
        );
        expect(app.code).toBe(ErrorCode.UPSTREAM_BAD_RESPONSE);
        expect(app.statusCode).toBe(502);
    });
});
