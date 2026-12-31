import { isPrivateHostname, normalizedHostname } from "@/lib/private-host";

export type TranscriptionStyle = "whisper" | "chat" | "gemini" | "elevenlabs";

export interface ChatFallback {
    model: string;
    /** Extra request fields the model needs. */
    params?: Readonly<Record<string, unknown>>;
    /** Room for reasoning on top of the visible answer. */
    reasoningTokens?: number;
}

export interface ProviderPreset {
    name: string;
    baseUrl: string;
    /** Other addresses the same service documents. */
    otherBaseUrls?: readonly string[];
    placeholder: string;
    defaultModel: string;
    transcriptionStyle: TranscriptionStyle;
    /**
     * Where requests go when no address is saved; `undefined` leaves it to
     * the OpenAI SDK, which means OpenAI. A provider without this needs a
     * saved address.
     */
    whenBlank?: { baseURL: string | undefined };
    fetchAudioModels?: boolean;
    knownTranscriptionModels?: readonly string[];
    /**
     * Whether this provider can be used for AI enhancements (summaries,
     * titles) via `chat.completions`. Defaults to `true` when omitted --
     * only transcription-only providers (e.g. ElevenLabs Scribe) set this
     * to `false`.
     */
    supportsEnhancement?: boolean;
    /**
     * Chat model for summaries and titles when only a transcription model
     * is saved. `addressHint` also finds it behind a proxy, without
     * `params`, which are only known to work on the preset's own address.
     */
    chatFallback?: ChatFallback & { addressHint?: string };
    /**
     * Chat requests to this preset's address carry only the model and the
     * messages, because the service doesn't document `max_tokens` there
     * and asks for `temperature` to be left out.
     */
    chatUsesModelDefaults?: boolean;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
    {
        name: "OpenAI",
        baseUrl: "",
        whenBlank: { baseURL: undefined },
        placeholder: "sk-...",
        defaultModel: "whisper-1",
        transcriptionStyle: "whisper",
        knownTranscriptionModels: [
            "whisper-1",
            "gpt-4o-transcribe",
            "gpt-4o-mini-transcribe",
            "gpt-4o-transcribe-diarize",
        ],
    },
    {
        name: "Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        placeholder: "gsk_...",
        defaultModel: "whisper-large-v3-turbo",
        transcriptionStyle: "whisper",
        knownTranscriptionModels: [
            "whisper-large-v3-turbo",
            "whisper-large-v3",
        ],
        chatFallback: {
            addressHint: "groq",
            model: "openai/gpt-oss-20b",
            params: { reasoning_effort: "low" },
            reasoningTokens: 4096,
        },
    },
    {
        name: "Together AI",
        baseUrl: "https://api.together.xyz/v1",
        otherBaseUrls: ["https://api.together.ai/v1"],
        placeholder: "...",
        defaultModel: "openai/whisper-large-v3",
        transcriptionStyle: "whisper",
        knownTranscriptionModels: [
            "openai/whisper-large-v3",
            "nvidia/parakeet-tdt-0.6b-v3",
        ],
        chatFallback: {
            addressHint: "together",
            model: "Qwen/Qwen3.5-9B",
            params: { reasoning: { enabled: false } },
        },
    },
    {
        name: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        placeholder: "sk-or-...",
        defaultModel: "google/gemini-2.5-flash-lite",
        transcriptionStyle: "chat",
        fetchAudioModels: true,
        chatFallback: {
            addressHint: "openrouter",
            model: "openai/gpt-6-luna",
        },
    },
    {
        name: "LM Studio",
        baseUrl: "http://localhost:1234/v1",
        placeholder: "lm-studio",
        defaultModel: "",
        transcriptionStyle: "whisper",
    },
    {
        name: "Ollama",
        baseUrl: "http://localhost:11434/v1",
        placeholder: "ollama",
        defaultModel: "",
        transcriptionStyle: "whisper",
    },
    {
        name: "Google Gemini",
        baseUrl: "",
        whenBlank: {
            baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
        },
        placeholder: "AIza...",
        defaultModel: "gemini-3.5-flash-lite",
        transcriptionStyle: "gemini",
        knownTranscriptionModels: [
            "gemini-3.5-flash-lite",
            "gemini-3.8-flash",
            "gemini-helium",
        ],
        chatFallback: { model: "gemini-3.5-flash-lite" },
        chatUsesModelDefaults: true,
    },
    {
        name: "ElevenLabs",
        baseUrl: "https://api.elevenlabs.io/v1",
        whenBlank: { baseURL: "https://api.elevenlabs.io/v1" },
        placeholder: "sk_...",
        defaultModel: "scribe_v2",
        transcriptionStyle: "elevenlabs",
        knownTranscriptionModels: ["scribe_v2", "scribe_v1"],
        supportsEnhancement: false,
    },
    {
        name: "Custom",
        baseUrl: "",
        placeholder: "Your API key",
        defaultModel: "",
        transcriptionStyle: "whisper",
    },
] as const;

export const LOCAL_PRESET_NAMES: ReadonlySet<string> = new Set([
    "LM Studio",
    "Ollama",
]);

export function getVisiblePresets({
    isHosted,
}: {
    isHosted: boolean;
}): readonly ProviderPreset[] {
    if (!isHosted) return PROVIDER_PRESETS;
    return PROVIDER_PRESETS.filter((p) => !LOCAL_PRESET_NAMES.has(p.name));
}

export function findPreset(name: string): ProviderPreset | undefined {
    return PROVIDER_PRESETS.find((p) => p.name === name);
}

function normalizeAddress(baseUrl: string): string | null {
    try {
        const { origin, pathname, search } = new URL(baseUrl.trim());
        return `${origin}${pathname.replace(/\/+$/, "")}${search}`;
    } catch {
        return null;
    }
}

function findPresetByAddress(
    baseUrl: string | null | undefined,
): ProviderPreset | undefined {
    const address = baseUrl ? normalizeAddress(baseUrl) : null;
    if (address === null) return undefined;
    return PROVIDER_PRESETS.find((p) =>
        [p.baseUrl || p.whenBlank?.baseURL, ...(p.otherBaseUrls ?? [])].some(
            (own) => own !== undefined && normalizeAddress(own) === address,
        ),
    );
}

/** Ignores case: rows added through the API can say `openai`. */
function whenBlank(provider: string): ProviderPreset["whenBlank"] {
    const name = provider.toLowerCase();
    return PROVIDER_PRESETS.find((p) => p.name.toLowerCase() === name)
        ?.whenBlank;
}

/** Whether requests to a provider with this address have somewhere to go. */
export function hasAddress(
    provider: string,
    baseUrl: string | null | undefined,
): boolean {
    return Boolean(baseUrl?.trim()) || whenBlank(provider) !== undefined;
}

/**
 * Where a provider's OpenAI-compatible requests go: its saved address, or
 * what its preset says about a blank one. `undefined` leaves it to the
 * OpenAI SDK. Check {@link hasAddress} first, because `undefined` is only
 * right for OpenAI.
 */
export function effectiveBaseURL(
    provider: string,
    baseUrl: string | null | undefined,
): string | undefined {
    return baseUrl?.trim() || whenBlank(provider)?.baseURL;
}

/** Whether chat requests to this address carry only model and messages. */
export function chatUsesModelDefaults(baseUrl: string | undefined): boolean {
    return findPresetByAddress(baseUrl)?.chatUsesModelDefaults ?? false;
}

/**
 * Room to reason for a fallback model behind a proxy. More than on the
 * service's own address, because the effort can't be lowered there.
 */
const HINTED_REASONING_TOKENS = 16_384;

/** The fallback chat model for an address, if one of the presets has one. */
export function findChatFallback(
    baseUrl: string | undefined,
): ChatFallback | undefined {
    if (!baseUrl) return undefined;
    const own = findPresetByAddress(baseUrl)?.chatFallback;
    if (own) return own;
    const hinted = PROVIDER_PRESETS.find(
        ({ chatFallback }) =>
            chatFallback?.addressHint !== undefined &&
            baseUrl.includes(chatFallback.addressHint),
    )?.chatFallback;
    return (
        hinted && {
            model: hinted.model,
            reasoningTokens: HINTED_REASONING_TOKENS,
        }
    );
}

/**
 * A saved provider under the name of the service it really uses. Up to
 * v0.7.1, picking another service while editing saved its address but kept
 * the old name, so an "OpenAI" row can hold Groq's address. When the
 * address is exactly another preset's, that preset's name wins. Custom
 * providers, other names and any other address are returned unchanged.
 */
export function withActualService<
    T extends { provider: string; baseUrl: string | null },
>(row: T): T {
    if (row.provider === "Custom" || !findPreset(row.provider)) return row;
    const preset = findPresetByAddress(row.baseUrl);
    return preset ? { ...row, provider: preset.name } : row;
}

/**
 * Whether a provider looks like a model server on the user's own network:
 * LM Studio, Ollama, or an address with a private IP, a one-word host or a
 * local name. A private proxy to OpenAI looks the same, so use this only
 * when nothing better, such as a saved model, says what is there.
 */
export function isPrivateServer(
    provider: string,
    baseURL: string | undefined,
): boolean {
    if (isLocalPreset(provider)) return true;
    if (!baseURL || !URL.canParse(baseURL)) return false;
    const host = normalizedHostname(new URL(baseURL).hostname);
    const oneWord = host !== "" && !/[.:]/.test(host);
    return oneWord || isPrivateHostname(host);
}

export function isLocalPreset(name: string): boolean {
    return LOCAL_PRESET_NAMES.has(name);
}

export function getTranscriptionStyle(
    providerName: string,
): TranscriptionStyle {
    return findPreset(providerName)?.transcriptionStyle ?? "whisper";
}

/**
 * Whether a provider can run AI enhancements (summaries, titles) via
 * `chat.completions`. Unknown/custom provider names default to `true`.
 */
export function supportsEnhancement(providerName: string): boolean {
    return findPreset(providerName)?.supportsEnhancement ?? true;
}
