const MAX_CAUSE_DEPTH = 4;
const MAX_DESCRIPTION_CHARS = 1000;

function stringField(value: object, key: string): string | undefined {
    const field = (value as Record<string, unknown>)[key];
    return typeof field === "string" ? field : undefined;
}

function describeOne(value: unknown): string {
    if (typeof value !== "object" || value === null) {
        return String(value);
    }
    const name =
        value instanceof Error ? value.name : stringField(value, "name");
    const message =
        value instanceof Error ? value.message : stringField(value, "message");
    const rawCode = (value as { code?: unknown }).code;
    const code =
        typeof rawCode === "string" || typeof rawCode === "number"
            ? String(rawCode)
            : undefined;
    const head = [name, message].filter(Boolean).join(": ") || "Error";
    return code ? `${head} (${code})` : head;
}

/**
 * One-line summary of a failed provider request for server logs: the name,
 * message and `code` of the error and of each `cause` beneath it, e.g.
 * `TypeError: fetch failed <- SocketError: other side closed (UND_ERR_SOCKET)`.
 * Only those three fields are read, never request headers or bodies, and
 * every non-empty `redact` value (such as the caller's API key) is masked in
 * case a message echoes it, also without its outer whitespace, which fetch
 * strips from header values.
 */
export function describeFetchError(
    error: unknown,
    redact: readonly (string | null | undefined)[] = [],
): string {
    const parts: string[] = [];
    const seen = new Set<unknown>();
    let current: unknown = error;
    while (
        parts.length < MAX_CAUSE_DEPTH &&
        current !== undefined &&
        current !== null &&
        !seen.has(current)
    ) {
        seen.add(current);
        parts.push(describeOne(current));
        current =
            typeof current === "object"
                ? (current as { cause?: unknown }).cause
                : undefined;
    }

    let description = parts.join(" <- ");
    for (const secret of redact.flatMap((value) => [value, value?.trim()])) {
        if (secret) {
            description = description.replaceAll(secret, "[redacted]");
        }
    }
    return description.length > MAX_DESCRIPTION_CHARS
        ? `${description.slice(0, MAX_DESCRIPTION_CHARS)}...`
        : description;
}
