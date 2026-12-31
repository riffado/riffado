import { createReadStream } from "node:fs";
import * as path from "node:path";
import { parseFile } from "music-metadata";
import { nanoid } from "nanoid";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { recordings } from "@/db/schema";
import { requireApiSession } from "@/lib/auth-server";
import { encryptText } from "@/lib/encryption/fields";
import { isHostedLockedOut } from "@/lib/entitlements";
import { env } from "@/lib/env";
import { AppError, apiHandler, ErrorCode } from "@/lib/errors";
import { enforceStorageCap } from "@/lib/hosted/billing/storage-cap";
import { captureServerEvent } from "@/lib/posthog-server";
import { AUDIO_FILE_EXTENSIONS } from "@/lib/recordings/filename";
import {
    type UploadedFile,
    withUploadedFile,
} from "@/lib/recordings/receive-upload";
import { MAX_UPLOAD_BYTES } from "@/lib/recordings/upload-limit";
import { deleteStorageObjectOrQueue } from "@/lib/storage/delete-object";
import { createUserStorageProvider } from "@/lib/storage/factory";
import { getAudioMimeType } from "@/lib/utils";

const ACCEPTED_EXTENSIONS = new Set<string>(AUDIO_FILE_EXTENSIONS);

async function getAudioDurationMs(filePath: string): Promise<number> {
    // Pure-JS metadata parse — no system ffprobe binary required. The
    // `duration: true` option forces a full scan when the container
    // doesn't expose duration in its headers (e.g. Chrome-recorded
    // WebM/Opus, raw ADTS AAC). The file extension short-circuits format
    // sniffing.
    try {
        const { format } = await parseFile(filePath, { duration: true });
        const sec = format.duration ?? 0;
        if (sec > 0) return Math.round(sec * 1000);
        return 0;
    } catch (err) {
        // Surface the real reason instead of silently returning 0 — the
        // caller turns 0 into a 422 "invalid audio stream" response, and
        // a swallowed parse error there is the exact bug class that made
        // #58 hard to diagnose.
        console.error("Audio metadata parse failed:", err);
        return 0;
    }
}

async function storeUpload(
    userId: string,
    file: UploadedFile,
): Promise<string> {
    // Storage cap: block the upload before storing it when it would push
    // the user over their plan's storage limit. No-op on self-host.
    const cap = await enforceStorageCap({
        userId,
        additionalBytes: file.size,
    });
    if (!cap.allowed) {
        throw new AppError(
            ErrorCode.STORAGE_QUOTA_EXCEEDED,
            "This upload would exceed your plan's storage limit. Upgrade or free up space to continue.",
            413,
        );
    }

    const ext = path.extname(file.filename).toLowerCase();

    if (!ACCEPTED_EXTENSIONS.has(ext)) {
        throw new AppError(
            ErrorCode.INVALID_FILE_FORMAT,
            `Unsupported format. Accepted: ${[...ACCEPTED_EXTENSIONS].join(", ")}`,
            400,
        );
    }

    // Unique ID and storage key for this upload
    const fileId = `uploaded-${nanoid()}`;
    const storageKey = `${userId}/${fileId}${ext}`;
    // Always derive content type from the validated extension — never
    // trust the user-supplied file.type, which could be set to text/html
    // and cause a stored XSS if the file is ever served directly.
    const contentType = getAudioMimeType(storageKey);

    const durationMs = await getAudioDurationMs(file.path);

    // Reject files where the audio metadata parser could not detect a
    // valid stream. Duration 0 means no readable audio data — the
    // underlying parse error (if any) is logged inside the helper.
    if (durationMs === 0) {
        throw new AppError(
            ErrorCode.INVALID_FILE_FORMAT,
            "File does not contain a valid audio stream",
            422,
        );
    }

    const storage = await createUserStorageProvider(userId);
    await storage.uploadStream(
        storageKey,
        createReadStream(file.path),
        contentType,
        { contentLength: file.size },
    );

    const basename = path.basename(file.filename, ext);
    const now = new Date();
    const endTime = new Date(now.getTime() + durationMs);

    try {
        await db.insert(recordings).values({
            userId,
            deviceSn: "local",
            plaudFileId: fileId,
            // Filename can carry topic info ("Call w/ Acme legal");
            // encrypt at rest. The response returns plaintext.
            filename: encryptText(basename),
            duration: durationMs,
            startTime: now,
            endTime,
            filesize: file.size,
            fileMd5: file.md5,
            storageType: env.DEFAULT_STORAGE_TYPE,
            storagePath: storageKey,
            downloadedAt: now,
            plaudVersion: "1",
            isTrash: false,
        });
    } catch (dbError) {
        await deleteStorageObjectOrQueue(
            storage,
            storageKey,
            "recording_cleanup",
        );
        throw dbError;
    }

    await captureServerEvent({
        distinctId: userId,
        event: "recording_uploaded",
        properties: {
            duration_ms: durationMs,
            filesize_bytes: file.size,
            extension: ext,
        },
    });

    return basename;
}

export const POST = apiHandler(async (request: Request) => {
    const session = await requireApiSession(request);

    if (await isHostedLockedOut(session.user.id)) {
        throw new AppError(
            ErrorCode.ACCOUNT_LOCKED,
            "Your hosted plan has lapsed. Subscribe to resume uploads, or export your data.",
            403,
        );
    }

    const filename = await withUploadedFile(request, MAX_UPLOAD_BYTES, (file) =>
        storeUpload(session.user.id, file),
    );

    return NextResponse.json({ success: true, filename });
});
