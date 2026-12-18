import type { OpenAI } from "openai";
import type { TranscriptionDiarized } from "openai/resources/audio/transcriptions";
import { formatDiarizedTurns } from "@/lib/transcription/diarized-turns";
import {
    transcodeToMp3,
    transcodeToMp3Segments,
} from "@/lib/transcription/ffmpeg";
import { buildTranscriptionParams } from "@/lib/transcription/format";

// OpenAI currently rejects diarization chunks over 1,400 seconds. Leave a
// margin for container timestamps and provider-side chunk boundary changes.
const MAX_CHUNK_SECONDS = 20 * 60 - 1;

interface DiarizedTranscriptionOptions {
    client: OpenAI;
    model: string;
    audioBuffer: Buffer;
    durationMs: number;
    filename: string;
    language?: string;
    timeoutMs: number;
}

/** Normalize and locally chunk audio before calling OpenAI's diarization API. */
export async function transcribeOpenAIDiarized(
    options: DiarizedTranscriptionOptions,
): Promise<{ text: string; detectedLanguage: null }> {
    const {
        client,
        model,
        audioBuffer,
        durationMs,
        filename,
        language,
        timeoutMs,
    } = options;
    const durationSeconds = durationMs / 1000;
    const chunkCount = Math.max(
        1,
        Math.ceil(durationSeconds / MAX_CHUNK_SECONDS),
    );
    const chunkDuration = durationSeconds / chunkCount;
    const formattedTurns: string[] = [];

    const transcribeChunk = async (
        mp3: Buffer,
        index: number,
        count: number,
    ) => {
        const file = buildMp3File(mp3, filename, index, count);
        const response = await client.audio.transcriptions.create(
            buildTranscriptionParams({
                file,
                model,
                responseFormat: "diarized_json",
                language,
            }),
            { timeout: timeoutMs },
        );
        const diarized = response as TranscriptionDiarized;
        formattedTurns.push(
            ...formatDiarizedTurns(
                diarized.segments ?? [],
                index,
                count,
                index * chunkDuration,
            ),
        );
    };

    if (chunkCount === 1) {
        await transcribeChunk(await transcodeToMp3(audioBuffer), 0, 1);
    } else {
        for await (const segment of transcodeToMp3Segments(
            audioBuffer,
            chunkDuration,
        )) {
            await transcribeChunk(segment.buffer, segment.index, segment.count);
        }
    }

    return {
        text: formattedTurns.join("\n\n"),
        detectedLanguage: null,
    };
}

function buildMp3File(
    buffer: Buffer,
    filename: string,
    index: number,
    chunkCount: number,
): File {
    const stem = filename.replace(/\.[^.]+$/, "");
    const suffix = chunkCount > 1 ? `-part-${index + 1}` : "";
    const view = new Uint8Array(
        buffer.buffer as ArrayBuffer,
        buffer.byteOffset,
        buffer.byteLength,
    );
    return new File([view], `${stem}${suffix}.mp3`, { type: "audio/mpeg" });
}
