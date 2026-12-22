/**
 * Regression: uploads over 10 MB failed with a 500.
 *
 * The proxy matched `/api/recordings/upload`, and Next caps a request body
 * that passes through the proxy at 10 MB, so the form data arrived cut off.
 * The route is excluded from the matcher, and streams the file to disk
 * instead of holding it in memory.
 */

import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    type Mock,
    vi,
} from "vitest";

const mocks = vi.hoisted(() => ({
    insertValues: vi.fn(),
    storage: { current: null as unknown },
}));

vi.mock("@/lib/env", () => ({
    env: {
        ADMIN_HOSTNAME: undefined,
        DEFAULT_STORAGE_TYPE: "local",
        ENCRYPTION_KEY:
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    },
}));
vi.mock("@/db", () => ({
    db: { insert: () => ({ values: mocks.insertValues }) },
}));
vi.mock("@/lib/storage/factory", () => ({
    createUserStorageProvider: vi.fn(async () => mocks.storage.current),
}));
vi.mock("@/lib/entitlements", () => ({ isHostedLockedOut: vi.fn() }));
vi.mock("@/lib/hosted/billing/storage-cap", () => ({
    enforceStorageCap: vi.fn(),
}));
vi.mock("@/lib/posthog-server", () => ({
    captureServerEvent: vi.fn(),
    captureServerException: vi.fn(),
}));
vi.mock("@/lib/auth-server", () => ({ requireApiSession: vi.fn() }));

import { POST } from "@/app/api/recordings/upload/route";
import { requireApiSession } from "@/lib/auth-server";
import { isHostedLockedOut } from "@/lib/entitlements";
import { AppError, ErrorCode } from "@/lib/errors";
import { enforceStorageCap } from "@/lib/hosted/billing/storage-cap";
import { withUploadedFile } from "@/lib/recordings/receive-upload";
import { LocalStorage } from "@/lib/storage/local-storage";
import { config } from "@/proxy";

const MB = 1024 * 1024;

function wav(bytes: number): Buffer {
    const buffer = Buffer.alloc(bytes);
    buffer.write("RIFF", 0);
    buffer.writeUInt32LE(bytes - 8, 4);
    buffer.write("WAVEfmt ", 8);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(16000, 24);
    buffer.writeUInt32LE(32000, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write("data", 36);
    buffer.writeUInt32LE(bytes - 44, 40);
    return buffer;
}

function uploadRequest(content: Buffer, filename: string): Request {
    const form = new FormData();
    form.append("file", new File([new Uint8Array(content)], filename));
    return new Request("http://localhost/api/recordings/upload", {
        method: "POST",
        body: form,
    });
}

let storageDir: string;
let spoolDir: string;
let previousTmp: string | undefined;

beforeEach(async () => {
    vi.clearAllMocks();
    storageDir = await mkdtemp(path.join(tmpdir(), "upload-test-storage-"));
    spoolDir = await mkdtemp(path.join(tmpdir(), "upload-test-spool-"));
    previousTmp = process.env.TMPDIR;
    process.env.TMPDIR = spoolDir;
    mocks.storage.current = new LocalStorage(storageDir);
    mocks.insertValues.mockResolvedValue(undefined);
    (requireApiSession as Mock).mockResolvedValue({ user: { id: "user-1" } });
    (isHostedLockedOut as Mock).mockResolvedValue(false);
    (enforceStorageCap as Mock).mockResolvedValue({
        allowed: true,
        currentBytes: 0,
        limitBytes: null,
    });
});

afterEach(async () => {
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
    await rm(storageDir, { recursive: true, force: true });
    await rm(spoolDir, { recursive: true, force: true });
});

describe("proxy matcher", () => {
    const pattern = new RegExp(`^${config.matcher[0]}$`);

    it("skips the upload route so Next does not cap its body", () => {
        expect(pattern.test("/api/recordings/upload")).toBe(false);
    });

    it("still covers every other recordings and admin path", () => {
        expect(pattern.test("/api/recordings")).toBe(true);
        expect(pattern.test("/api/recordings/abc")).toBe(true);
        expect(pattern.test("/api/recordings/uploads")).toBe(true);
        expect(pattern.test("/api/recordings/upload/abc")).toBe(true);
        expect(pattern.test("/api/admin/api/recordings/upload")).toBe(true);
    });
});

describe("POST /api/recordings/upload", () => {
    it("stores a 12 MB file intact and leaves no temporary file", async () => {
        const content = wav(12 * MB);

        const response = await POST(
            uploadRequest(content, 'Café "会議" 100%.wav'),
        );

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            success: true,
            filename: 'Café "会議" 100%',
        });
        const row = mocks.insertValues.mock.calls[0][0];
        expect(row).toMatchObject({
            userId: "user-1",
            filesize: content.length,
            fileMd5: createHash("md5").update(content).digest("hex"),
            duration: Math.round(((content.length - 44) / 32000) * 1000),
        });
        const stored = await readFile(path.join(storageDir, row.storagePath));
        expect(stored.equals(content)).toBe(true);
        expect(await readdir(spoolDir)).toEqual([]);
    });

    it("rejects a request without a session before reading the body", async () => {
        (requireApiSession as Mock).mockRejectedValue(
            new AppError(ErrorCode.AUTH_SESSION_MISSING, "Unauthorized", 401),
        );
        const request = uploadRequest(wav(MB), "memo.wav");

        const response = await POST(request);

        expect(response.status).toBe(401);
        expect(request.bodyUsed).toBe(false);
    });

    it("rejects a lapsed hosted account before reading the body", async () => {
        (isHostedLockedOut as Mock).mockResolvedValue(true);
        const request = uploadRequest(wav(MB), "memo.wav");

        const response = await POST(request);

        expect(response.status).toBe(403);
        expect(request.bodyUsed).toBe(false);
    });

    it("checks the real file size against the hosted storage cap", async () => {
        (enforceStorageCap as Mock).mockResolvedValue({
            allowed: false,
            currentBytes: 1,
            limitBytes: 1,
        });

        const response = await POST(uploadRequest(wav(MB), "memo.wav"));

        expect(response.status).toBe(413);
        expect(enforceStorageCap).toHaveBeenCalledWith({
            userId: "user-1",
            additionalBytes: MB,
        });
        expect(await readdir(storageDir)).toEqual([]);
        expect(await readdir(spoolDir)).toEqual([]);
    });

    it("rejects a file that is not audio", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const garbage = await POST(
            uploadRequest(Buffer.from("not audio"), "memo.mp3"),
        );
        error.mockRestore();
        const text = await POST(
            uploadRequest(Buffer.from("not audio"), "memo.txt"),
        );

        expect(garbage.status).toBe(422);
        expect(text.status).toBe(400);
        expect(await readdir(storageDir)).toEqual([]);
        expect(await readdir(spoolDir)).toEqual([]);
    });

    it("answers 400 when there is no file", async () => {
        const form = new FormData();
        form.append("note", "hello");
        const noFile = await POST(
            new Request("http://localhost/api/recordings/upload", {
                method: "POST",
                body: form,
            }),
        );
        const noForm = await POST(
            new Request("http://localhost/api/recordings/upload", {
                method: "POST",
                body: "hello",
            }),
        );

        expect(noFile.status).toBe(400);
        expect(noForm.status).toBe(400);
    });
});

describe("withUploadedFile", () => {
    const boundary = "x-test-boundary";

    function streamedRequest(chunks: number, closing: boolean) {
        const progress = { sent: 0 };
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(
                    encoder.encode(
                        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\n\r\n`,
                    ),
                );
            },
            pull(controller) {
                if (progress.sent < chunks) {
                    progress.sent += 1;
                    controller.enqueue(new Uint8Array(64 * 1024));
                    return;
                }
                if (closing) {
                    controller.enqueue(encoder.encode(`\r\n--${boundary}--`));
                }
                controller.close();
            },
        });
        const request = new Request("http://localhost/upload", {
            method: "POST",
            headers: {
                "content-type": `multipart/form-data; boundary=${boundary}`,
            },
            body,
            duplex: "half",
        } as RequestInit);
        return { request, progress };
    }

    it("accepts a file of exactly the limit", async () => {
        const { request } = streamedRequest(16, true);
        const size = await withUploadedFile(request, MB, async (f) => f.size);
        expect(size).toBe(MB);
    });

    it("stops reading soon after the limit instead of taking the whole body", async () => {
        const { request, progress } = streamedRequest(4096, true);
        const consume = vi.fn();

        await expect(
            withUploadedFile(request, MB, consume),
        ).rejects.toMatchObject({
            code: ErrorCode.FILE_TOO_LARGE,
            statusCode: 413,
        });

        expect(consume).not.toHaveBeenCalled();
        expect(progress.sent).toBeLessThan(200);
        expect(await readdir(spoolDir)).toEqual([]);
    });

    it("rejects a cut-off upload instead of storing part of it", async () => {
        const { request } = streamedRequest(4, false);
        const consume = vi.fn();

        await expect(
            withUploadedFile(request, MB, consume),
        ).rejects.toMatchObject({ statusCode: 400 });

        expect(consume).not.toHaveBeenCalled();
        expect(await readdir(spoolDir)).toEqual([]);
    });
});
