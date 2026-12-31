/**
 * "Transcribe in browser" waited forever when its worker couldn't load:
 * the page only listened for "ready", and the bundler turns an error in a
 * worker module into an unhandled rejection the page never hears about.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/transcription/decode-audio", () => ({
    decodeAudioToMono16k: vi.fn(async () => new Float32Array(4)),
}));

import { transcribeInBrowser } from "@/lib/transcription/browser-transcriber";

const audio = new File(["audio"], "a.mp3");

/** A worker whose first moments, and reply to a job, each test decides. */
function stubWorker(script: {
    onStart: (worker: EventTarget) => void;
    onJob?: (worker: EventTarget) => void;
}) {
    const terminate = vi.fn();
    vi.stubGlobal(
        "Worker",
        class extends EventTarget {
            terminate = terminate;
            constructor() {
                super();
                queueMicrotask(() => script.onStart(this));
            }
            postMessage() {
                queueMicrotask(() => script.onJob?.(this));
            }
        },
    );
    return terminate;
}

const say = (worker: EventTarget, data: unknown) =>
    worker.dispatchEvent(new MessageEvent("message", { data }));
const crash = (worker: EventTarget) => worker.dispatchEvent(new Event("error"));

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
});

it("fails when a module inside the worker can't load", async () => {
    const terminate = stubWorker({
        onStart: (worker) =>
            say(worker, { type: "load-failure", error: "Object.keys" }),
    });

    await expect(transcribeInBrowser(audio)).rejects.toThrow(
        "Couldn't start transcription in this browser",
    );
    expect(terminate).toHaveBeenCalled();
});

it("fails when the worker file itself can't load", async () => {
    stubWorker({ onStart: crash });

    await expect(transcribeInBrowser(audio)).rejects.toThrow(
        "Couldn't start transcription in this browser",
    );
});

it("fails when the worker crashes halfway", async () => {
    stubWorker({
        onStart: (worker) => say(worker, { type: "ready" }),
        onJob: crash,
    });

    await expect(transcribeInBrowser(audio)).rejects.toThrow(
        "Transcription stopped unexpectedly",
    );
});

it("reports the worker's own load errors to the page", async () => {
    const self = Object.assign(new EventTarget(), { postMessage: vi.fn() });
    vi.stubGlobal("self", self);
    await import("@/lib/transcription/report-load-failure");

    self.dispatchEvent(
        Object.assign(new Event("unhandledrejection"), {
            reason: new TypeError("Cannot convert undefined to object"),
        }),
    );

    expect(self.postMessage).toHaveBeenCalledWith({
        type: "load-failure",
        error: "Cannot convert undefined to object",
    });
});
