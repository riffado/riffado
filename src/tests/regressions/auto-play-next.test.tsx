/**
 * @vitest-environment jsdom
 *
 * "Play the next recording" opened the next recording but left it paused.
 */

import { act, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlaybackEngine } from "@/hooks/use-playback-engine";
import type { Recording } from "@/types/recording";

const IDS = ["rec-1", "rec-2"];

let engine: ReturnType<typeof usePlaybackEngine>;
let open: (id: string) => void;
let playedSources: (string | null)[] = [];

function Player({ autoPlayNext }: { autoPlayNext: boolean }) {
    const [id, setId] = useState(IDS[0]);
    open = setId;
    engine = usePlaybackEngine({
        recording: { id } as Recording,
        initialAutoPlayNext: autoPlayNext,
        onEnded: () => {
            const next = IDS[IDS.indexOf(id) + 1];
            if (!next) return false;
            setId(next);
            return true;
        },
    });
    return (
        <audio ref={engine.audioRef}>
            <track kind="captions" />
        </audio>
    );
}

function finishPlaying() {
    act(() => {
        engine.audioRef.current?.dispatchEvent(new Event("ended"));
    });
}

beforeEach(() => {
    playedSources = [];
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
        this: HTMLMediaElement,
    ) {
        playedSources.push(this.getAttribute("src"));
        return Promise.resolve();
    });
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("play the next recording", () => {
    it("starts the next recording when one ends", () => {
        render(<Player autoPlayNext />);
        finishPlaying();
        expect(playedSources).toHaveLength(1);
        expect(playedSources[0]).toContain("rec-2");
    });

    it("doesn't start a recording opened by hand after the last one ends", () => {
        render(<Player autoPlayNext />);
        finishPlaying();
        finishPlaying();
        act(() => open("rec-1"));
        expect(playedSources).toHaveLength(1);
    });

    it("stops at the end when the setting is off", () => {
        render(<Player autoPlayNext={false} />);
        finishPlaying();
        expect(playedSources).toHaveLength(0);
    });
});
