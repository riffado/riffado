import { describe, expect, it } from "vitest";
import {
    modelRetirementFor,
    modelRetirementNotice,
} from "@/lib/ai/retiring-models";

function openAI(defaultModel: string | null, baseUrl: string | null = null) {
    return { provider: "OpenAI", baseUrl, defaultModel };
}

const retirement = {
    model: "gpt-4o-mini",
    shutdown: "2027-01-14",
    replacement: "gpt-6-luna",
};

describe("modelRetirementFor", () => {
    it("finds a retiring model on OpenAI", () => {
        expect(modelRetirementFor(openAI("gpt-4o-mini"))).toEqual(retirement);
        expect(
            modelRetirementFor(openAI("gpt-4o-mini-2024-07-18")),
        ).toMatchObject({ shutdown: "2027-01-14" });
    });

    it.each([
        ["gpt-3.5-turbo-1106", "2026-09-28", "gpt-5.6-terra"],
        ["gpt-5.3-chat-latest", "2026-08-10", "gpt-5.6-sol"],
        ["gpt-5.2-chat-latest", "2026-08-10", "gpt-5.6-sol"],
        ["gpt-5.1-chat-latest", "2026-07-23", "gpt-5.6-sol"],
        ["gpt-5-chat-latest", "2026-07-23", "gpt-5.6-sol"],
    ])("knows that %s is already gone", (model, shutdown, replacement) => {
        expect(modelRetirementFor(openAI(model))).toEqual({
            model,
            shutdown,
            replacement,
        });
    });

    it.each([
        "https://api.openai.com/v1",
        "https://eu.api.openai.com/v1/",
    ])("counts %s as OpenAI", (baseUrl) => {
        expect(modelRetirementFor(openAI("gpt-4o-mini", baseUrl))).toEqual(
            retirement,
        );
    });

    it.each([
        ["no saved model", openAI(null)],
        ["a Whisper model", openAI("whisper-1")],
        ["a transcription model", openAI("gpt-4o-mini-transcribe")],
        ["a current model", openAI("gpt-6-luna")],
        [
            "an OpenAI row that uses Groq",
            openAI("gpt-4o-mini", "https://api.groq.com/openai/v1"),
        ],
        ["a proxy", openAI("gpt-4o-mini", "https://litellm.example.com/v1")],
        [
            "a lookalike address",
            openAI("gpt-4o-mini", "https://api.openai.com.example.com/v1"),
        ],
        [
            "Azure",
            openAI("gpt-4o-mini", "https://acme.openai.azure.com/openai/v1"),
        ],
        [
            "OpenRouter",
            {
                provider: "OpenRouter",
                baseUrl: "https://openrouter.ai/api/v1",
                defaultModel: "openai/gpt-4o-mini",
            },
        ],
        [
            "a custom provider",
            { provider: "Custom", baseUrl: null, defaultModel: "gpt-4o-mini" },
        ],
        ["a local server", openAI("gpt-4o-mini", "http://localhost:1234/v1")],
    ])("ignores %s", (_name, provider) => {
        expect(modelRetirementFor(provider)).toBeNull();
    });
});

describe("modelRetirementNotice", () => {
    it.each([
        [
            "weeks before",
            new Date(2026, 11, 29, 9),
            "early",
            "OpenAI retires gpt-4o-mini on January 14, 2027",
            "Summaries and titles stop working after that. Choose another model to keep them.",
        ],
        [
            "a week before",
            new Date(2027, 0, 7, 0, 1),
            "soon",
            "OpenAI retires gpt-4o-mini on January 14, 2027",
            "Summaries and titles stop working after that. Choose another model to keep them.",
        ],
        [
            "on the day",
            new Date(2027, 0, 14, 23, 59),
            "soon",
            "OpenAI retires gpt-4o-mini today",
            "Summaries and titles stop working once it's gone. Choose another model to keep them.",
        ],
        [
            "the day after",
            new Date(2027, 0, 15, 0, 1),
            "ended",
            "gpt-4o-mini has stopped working",
            "OpenAI retired it on January 14, 2027. Choose another model to get summaries and titles again.",
        ],
    ])("%s", (_name, now, stage, title, body) => {
        expect(modelRetirementNotice(retirement, now)).toEqual({
            stage,
            title,
            body,
        });
    });
});
