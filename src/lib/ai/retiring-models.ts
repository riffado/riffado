import { resolveChat } from "./chat-model";

export interface ModelRetirement {
    model: string;
    /** Shutdown day, `YYYY-MM-DD`. */
    shutdown: string;
    /** The model OpenAI recommends instead. */
    replacement: string;
}

/**
 * Chat models OpenAI has given a shutdown date, copied from
 * https://developers.openai.com/api/docs/deprecations. Only dates from that
 * page belong here.
 */
const OPENAI_RETIREMENTS: readonly {
    shutdown: string;
    replacement: string;
    models: readonly string[];
}[] = [
    {
        shutdown: "2027-04-01",
        replacement: "gpt-6-luna",
        models: ["gpt-5.4-nano", "gpt-5.4-nano-2026-03-17"],
    },
    {
        shutdown: "2027-04-01",
        replacement: "gpt-6.2-sol",
        models: ["gpt-5.1", "gpt-5.1-2025-11-13"],
    },
    {
        shutdown: "2027-01-14",
        replacement: "gpt-6-luna",
        models: [
            "gpt-4o",
            "gpt-4o-2024-08-06",
            "gpt-4o-2024-11-20",
            "gpt-4o-mini",
            "gpt-4o-mini-2024-07-18",
            "gpt-4.1",
            "gpt-4.1-2025-04-14",
            "gpt-4.1-mini",
            "gpt-4.1-mini-2025-04-14",
        ],
    },
    {
        shutdown: "2026-12-11",
        replacement: "gpt-6.2-sol",
        models: ["gpt-5", "gpt-5-2025-08-07", "o3", "o3-2025-04-16"],
    },
    {
        shutdown: "2026-12-11",
        replacement: "gpt-6.1-terra",
        models: ["gpt-5-mini", "gpt-5-mini-2025-08-07"],
    },
    {
        shutdown: "2026-12-11",
        replacement: "gpt-6-luna",
        models: ["gpt-5-nano", "gpt-5-nano-2025-08-07"],
    },
    {
        shutdown: "2026-10-23",
        replacement: "gpt-5.6-terra",
        models: [
            "gpt-3.5-turbo",
            "gpt-3.5-turbo-0125",
            "o4-mini",
            "o4-mini-2025-04-16",
        ],
    },
    {
        shutdown: "2026-10-23",
        replacement: "gpt-5.6-sol",
        models: [
            "gpt-4",
            "gpt-4-0613",
            "gpt-4-1106-preview",
            "gpt-4-turbo",
            "gpt-4-turbo-2024-04-09",
            "gpt-4o-2024-05-13",
            "o1",
            "o1-2024-12-17",
            "o3-mini",
            "o3-mini-2025-01-31",
        ],
    },
    {
        shutdown: "2026-10-23",
        replacement: "gpt-5.6-luna",
        models: ["gpt-4.1-nano", "gpt-4.1-nano-2025-04-14"],
    },
    {
        shutdown: "2026-09-28",
        replacement: "gpt-5.6-terra",
        models: ["gpt-3.5-turbo-1106"],
    },
    {
        shutdown: "2026-08-10",
        replacement: "gpt-5.6-sol",
        models: ["gpt-5.2-chat-latest", "gpt-5.3-chat-latest"],
    },
    {
        shutdown: "2026-07-23",
        replacement: "gpt-5.6-sol",
        models: ["gpt-5-chat-latest", "gpt-5.1-chat-latest"],
    },
];

const SOON_DAYS = 7;

function isOpenAI(provider: string, baseUrl: string | null): boolean {
    if (provider !== "OpenAI") return false;
    if (!baseUrl?.trim()) return true;
    try {
        const { hostname } = new URL(baseUrl.trim());
        return (
            hostname === "api.openai.com" ||
            hostname.endsWith(".api.openai.com")
        );
    } catch {
        return false;
    }
}

/**
 * The retirement of the model a provider uses for summaries and titles, or
 * null. Only OpenAI itself counts: other services and proxies may keep
 * serving a model under the same name.
 */
export function modelRetirementFor(credential: {
    provider: string;
    baseUrl: string | null;
    defaultModel: string | null;
}): ModelRetirement | null {
    if (!isOpenAI(credential.provider, credential.baseUrl)) return null;
    const { model } = resolveChat(credential);
    const entry = OPENAI_RETIREMENTS.find((r) => r.models.includes(model));
    if (!entry) return null;
    return {
        model,
        shutdown: entry.shutdown,
        replacement: entry.replacement,
    };
}

export interface ModelRetirementNotice {
    /** `soon` starts a week before the shutdown day and includes it. */
    stage: "early" | "soon" | "ended";
    title: string;
    body: string;
}

function localDay(date: Date): number {
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/** What to tell the user about a retirement, by their local date. */
export function modelRetirementNotice(
    { model, shutdown }: ModelRetirement,
    now: Date,
): ModelRetirementNotice {
    const shutdownDay = Date.parse(shutdown);
    const daysLeft = Math.round((shutdownDay - localDay(now)) / 86_400_000);
    const date = new Intl.DateTimeFormat("en-US", {
        dateStyle: "long",
        timeZone: "UTC",
    }).format(shutdownDay);

    if (daysLeft < 0) {
        return {
            stage: "ended",
            title: `${model} has stopped working`,
            body: `OpenAI retired it on ${date}. Choose another model to get summaries and titles again.`,
        };
    }
    if (daysLeft === 0) {
        return {
            stage: "soon",
            title: `OpenAI retires ${model} today`,
            body: "Summaries and titles stop working once it's gone. Choose another model to keep them.",
        };
    }
    return {
        stage: daysLeft <= SOON_DAYS ? "soon" : "early",
        title: `OpenAI retires ${model} on ${date}`,
        body: "Summaries and titles stop working after that. Choose another model to keep them.",
    };
}
