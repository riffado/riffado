/** Why a recording is too long to transcribe, or null when it is within the limits (0 = no limit). */
export function transcriptionLengthRefusal(
    recording: { duration: number; filesize: number },
    limits: { maxHours: number; maxFileMb: number },
): string | null {
    if (
        limits.maxHours > 0 &&
        recording.duration > limits.maxHours * 3_600_000
    ) {
        const hours = (recording.duration / 3_600_000).toFixed(1);
        return `This recording is ${hours} hours long, over the ${limits.maxHours}-hour transcription limit. Trim it in Plaud, or raise TRANSCRIBE_MAX_HOURS.`;
    }
    if (
        limits.maxFileMb > 0 &&
        recording.filesize > limits.maxFileMb * 1024 * 1024
    ) {
        const mb = Math.round(recording.filesize / 1024 / 1024);
        return `This recording is ${mb} MiB, over the ${limits.maxFileMb} MiB transcription limit. Trim it in Plaud, or raise TRANSCRIBE_MAX_FILE_MB.`;
    }
    return null;
}
