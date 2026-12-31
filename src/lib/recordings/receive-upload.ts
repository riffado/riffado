import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { Readable, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { Busboy, type BusboyInstance } from "@fastify/busboy";
import { AppError, ErrorCode } from "@/lib/errors";
import { UPLOAD_TOO_LARGE_MESSAGE } from "@/lib/recordings/upload-limit";

const FILE_FIELD = "file";

function reportedByParser(): void {}

/** An uploaded file held on disk while it is being processed. */
export interface UploadedFile {
    /** Client-supplied name without any directory part. */
    filename: string;
    /** Temporary file; keeps the extension of `filename`. */
    path: string;
    size: number;
    md5: string;
}

function decodeFormFilename(filename: string): string {
    return filename
        .replace(/%22/g, '"')
        .replace(/%0D/gi, "\r")
        .replace(/%0A/gi, "\n");
}

async function spoolToDisk(
    source: Readable,
    rawFilename: string,
    workDir: string,
    maxBytes: number,
    signal: AbortSignal,
): Promise<UploadedFile> {
    const filename = path.basename(decodeFormFilename(rawFilename));
    const extension = path.extname(filename).toLowerCase();
    const filePath = path.join(
        workDir,
        /^\.[a-z0-9]{1,8}$/.test(extension) ? `audio${extension}` : "audio",
    );
    const hash = createHash("md5");
    let size = 0;

    await pipeline(
        source,
        new Transform({
            transform(
                chunk: Buffer,
                _encoding: BufferEncoding,
                callback: TransformCallback,
            ) {
                size += chunk.length;
                if (size > maxBytes) {
                    callback(
                        new AppError(
                            ErrorCode.FILE_TOO_LARGE,
                            UPLOAD_TOO_LARGE_MESSAGE,
                            413,
                        ),
                    );
                    return;
                }
                hash.update(chunk);
                callback(null, chunk);
            },
        }),
        createWriteStream(filePath, { flags: "wx", mode: 0o600 }),
        { signal },
    );

    return { filename, path: filePath, size, md5: hash.digest("hex") };
}

function createFormParser(request: Request): BusboyInstance {
    try {
        return new Busboy({
            headers: {
                "content-type": request.headers.get("content-type") ?? "",
            },
        });
    } catch {
        throw new AppError(
            ErrorCode.INVALID_INPUT,
            "Expected a multipart form upload",
            400,
        );
    }
}

async function receiveFile(
    request: Request,
    workDir: string,
    maxBytes: number,
): Promise<UploadedFile | undefined> {
    const parser = createFormParser(request);
    if (!request.body) return undefined;

    const abort = new AbortController();
    const state: { spooling?: Promise<UploadedFile>; failure?: unknown } = {};
    const fail = (error: unknown) => {
        state.failure ??= error;
        abort.abort();
    };

    parser.on("file", (field, stream, filename) => {
        stream.on("error", reportedByParser);
        if (field !== FILE_FIELD || !filename || state.spooling) {
            stream.resume();
            return;
        }
        state.spooling = spoolToDisk(
            stream,
            filename,
            workDir,
            maxBytes,
            abort.signal,
        );
        state.spooling.catch(fail);
    });

    try {
        await pipeline(
            Readable.fromWeb(request.body as NodeReadableStream),
            parser,
            { signal: abort.signal },
        );
        return await state.spooling;
    } catch {
        fail(
            new AppError(
                ErrorCode.INVALID_INPUT,
                "The upload was cut off. Please try again.",
                400,
            ),
        );
        await state.spooling?.catch(() => undefined);
        throw state.failure;
    }
}

/**
 * Streams the `file` field of a multipart request to a private temporary
 * file, so memory use doesn't grow with the upload, and removes it once
 * `consume` settles. Rejects with `FILE_TOO_LARGE` as soon as the file
 * passes `maxBytes`, without reading the rest.
 */
export async function withUploadedFile<T>(
    request: Request,
    maxBytes: number,
    consume: (file: UploadedFile) => Promise<T>,
): Promise<T> {
    const workDir = await mkdtemp(path.join(tmpdir(), "riffado-upload-"));
    try {
        const file = await receiveFile(request, workDir, maxBytes);
        if (!file) {
            throw new AppError(
                ErrorCode.MISSING_REQUIRED_FIELD,
                "No file provided",
                400,
                { field: FILE_FIELD },
            );
        }
        return await consume(file);
    } finally {
        await rm(workDir, { recursive: true, force: true });
    }
}
