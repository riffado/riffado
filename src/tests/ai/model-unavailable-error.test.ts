/**
 * A model that was retired or mistyped used to surface as "The AI provider
 * rejected the request." The user can only fix it by choosing another
 * model, so the error has to say that, whichever service refused it.
 */

import { APIError } from "openai";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/posthog-server", () => ({
    captureServerException: vi.fn(),
    captureServerEvent: vi.fn(),
}));

import { ErrorCode, mapErrorToAppError } from "@/lib/errors";

function providerError(status: number, error: Record<string, unknown>) {
    return APIError.generate(status, { error }, undefined, new Headers());
}

describe("mapErrorToAppError: model not offered", () => {
    it.each([
        [
            "OpenAI, unknown model",
            404,
            {
                message:
                    "The model `gpt-4o-mini` does not exist or you do not have access to it.",
                type: "invalid_request_error",
                code: "model_not_found",
            },
        ],
        [
            "OpenAI, retired model",
            404,
            {
                message:
                    "The model `gpt-4o-mini` has been deprecated, learn more here: https://platform.openai.com/docs/deprecations",
                type: "invalid_request_error",
                code: null,
            },
        ],
        [
            "OpenAI, project without access",
            403,
            {
                message:
                    "Project `proj_1` does not have access to model `gpt-6-luna`",
                code: "model_not_found",
            },
        ],
        [
            "Groq, decommissioned",
            400,
            {
                message:
                    "The model `llama3-8b-8192` has been decommissioned and is no longer supported.",
                code: "model_decommissioned",
            },
        ],
        [
            "OpenRouter, unknown id",
            400,
            { message: "openai/nope is not a valid model ID", code: 400 },
        ],
        [
            "OpenRouter, nobody serves it",
            404,
            { message: "No endpoints found for openai/old.", code: 404 },
        ],
        [
            "Ollama, not pulled",
            404,
            {
                message: 'model "qwen3:4b" not found, try pulling it first',
                type: "api_error",
            },
        ],
    ])("%s", (_name, status, error) => {
        const app = mapErrorToAppError(providerError(status, error));
        expect(app.code).toBe(ErrorCode.AI_MODEL_UNAVAILABLE);
        expect(app.statusCode).toBe(400);
        expect(app.message).toBe(
            "The AI provider doesn't offer this model. It may have been retired. Choose another model in Settings.",
        );
    });

    it.each([
        [
            "an unsupported parameter",
            400,
            {
                message:
                    "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
                code: "unsupported_parameter",
            },
        ],
        ["a wrong address", 404, { message: "404 page not found" }],
        [
            "a bad key",
            401,
            { message: "Incorrect API key provided", code: "invalid_api_key" },
        ],
    ])("keeps the generic rejection for %s", (_name, status, error) => {
        expect(mapErrorToAppError(providerError(status, error)).code).toBe(
            ErrorCode.AI_PROVIDER_API_ERROR,
        );
    });
});
