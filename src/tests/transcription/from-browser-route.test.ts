import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/lib/posthog-server", () => ({
    captureServerEvent: vi.fn().mockResolvedValue(undefined),
    captureServerException: vi.fn(),
}));

vi.mock("@/lib/auth-server", () => ({
    requireApiSession: vi.fn().mockResolvedValue({
        user: { id: "user-1", email: "u@example.com" },
    }),
}));

vi.mock("@/lib/transcription/transcribe-recording", () => ({
    storeBrowserTranscription: vi.fn(),
}));

vi.mock("@/lib/ai/apply-generated-title", () => ({
    applyGeneratedTitle: vi.fn().mockResolvedValue("Generated Title"),
}));

import { POST } from "@/app/api/recordings/[id]/transcription/from-browser/route";
import { applyGeneratedTitle } from "@/lib/ai/apply-generated-title";
import { storeBrowserTranscription } from "@/lib/transcription/transcribe-recording";

function post(body: unknown) {
    return POST(
        new Request(
            "http://localhost/api/recordings/rec-1/transcription/from-browser",
            {
                method: "POST",
                body: JSON.stringify(body),
                headers: { "Content-Type": "application/json" },
            },
        ),
        { params: Promise.resolve({ id: "rec-1" }) },
    );
}

describe("POST /api/recordings/[id]/transcription/from-browser", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("applies a generated title after the browser transcript is stored", async () => {
        (storeBrowserTranscription as Mock).mockResolvedValue({
            success: true,
            text: "hello world",
            detectedLanguage: "en",
        });

        const res = await post({ text: "hello world", model: "whisper-base" });

        expect(res.status).toBe(200);
        expect(applyGeneratedTitle).toHaveBeenCalledWith(
            "user-1",
            "rec-1",
            "hello world",
        );
    });

    it("does not generate a title when storing the transcript fails", async () => {
        (storeBrowserTranscription as Mock).mockResolvedValue({
            success: false,
            error: "Recording not found",
            errorCode: "RECORDING_NOT_FOUND",
        });

        const res = await post({ text: "hello world", model: "whisper-base" });

        expect(res.status).toBe(404);
        expect(applyGeneratedTitle).not.toHaveBeenCalled();
    });
});
