const BIG_ZERO = BigInt(0);
const BIG_ONE = BigInt(1);
const BIG_16 = BigInt(16);
const IPV6_UNIQUE_LOCAL_PREFIX = BigInt(0x7e);
const IPV6_LINK_LOCAL_PREFIX = BigInt(0x3fa);
const IPV6_MULTICAST_PREFIX = BigInt(0xff);
const IPV6_DOCUMENTATION_PREFIX = BigInt(0x20010db8);

/** Lowercase, without a trailing dot or IPv6 brackets. */
export function normalizedHostname(hostname: string): string {
    const lower = hostname.toLowerCase().replace(/\.$/, "");
    if (lower.startsWith("[") && lower.endsWith("]")) {
        return lower.slice(1, -1);
    }
    return lower;
}

function parseIpv4(address: string): [number, number, number, number] | null {
    const parts = address.split(".").map((part) => Number.parseInt(part, 10));
    if (
        parts.length !== 4 ||
        parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    ) {
        return null;
    }
    return [parts[0], parts[1], parts[2], parts[3]];
}

function isPrivateIpv4(address: string): boolean {
    const parts = parseIpv4(address);
    if (!parts) return true;

    const [a, b, c] = parts;
    return (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 192 && b === 0 && (c === 0 || c === 2)) ||
        (a === 198 && (b === 18 || b === 19)) ||
        (a === 198 && b === 51 && c === 100) ||
        (a === 203 && b === 0 && c === 113) ||
        a >= 224
    );
}

function mappedIpv4FromIpv6(address: string): string | null {
    const dottedIpv4 = address.includes(".")
        ? address.slice(address.lastIndexOf(":") + 1)
        : null;
    if (dottedIpv4 && parseIpv4(dottedIpv4)) return dottedIpv4;

    const tail = address.startsWith("::ffff:")
        ? address.slice("::ffff:".length)
        : address.startsWith("0:0:0:0:0:ffff:")
          ? address.slice("0:0:0:0:0:ffff:".length)
          : null;
    if (!tail) return null;

    const parts = tail.split(":");
    if (parts.length !== 2) return null;

    const high = Number.parseInt(parts[0], 16);
    const low = Number.parseInt(parts[1], 16);
    if (
        !Number.isInteger(high) ||
        !Number.isInteger(low) ||
        high < 0 ||
        high > 0xffff ||
        low < 0 ||
        low > 0xffff
    ) {
        return null;
    }

    return [
        (high >> 8) & 0xff,
        high & 0xff,
        (low >> 8) & 0xff,
        low & 0xff,
    ].join(".");
}

function ipv6ToBigInt(address: string): bigint | null {
    if (address.includes(".")) return null;

    const parts = address.split("::");
    if (parts.length > 2) return null;

    const left = parts[0] ? parts[0].split(":") : [];
    const right = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
    const zeroCount = parts.length === 2 ? 8 - left.length - right.length : 0;
    if (zeroCount < 0) return null;

    const hextets =
        parts.length === 2
            ? [...left, ...Array(zeroCount).fill("0"), ...right]
            : left;
    if (hextets.length !== 8) return null;

    let result = BIG_ZERO;
    for (const hextet of hextets) {
        if (!/^[0-9a-f]{1,4}$/i.test(hextet)) return null;
        const value = Number.parseInt(hextet, 16);
        if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
            return null;
        }
        result = (result << BIG_16) + BigInt(value);
    }
    return result;
}

function isPrivateIpv6(address: string): boolean {
    const normalized = address.toLowerCase().split("%", 1)[0];
    const mappedIpv4 = mappedIpv4FromIpv6(normalized);

    if (mappedIpv4) {
        return isPrivateIpv4(mappedIpv4);
    }
    const ip = ipv6ToBigInt(normalized);
    if (ip === null) return true;

    return (
        ip === BIG_ZERO ||
        ip === BIG_ONE ||
        ip >> BigInt(121) === IPV6_UNIQUE_LOCAL_PREFIX ||
        ip >> BigInt(118) === IPV6_LINK_LOCAL_PREFIX ||
        ip >> BigInt(120) === IPV6_MULTICAST_PREFIX ||
        ip >> BigInt(96) === IPV6_DOCUMENTATION_PREFIX
    );
}

/** 4 or 6 for an IP address, 0 for a name. Runs in the browser too. */
function ipVersionOf(hostname: string): 0 | 4 | 6 {
    if (hostname.includes(":")) return 6;
    return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) ? 4 : 0;
}

/** Whether an IP address is loopback, private, link-local or reserved. */
export function isPrivateIpAddress(address: string): boolean {
    const normalized = normalizedHostname(address);
    const ipVersion = ipVersionOf(normalized);
    if (ipVersion === 4) return isPrivateIpv4(normalized);
    if (ipVersion === 6) return isPrivateIpv6(normalized);
    return false;
}

/**
 * Whether a hostname is a private IP address or one of the names used
 * inside a network, judged by the name alone: nothing is looked up.
 */
export function isPrivateHostname(hostname: string): boolean {
    const normalized = normalizedHostname(hostname);
    return (
        normalized === "localhost" ||
        normalized.endsWith(".localhost") ||
        normalized.endsWith(".local") ||
        normalized.endsWith(".internal") ||
        normalized.endsWith(".home.arpa") ||
        normalized.endsWith(".lan") ||
        isPrivateIpAddress(normalized)
    );
}
