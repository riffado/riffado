import type { APIError } from "openai";

const MODEL_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
    "model_not_found",
    "model_not_available",
    "model_decommissioned",
    "model_deprecated",
]);

const MODEL_UNAVAILABLE_MESSAGE =
    /\bmodel\b[\s\S]{0,200}?(?:does not exist|not found|(?:is|has been) (?:deprecated|decommissioned|retired|shut down)|no longer (?:available|supported))|is not a valid model id|no endpoints found for /i;

/**
 * Whether a provider refused the request because it doesn't offer the
 * model: mistyped, retired, or not open to this key. OpenAI-compatible
 * services disagree on the code, so 400 and 404 messages are matched too.
 * For classification only; the message is never shown or logged.
 */
export function isModelUnavailableError(error: APIError): boolean {
    if (
        typeof error.code === "string" &&
        MODEL_UNAVAILABLE_CODES.has(error.code.toLowerCase())
    ) {
        return true;
    }
    return (
        (error.status === 400 || error.status === 404) &&
        MODEL_UNAVAILABLE_MESSAGE.test(error.message ?? "")
    );
}
