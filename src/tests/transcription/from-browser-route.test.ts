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

import { POST } from "@/app/api/recordings/[id]/transcription/from-browser/route";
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

    it("stores the browser transcript for the session user and returns it", async () => {
        (storeBrowserTranscription as Mock).mockResolvedValue({
            success: true,
            text: "hello world",
            detectedLanguage: "en",
        });

        const res = await post({ text: "hello world", model: "whisper-base" });

        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({
            transcription: "hello world",
            detectedLanguage: "en",
        });
        expect(storeBrowserTranscription).toHaveBeenCalledWith({
            userId: "user-1",
            recordingId: "rec-1",
            text: "hello world",
            detectedLanguage: null,
            model: "whisper-base",
        });
    });

    it("maps a missing recording to 404", async () => {
        (storeBrowserTranscription as Mock).mockResolvedValue({
            success: false,
            error: "Recording not found",
            errorCode: "RECORDING_NOT_FOUND",
        });

        const res = await post({ text: "hello world", model: "whisper-base" });

        expect(res.status).toBe(404);
    });
});
