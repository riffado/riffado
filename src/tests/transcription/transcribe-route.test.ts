import { describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/lib/posthog-server", () => ({
    captureServerEvent: vi.fn().mockResolvedValue(undefined),
    captureServerException: vi.fn(),
}));

vi.mock("@/lib/auth-server", () => ({
    requireApiSession: vi.fn().mockResolvedValue({
        user: { id: "user-1", email: "u@example.com" },
    }),
}));

vi.mock("@/lib/sync/auto-transcribe-state", () => ({
    noteAutoTranscribeOutcome: vi.fn(),
}));

vi.mock("@/lib/transcription/transcribe-recording", () => ({
    transcribeRecording: vi.fn(),
}));

import { POST } from "@/app/api/recordings/[id]/transcribe/route";
import { transcribeRecording } from "@/lib/transcription/transcribe-recording";

describe("POST /api/recordings/[id]/transcribe", () => {
    it("maps PROVIDER_UNSUPPORTED to 400 INVALID_INPUT", async () => {
        (transcribeRecording as Mock).mockResolvedValue({
            success: false,
            error: "Anthropic does not support transcription",
            errorCode: "PROVIDER_UNSUPPORTED",
        });

        const res = await POST(
            new Request("http://localhost/api/recordings/rec-1/transcribe", {
                method: "POST",
                body: JSON.stringify({ providerId: "anthropic-cred" }),
                headers: { "Content-Type": "application/json" },
            }),
            { params: Promise.resolve({ id: "rec-1" }) },
        );

        expect(res.status).toBe(400);
        await expect(res.json()).resolves.toEqual({
            error: "Anthropic does not support transcription",
            code: "INVALID_INPUT",
        });
    });
});
