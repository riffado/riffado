import { AppError, ErrorCode } from "@/lib/errors";
import { effectiveBaseURL, hasAddress } from "./provider-presets";

/**
 * The `baseURL` for an OpenAI SDK client. The SDK sends a client without
 * one to OpenAI, so this throws `AI_PROVIDER_ADDRESS_MISSING` instead when
 * another provider has no address, before its key or any content is sent.
 */
export function requireBaseURL({
    provider,
    baseUrl,
}: {
    provider: string;
    baseUrl: string | null;
}): string | undefined {
    if (!hasAddress(provider, baseUrl)) {
        throw new AppError(
            ErrorCode.AI_PROVIDER_ADDRESS_MISSING,
            `${provider} has no address saved. Add its address in Settings. If its key is from OpenAI, use https://api.openai.com/v1.`,
            400,
        );
    }
    return effectiveBaseURL(provider, baseUrl);
}
