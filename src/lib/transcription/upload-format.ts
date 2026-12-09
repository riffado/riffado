import type { UploadAudioFormat } from "@/lib/ai/provider-presets";
import { sniffAudio } from "@/lib/audio/sniff";
import {
    FfmpegNotFoundError,
    transcodeToMp3,
    transcodeToWav,
} from "@/lib/transcription/ffmpeg";

const FORMAT_LABELS: Record<UploadAudioFormat, string> = {
    wav: "WAV",
    mp3: "MP3",
};

/**
 * Thrown when audio must be converted for a provider and the conversion
 * fails, including when ffmpeg is not installed on the host.
 */
export class AudioTranscodeError extends Error {
    constructor(
        public targetFormat: UploadAudioFormat,
        public ffmpegMissing: boolean,
        cause?: string,
    ) {
        const label = FORMAT_LABELS[targetFormat];
        super(
            ffmpegMissing
                ? `This transcription provider only accepts ${label} audio. Riffado converts recordings with ffmpeg, which is not installed on this server. Install ffmpeg (the Riffado Docker image includes it) and retry.`
                : `This transcription provider only accepts ${label} audio and converting the recording to ${label} failed: ${cause ?? "unknown error"}`,
        );
        this.name = "AudioTranscodeError";
    }
}

export interface UploadFormatResult {
    buffer: Buffer;
    transcoded: boolean;
}

/**
 * Return audio in one of `accepted` containers, judged by its bytes.
 * Audio already in an accepted container passes through unchanged;
 * anything else is transcoded to `accepted[0]` with ffmpeg.
 */
export async function ensureUploadFormat(
    audioBuffer: Buffer,
    accepted: readonly [UploadAudioFormat, ...UploadAudioFormat[]],
): Promise<UploadFormatResult> {
    const container = sniffAudio(audioBuffer).container;
    if ((accepted as readonly string[]).includes(container)) {
        return { buffer: audioBuffer, transcoded: false };
    }

    const target = accepted[0];
    try {
        const buffer =
            target === "wav"
                ? await transcodeToWav(audioBuffer)
                : await transcodeToMp3(audioBuffer);
        return { buffer, transcoded: true };
    } catch (error) {
        if (error instanceof FfmpegNotFoundError) {
            throw new AudioTranscodeError(target, true);
        }
        throw new AudioTranscodeError(
            target,
            false,
            error instanceof Error ? error.message : String(error),
        );
    }
}
