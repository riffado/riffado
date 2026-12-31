/**
 * Browser-based transcription using Transformers.js.
 * Runs Whisper models in the browser via WebAssembly.
 */

import { decodeAudioToMono16k } from "@/lib/transcription/decode-audio";
import type {
    TranscriptionModel,
    TranscriptionResult,
} from "@/types/transcription";

export type { TranscriptionModel, TranscriptionResult };

const MODEL_MAP: Record<TranscriptionModel, string> = {
    "whisper-tiny": "Xenova/whisper-tiny",
    "whisper-base": "Xenova/whisper-base",
    "whisper-small": "Xenova/whisper-small",
};

const LOAD_FAILURE_MESSAGE =
    "Couldn't start transcription in this browser. Reload the page and try again.";
const CRASH_MESSAGE =
    "Transcription stopped unexpectedly in this browser. Reload the page and try again.";

const MAX_BROWSER_TRANSCRIPTION_BYTES = 150 * 1024 * 1024;

function formatMiB(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(0)} MiB`;
}

export class BrowserTranscriber {
    private worker: Worker | null = null;
    private isReady = false;

    /** Initialize the transcription worker. */
    async initialize(): Promise<void> {
        if (this.worker) {
            return;
        }

        return new Promise((resolve, reject) => {
            try {
                const worker = new Worker(
                    new URL("./worker.ts", import.meta.url),
                    { type: "module" },
                );

                const fail = (detail: unknown) => {
                    console.error(
                        "Transcription worker failed to load",
                        detail,
                    );
                    reject(new Error(LOAD_FAILURE_MESSAGE));
                };
                const onMessage = (event: MessageEvent) => {
                    if (event.data?.type === "ready") {
                        this.isReady = true;
                        resolve();
                    } else if (event.data?.type === "load-failure") {
                        fail(event.data.error);
                    } else {
                        return;
                    }
                    worker.removeEventListener("message", onMessage);
                    worker.removeEventListener("error", onError);
                };
                const onError = (event: ErrorEvent) => fail(event.message);

                worker.addEventListener("message", onMessage);
                worker.addEventListener("error", onError);

                this.worker = worker;
            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Transcribe an audio file using the browser-based model.
     *
     * Transformers.js ASR expects raw mono PCM samples at the model's
     * sampling rate, not encoded MP3/Opus bytes. Decode and resample the
     * file before transferring the `Float32Array` to the worker.
     */
    async transcribe(
        audioFile: File,
        model: TranscriptionModel = "whisper-base",
        onProgress?: (status: string) => void,
    ): Promise<TranscriptionResult> {
        const worker = this.worker;
        if (!worker || !this.isReady) {
            throw new Error(
                "Transcriber not initialized. Call initialize() first.",
            );
        }

        if (audioFile.size > MAX_BROWSER_TRANSCRIPTION_BYTES) {
            throw new Error(
                `This recording is too large for browser transcription (${formatMiB(audioFile.size)}). Use a server-side provider for recordings over ${formatMiB(MAX_BROWSER_TRANSCRIPTION_BYTES)}.`,
            );
        }

        onProgress?.("decoding-audio");
        let samples: Float32Array;
        try {
            samples = await decodeAudioToMono16k(audioFile);
        } catch (error) {
            throw new Error(
                error instanceof Error
                    ? `Failed to decode audio in the browser: ${error.message}`
                    : "Failed to decode audio in the browser",
            );
        }

        if (this.worker !== worker || !this.isReady) {
            throw new Error("Transcription worker was terminated");
        }

        return new Promise((resolve, reject) => {
            const stopListening = () => {
                worker.removeEventListener("message", messageHandler);
                worker.removeEventListener("error", crashHandler);
            };
            const crashHandler = (event: ErrorEvent) => {
                stopListening();
                console.error("Transcription worker crashed", event.message);
                reject(new Error(CRASH_MESSAGE));
            };
            const messageHandler = (event: MessageEvent) => {
                const { type, text, detectedLanguage, error, status } =
                    event.data ?? {};

                if (type === "progress" && onProgress) {
                    onProgress(status);
                } else if (type === "complete") {
                    stopListening();
                    resolve({ text, detectedLanguage });
                } else if (type === "error") {
                    stopListening();
                    reject(new Error(error));
                }
            };

            worker.addEventListener("message", messageHandler);
            worker.addEventListener("error", crashHandler);
            worker.postMessage(
                {
                    type: "transcribe",
                    samples,
                    model: MODEL_MAP[model],
                },
                [samples.buffer],
            );
        });
    }

    /** Clean up the worker. */
    terminate(): void {
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
            this.isReady = false;
        }
    }
}

/** Convenience function to transcribe audio in the browser. */
export async function transcribeInBrowser(
    audioFile: File,
    model: TranscriptionModel = "whisper-base",
    onProgress?: (status: string) => void,
): Promise<TranscriptionResult> {
    const transcriber = new BrowserTranscriber();
    try {
        await transcriber.initialize();
        return await transcriber.transcribe(audioFile, model, onProgress);
    } finally {
        transcriber.terminate();
    }
}
