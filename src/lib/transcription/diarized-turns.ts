/** A speaker-attributed span of transcript, timed in seconds from the start of its audio. */
export interface DiarizedSegment {
    speaker: string;
    start: number;
    text: string;
}

/**
 * Merge consecutive segments from the same speaker into turns and render
 * each as a `[mm:ss] Speaker N` heading over its text (`[hh:mm:ss]` from one
 * hour on). Speakers are numbered by first appearance within `segments`.
 * When the recording was split into more than one part those numbers only
 * hold inside a part, so every heading also names its part.
 */
export function formatDiarizedTurns(
    segments: readonly DiarizedSegment[],
    partIndex: number,
    partCount: number,
    timeOffsetSeconds: number,
): string[] {
    const formattedTurns: string[] = [];
    const speakerNumbers = new Map<string, number>();
    const turns: Array<{
        speaker: string;
        start: number;
        text: string;
    }> = [];

    for (const segment of segments) {
        const previous = turns.at(-1);
        if (previous?.speaker === segment.speaker) {
            previous.text = `${previous.text} ${segment.text.trim()}`;
        } else {
            turns.push({
                speaker: segment.speaker,
                start: segment.start,
                text: segment.text.trim(),
            });
        }
    }

    for (const turn of turns) {
        let speakerNumber = speakerNumbers.get(turn.speaker);
        if (speakerNumber === undefined) {
            speakerNumber = speakerNumbers.size + 1;
            speakerNumbers.set(turn.speaker, speakerNumber);
        }
        const partLabel = partCount > 1 ? ` · Part ${partIndex + 1}` : "";
        formattedTurns.push(
            `[${formatTimestamp(timeOffsetSeconds + turn.start)}] Speaker ${speakerNumber}${partLabel}\n${turn.text}`,
        );
    }

    return formattedTurns;
}

function formatTimestamp(seconds: number): string {
    const wholeSeconds = Math.max(0, Math.floor(seconds));
    const hours = Math.floor(wholeSeconds / 3600);
    const minutes = Math.floor((wholeSeconds % 3600) / 60);
    const remainingSeconds = wholeSeconds % 60;
    const minuteText = String(minutes).padStart(2, "0");
    const secondText = String(remainingSeconds).padStart(2, "0");

    return hours > 0
        ? `${String(hours).padStart(2, "0")}:${minuteText}:${secondText}`
        : `${minuteText}:${secondText}`;
}
