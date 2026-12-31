/**
 * A server that answers a transcription request with something else (a web
 * page behind a wrong address, for example) used to reach the database
 * insert, and the user saw the raw SQL error.
 */

import { describe, expect, it } from "vitest";
import { parseTranscriptionResponse } from "@/lib/transcription/format";

const PAGE = "<!DOCTYPE html><html><body>Sign in</body></html>";
const MESSAGE = /didn't return a transcript/;

describe("parseTranscriptionResponse", () => {
    it("rejects a verbose response without text", () => {
        for (const response of [PAGE, {}, null, { error: "nope" }]) {
            expect(() =>
                parseTranscriptionResponse(response, "verbose_json"),
            ).toThrow(MESSAGE);
        }
    });

    it("rejects a web page instead of saving it as the transcript", () => {
        expect(() => parseTranscriptionResponse(PAGE, "json")).toThrow(MESSAGE);
    });

    it("keeps real transcripts, including empty ones", () => {
        expect(
            parseTranscriptionResponse(
                { text: "", language: "english" },
                "verbose_json",
            ),
        ).toEqual({ text: "", detectedLanguage: "english" });
        expect(parseTranscriptionResponse("Hello there", "json").text).toBe(
            "Hello there",
        );
        expect(parseTranscriptionResponse({ text: "Hi" }, "json").text).toBe(
            "Hi",
        );
    });
});
