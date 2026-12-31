/**
 * @vitest-environment jsdom
 *
 * Regression (#353): the playback engine's listener effect re-runs whenever
 * `onEnded` changes identity (a parent re-render). It used to compare
 * `audio.src` with the relative `/api/recordings/<id>/audio` path, but
 * `audio.src` is always absolute, so every re-run re-pointed the element and
 * called `load()`, cutting playback off mid-recording. The effect must leave
 * an already-pointed element alone, including after it fell back to the
 * streamed source.
 */

import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

import { usePlaybackEngine } from "@/hooks/use-playback-engine";
import type { Recording } from "@/types/recording";

let engine: ReturnType<typeof usePlaybackEngine> | null = null;

function Player({
    recordingId,
    onEnded,
}: {
    recordingId: string;
    onEnded: () => void;
}) {
    engine = usePlaybackEngine({
        recording: { id: recordingId } as Recording,
        onEnded,
    });
    return (
        <audio ref={engine.audioRef}>
            <track kind="captions" />
        </audio>
    );
}

function audioElement(): HTMLAudioElement {
    const audio = engine?.audioRef.current;
    if (!audio) throw new Error("audio element not mounted");
    return audio;
}

describe("#353 playback source on listener re-wiring", () => {
    let load: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        window.sessionStorage.clear();
        load = vi
            .spyOn(HTMLMediaElement.prototype, "load")
            .mockImplementation(() => {});
        vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
            async () => {},
        );
        vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
            () => {},
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
        window.sessionStorage.clear();
        engine = null;
    });

    it("does not reload the source when onEnded changes", () => {
        const view = render(<Player recordingId="rec-1" onEnded={() => {}} />);
        const audio = audioElement();
        expect(audio.src).toMatch(
            /^https?:\/\/.+\/api\/recordings\/rec-1\/audio$/,
        );
        expect(audio.getAttribute("src")).toBe("/api/recordings/rec-1/audio");
        load.mockClear();

        view.rerender(<Player recordingId="rec-1" onEnded={() => {}} />);
        view.rerender(<Player recordingId="rec-1" onEnded={() => {}} />);

        expect(load).not.toHaveBeenCalled();
        expect(audio.getAttribute("src")).toBe("/api/recordings/rec-1/audio");
    });

    it("keeps the streamed fallback source when onEnded changes", () => {
        const view = render(<Player recordingId="rec-1" onEnded={() => {}} />);
        const audio = audioElement();
        act(() => {
            audio.dispatchEvent(new Event("error"));
        });
        expect(audio.getAttribute("src")).toBe(
            "/api/recordings/rec-1/audio?stream=1",
        );
        load.mockClear();

        view.rerender(<Player recordingId="rec-1" onEnded={() => {}} />);

        expect(load).not.toHaveBeenCalled();
        expect(audio.getAttribute("src")).toBe(
            "/api/recordings/rec-1/audio?stream=1",
        );
    });

    it("still re-points the element when the recording changes", () => {
        const onEnded = () => {};
        const view = render(<Player recordingId="rec-1" onEnded={onEnded} />);
        load.mockClear();

        view.rerender(<Player recordingId="rec-2" onEnded={onEnded} />);

        expect(audioElement().getAttribute("src")).toBe(
            "/api/recordings/rec-2/audio",
        );
        expect(load).toHaveBeenCalledTimes(1);
    });
});
