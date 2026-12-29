import { APIError } from "openai";

const MODEL_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
    "model_not_found",
    "model_not_available",
    "model_decommissioned",
    "model_deprecated",
]);

const MODEL_UNAVAILABLE_MESSAGE =
    /\bmodel\b[\s\S]{0,200}?(?:does not exist|not found|(?:is|has been) (?:deprecated|decommissioned|retired|shut down)|no longer (?:available|supported))|invalid model name passed in|is not a valid model id|no endpoints found for /i;

/** What the user is told when {@link isModelUnavailableError} is true. */
export const MODEL_UNAVAILABLE_TEXT =
    "The AI provider doesn't offer this model. It may have been retired. Choose another model in Settings.";

/** Google's `status` for a 404, where a chat request only names the model. */
function isGoogleNotFound(error: APIError): boolean {
    const body = error.error as { status?: unknown } | undefined;
    return error.status === 404 && body?.status === "NOT_FOUND";
}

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
    if (isGoogleNotFound(error)) return true;
    return (
        (error.status === 400 || error.status === 404) &&
        MODEL_UNAVAILABLE_MESSAGE.test(error.message ?? "")
    );
}

const CODE = /^(?:[a-z][a-z0-9_]{0,63}|[A-Z][A-Za-z]{0,63}|\d{1,6})$/;
const PARAM = /^[a-z][a-z0-9_.[\]]{0,99}$/;
const REQUEST_ID = /^[\w-]{1,100}$/;
const NETWORK_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function identifier(
    name: string,
    value: unknown,
    pattern: RegExp,
): string | null {
    if (value === undefined || value === null || value === "") return null;
    const text = String(value);
    return `${name}=${pattern.test(text) ? text : "(omitted)"}`;
}

function networkCode(error: APIError): unknown {
    const cause = error.cause as
        | { code?: unknown; cause?: { code?: unknown } }
        | undefined;
    return cause?.code ?? cause?.cause?.code;
}

/**
 * The fields of a provider error that identify the failure. Never the
 * message, body or headers: a provider can quote the prompt or part of the
 * key in them. Values that don't look like identifiers are left out.
 */
function describeProviderError(error: APIError): string {
    return [
        error.status === undefined ? "no response" : `status=${error.status}`,
        identifier("type", error.type, CODE),
        identifier("code", error.code, CODE),
        identifier("param", error.param, PARAM),
        identifier("request_id", error.requestID, REQUEST_ID),
        identifier("cause", networkCode(error), NETWORK_CODE),
    ]
        .filter((part) => part !== null)
        .join(" ");
}

/** Log a failed summary or title request, if `error` came from the provider. */
export function logProviderError(
    call: { request: "summary" | "title"; provider: string; model: string },
    error: unknown,
): void {
    if (!(error instanceof APIError)) return;
    const provider = JSON.stringify(call.provider.slice(0, 60));
    const model = JSON.stringify(call.model.slice(0, 100));
    console.error(
        `[ai] ${call.request} request failed: ${describeProviderError(error)} provider=${provider} model=${model}`,
    );
}

/**
 * What to log or report for `error`. A provider error is replaced by one
 * without its message, body and headers; anything else is returned as is.
 */
export function toLoggableError(error: unknown): unknown {
    return error instanceof APIError
        ? new Error(`AI provider error: ${describeProviderError(error)}`)
        : error;
}
