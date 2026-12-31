/**
 * Regression: an upload cut off inside a part the server skips (another
 * field, no filename, or a second file) raised an `error` event nobody
 * listened to. That is an uncaught exception, which exits the process.
 */

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { IS_HOSTED: false } }));

import { ErrorCode } from "@/lib/errors";
import { withUploadedFile } from "@/lib/recordings/receive-upload";

const boundary = "x-test-boundary";
const KB = 1024;

function part(disposition: string, content: string): string {
    return `--${boundary}\r\nContent-Disposition: form-data; ${disposition}\r\nContent-Type: application/octet-stream\r\n\r\n${content}`;
}

const wholeFile = `${part('name="file"; filename="a.wav"', "RIFF")}\r\n`;

function multipartRequest(body: BodyInit | null): Request {
    return new Request("http://localhost/upload", {
        method: "POST",
        headers: {
            "content-type": `multipart/form-data; boundary=${boundary}`,
        },
        body,
        duplex: "half",
    } as RequestInit);
}

function streamOf(chunks: string[], failure?: Error) {
    const encoder = new TextEncoder();
    const pending = [...chunks];
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            await new Promise((resolve) => setImmediate(resolve));
            const next = pending.shift();
            if (next !== undefined) controller.enqueue(encoder.encode(next));
            else if (failure) controller.error(failure);
            else controller.close();
        },
    });
}

let spoolDir: string;
let previousTmp: string | undefined;
let uncaught: unknown[];
let previousListeners: NodeJS.UncaughtExceptionListener[];

beforeEach(async () => {
    spoolDir = await mkdtemp(path.join(tmpdir(), "upload-cut-off-"));
    previousTmp = process.env.TMPDIR;
    process.env.TMPDIR = spoolDir;
    uncaught = [];
    previousListeners = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    process.on("uncaughtException", (error) => uncaught.push(error));
});

afterEach(async () => {
    process.removeAllListeners("uncaughtException");
    for (const listener of previousListeners) {
        process.on("uncaughtException", listener);
    }
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
    await rm(spoolDir, { recursive: true, force: true });
});

async function expectRejected(
    request: Request,
    expected: Record<string, unknown>,
) {
    const consume = vi.fn();
    await expect(withUploadedFile(request, KB, consume)).rejects.toMatchObject(
        expected,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(uncaught).toEqual([]);
    expect(consume).not.toHaveBeenCalled();
    expect(await readdir(spoolDir)).toEqual([]);
}

describe("an upload that is cut off", () => {
    const openParts: Record<string, string[]> = {
        "another field": [part('name="other"; filename="b.wav"', "abc")],
        "a part without a filename": [part('name="file"', "abc")],
        "a part with an empty filename": [
            part('name="file"; filename=""', "a"),
        ],
        "a second file": [
            `${wholeFile}--${boundary}\r\n`,
            part('name="file"; filename="b.wav"', "abc").slice(
                `--${boundary}\r\n`.length,
            ),
        ],
        "the accepted file": [part('name="file"; filename="a.wav"', "RIFF")],
        "a text field": [
            `--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nabc`,
        ],
        "the headers of a part": [
            `--${boundary}\r\nContent-Disposition: form-d`,
        ],
        "the first boundary": [`--${boundary.slice(0, 5)}`],
    };

    describe.each(Object.entries(openParts))("inside %s", (_name, chunks) => {
        it("answers 400 and raises no uncaught error", async () => {
            await expectRejected(multipartRequest(streamOf(chunks)), {
                code: ErrorCode.INVALID_INPUT,
                statusCode: 400,
            });
        });

        it("does the same when the client disconnects", async () => {
            await expectRejected(
                multipartRequest(streamOf(chunks, new Error("aborted"))),
                { code: ErrorCode.INVALID_INPUT, statusCode: 400 },
            );
        });
    });

    it("answers 400 when the client disconnects before the first part", async () => {
        await expectRejected(
            multipartRequest(streamOf([], new Error("aborted"))),
            { code: ErrorCode.INVALID_INPUT, statusCode: 400 },
        );
    });

    it("answers 400 without a body", async () => {
        await expectRejected(multipartRequest(null), {
            code: ErrorCode.MISSING_REQUIRED_FIELD,
            statusCode: 400,
        });
    });
});

it("still accepts a file next to complete parts it skips", async () => {
    const body = `${part('name="other"; filename="b.wav"', "skip")}\r\n${wholeFile}${part('name="file"; filename="c.wav"', "second")}\r\n--${boundary}--\r\n`;

    const received = await withUploadedFile(
        multipartRequest(body),
        KB,
        async ({ filename, size }) => ({ filename, size }),
    );

    expect(received).toEqual({ filename: "a.wav", size: 4 });
    expect(uncaught).toEqual([]);
});
