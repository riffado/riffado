import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { env } from "@/lib/env";
import {
    isPrivateHostname,
    isPrivateIpAddress,
    normalizedHostname,
} from "@/lib/private-host";

export type PublicWebhookAddress = {
    address: string;
    family: 4 | 6;
};

export type PublicWebhookTarget = {
    url: URL;
    addresses: PublicWebhookAddress[] | null;
};

export function webhookTargetsRequirePublic(): boolean {
    return env.WEBHOOKS_REQUIRE_PUBLIC_TARGETS ?? env.IS_HOSTED;
}

function assertHttpOrHttpsWebhookUrl(url: URL): void {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("Webhook URL must use HTTP or HTTPS");
    }
}

function assertHttpsWebhookUrl(url: URL): void {
    if (url.protocol !== "https:") {
        throw new Error("Webhook URL must use HTTPS");
    }
}

export function parseWebhookUrl(value: unknown): string {
    if (typeof value !== "string") throw new Error("URL is required");

    const trimmed = value.trim();
    const url = new URL(trimmed);
    assertHttpOrHttpsWebhookUrl(url);
    if (url.username || url.password) {
        throw new Error("Webhook URL must not include credentials");
    }
    if (webhookTargetsRequirePublic()) {
        assertHttpsWebhookUrl(url);
        assertAllowedWebhookHostname(url.hostname);
    }
    return url.toString();
}

function assertAllowedWebhookHostname(hostname: string): void {
    if (isPrivateHostname(hostname)) {
        throw new Error("Webhook URL must use a public hostname or IP address");
    }
}

export function isWebhookUrlPolicyError(message: string): boolean {
    return (
        message === "URL is required" ||
        message === "Webhook URL must use HTTP or HTTPS" ||
        message === "Webhook URL must use HTTPS" ||
        message === "Webhook URL must not include credentials" ||
        message === "Webhook URL must use a public hostname or IP address" ||
        message === "Webhook URL must resolve to public IP addresses"
    );
}

export async function assertWebhookUrlAllowed(
    urlString: string,
): Promise<void> {
    await resolveWebhookUrl(urlString);
}

export async function resolveWebhookUrl(
    urlString: string,
): Promise<PublicWebhookTarget> {
    const url = new URL(parseWebhookUrl(urlString));
    if (!webhookTargetsRequirePublic()) {
        return {
            url,
            addresses: null,
        };
    }

    assertHttpsWebhookUrl(url);
    assertAllowedWebhookHostname(url.hostname);

    const hostname = normalizedHostname(url.hostname);
    const ipVersion = isIP(hostname);
    if (ipVersion === 4 || ipVersion === 6) {
        return {
            url,
            addresses: [{ address: hostname, family: ipVersion }],
        };
    }

    let addresses: Array<{ address: string; family: number }>;
    try {
        addresses = await lookup(hostname, {
            all: true,
            verbatim: true,
        } as const);
    } catch {
        throw new Error("Webhook URL host could not be resolved");
    }

    if (addresses.length === 0) {
        throw new Error("Webhook URL host could not be resolved");
    }
    if (addresses.some((address) => isPrivateIpAddress(address.address))) {
        throw new Error("Webhook URL must resolve to public IP addresses");
    }

    return {
        url,
        addresses: addresses.map((address) => ({
            address: address.address,
            family: address.family === 6 ? 6 : 4,
        })),
    };
}
