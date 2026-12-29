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
    placeholder: string;
    defaultModel: string;
    transcriptionStyle: TranscriptionStyle;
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
     * is saved. `addressHint` also finds it behind a proxy, without the
     * options, which are only known to work on the preset's own address.
     */
    chatFallback?: ChatFallback & { addressHint: string };
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
    {
        name: "OpenAI",
        baseUrl: "",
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
        placeholder: "AIza...",
        defaultModel: "gemini-2.0-flash",
        transcriptionStyle: "gemini",
        knownTranscriptionModels: [
            "gemini-2.0-flash",
            "gemini-2.5-flash",
            "gemini-2.5-pro",
            "gemini-1.5-flash",
            "gemini-1.5-pro",
        ],
    },
    {
        name: "ElevenLabs",
        baseUrl: "https://api.elevenlabs.io/v1",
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
    baseUrl: string | null,
): ProviderPreset | undefined {
    const address = baseUrl ? normalizeAddress(baseUrl) : null;
    if (address === null) return undefined;
    return PROVIDER_PRESETS.find(
        (p) => p.baseUrl !== "" && normalizeAddress(p.baseUrl) === address,
    );
}

/** The fallback chat model for an address, if one of the presets has one. */
export function findChatFallback(
    baseUrl: string | null,
): ChatFallback | undefined {
    if (!baseUrl) return undefined;
    const own = findPresetByAddress(baseUrl)?.chatFallback;
    if (own) return own;
    const hinted = PROVIDER_PRESETS.find(
        ({ chatFallback }) =>
            chatFallback && baseUrl.includes(chatFallback.addressHint),
    )?.chatFallback;
    return hinted && { model: hinted.model };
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
