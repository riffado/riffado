import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import {
    aiEnhancements,
    recordings,
    transcriptions,
    webhookDeliveries,
} from "@/db/schema";
import { requireApiSession } from "@/lib/auth-server";
import { decryptText, encryptText } from "@/lib/encryption/fields";
import { AppError, apiHandler, ErrorCode } from "@/lib/errors";
import {
    MAX_RECORDING_TITLE_LENGTH,
    normalizeRecordingTitle,
} from "@/lib/recordings/filename";
import { deleteStorageObject } from "@/lib/storage/delete-object";
import { createUserStorageProvider } from "@/lib/storage/factory";
import {
    getPreferredTranscriptSource,
    resolvePrimaryTranscript,
} from "@/lib/v1/serialize";
import { emitEvent } from "@/lib/webhooks/emit";
import { createRedactedWebhookPayload } from "@/lib/webhooks/payload";

type IdContext = { params: Promise<{ id: string }> };

export const GET = apiHandler<IdContext>(async (request, context) => {
    const session = await requireApiSession(request);

    const { id } = await (context as IdContext).params;

    const [recording] = await db
        .select()
        .from(recordings)
        .where(
            and(
                eq(recordings.id, id),
                eq(recordings.userId, session.user.id),
                isNull(recordings.deletedAt),
            ),
        )
        .limit(1);

    if (!recording) {
        throw new AppError(
            ErrorCode.RECORDING_NOT_FOUND,
            "Recording not found",
            404,
        );
    }

    // Get transcription if exists. Defense-in-depth: scope by userId
    // even though the parent recording lookup already filtered. If a row
    // ever ends up with mismatched (recordingId, userId) due to a bug or
    // a partially-failed delete, this prevents cross-tenant reads.
    const transcription = resolvePrimaryTranscript(
        await db
            .select()
            .from(transcriptions)
            .where(
                and(
                    eq(transcriptions.recordingId, id),
                    eq(transcriptions.userId, session.user.id),
                ),
            ),
        await getPreferredTranscriptSource(session.user.id),
    );

    // Decrypt content fields before returning to the client. The DB
    // holds ciphertext (or, during the deploy → backfill window, legacy
    // plaintext); the client always sees plaintext.
    return NextResponse.json({
        recording: {
            ...recording,
            filename: decryptText(recording.filename),
        },
        transcription: transcription
            ? { ...transcription, text: decryptText(transcription.text) }
            : null,
    });
});

export const PATCH = apiHandler<IdContext>(async (request, context) => {
    const session = await requireApiSession(request);
    const { id } = await (context as IdContext).params;
    const body = (await request.json().catch(() => ({}))) as unknown;
    if (
        body === null ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        typeof (body as { filename?: unknown }).filename !== "string"
    ) {
        throw new AppError(
            ErrorCode.INVALID_INPUT,
            "filename must be a string",
            400,
            { field: "filename" },
        );
    }

    const filename = normalizeRecordingTitle(
        (body as { filename: string }).filename,
    );
    if (!filename) {
        throw new AppError(
            ErrorCode.INVALID_INPUT,
            "Name cannot be empty",
            400,
            { field: "filename" },
        );
    }
    if (filename.length > MAX_RECORDING_TITLE_LENGTH) {
        throw new AppError(
            ErrorCode.INVALID_INPUT,
            `Name must be ${MAX_RECORDING_TITLE_LENGTH} characters or fewer`,
            400,
            { field: "filename", maxLength: MAX_RECORDING_TITLE_LENGTH },
        );
    }

    const [updated] = await db
        .update(recordings)
        .set({
            filename: encryptText(filename),
            updatedAt: new Date(),
        })
        .where(
            and(
                eq(recordings.id, id),
                eq(recordings.userId, session.user.id),
                isNull(recordings.deletedAt),
            ),
        )
        .returning({
            id: recordings.id,
            filename: recordings.filename,
        });

    if (!updated) {
        throw new AppError(
            ErrorCode.RECORDING_NOT_FOUND,
            "Recording not found",
            404,
        );
    }

    await emitEvent("recording.updated", session.user.id, updated.id);

    return NextResponse.json({
        filename: decryptText(updated.filename),
    });
});

/**
 * Soft-delete a recording.
 *
 * Order of operations is important:
 *
 * 1. Hard-delete the audio file from storage. If the storage provider fails
 *    for any reason other than "already gone", abort with 500 — we do NOT
 *    tombstone, so the user can retry instead of being left with an orphan
 *    blob that storage-usage stats can't see. Unreachable storage (a missing
 *    local base directory or bucket) is not "already gone".
 * 2. Run all DB writes (transcription rows, AI-enhancement rows, tombstone
 *    update on `recordings.deletedAt`) inside a single transaction. Either
 *    they all commit or none do, so a partial failure can't leave the user
 *    with a half-deleted recording (e.g. transcript gone but row still
 *    visible).
 *
 * The tombstone (instead of a hard delete) exists because sync is keyed on
 * `recordings.plaudFileId`. Without it, the next pull from Plaud would
 * resurrect the recording. This endpoint does NOT delete the file on
 * Plaud's servers — Plaud remains the upstream source of truth.
 */
export const DELETE = apiHandler<IdContext>(async (request, context) => {
    const session = await requireApiSession(request);

    const { id } = await (context as IdContext).params;
    const userId = session.user.id;

    const [recording] = await db
        .select()
        .from(recordings)
        .where(
            and(
                eq(recordings.id, id),
                eq(recordings.userId, userId),
                isNull(recordings.deletedAt),
            ),
        )
        .limit(1);

    if (!recording) {
        throw new AppError(
            ErrorCode.RECORDING_NOT_FOUND,
            "Recording not found",
            404,
        );
    }

    // 1. Storage delete first. Treat "already gone" as success; surface
    //    every other error so the user can retry.
    try {
        const storage = await createUserStorageProvider(userId);
        await deleteStorageObject(storage, recording.storagePath);
    } catch (storageError) {
        console.error(
            `Failed to delete storage file for recording ${id}:`,
            storageError,
        );
        throw new AppError(
            ErrorCode.STORAGE_ERROR,
            "Failed to delete recording audio. Please retry.",
            500,
        );
    }

    // 2. Atomic DB writes: child rows, webhook delivery payload redaction,
    //    and tombstone in one transaction.
    const didTombstone = await db.transaction(async (tx) => {
        const now = new Date();

        // Lock the parent recording row up front. Without this, a
        // concurrent transcribe/summary writer (which also re-checks
        // tombstone under FOR UPDATE) could slip a new transcript or
        // ai_enhancement row in between our child-row deletes and the
        // final tombstone, leaving orphan rows pointing at a tombstoned
        // recording. With the lock, concurrent writers either run before
        // us (their rows get deleted by the child-row deletes below) or
        // after us (they observe `deletedAt != null` and bail).
        const [locked] = await tx
            .select({ deletedAt: recordings.deletedAt })
            .from(recordings)
            .where(and(eq(recordings.id, id), eq(recordings.userId, userId)))
            .for("update")
            .limit(1);

        // A concurrent DELETE already tombstoned and committed; nothing
        // for us to do. Return false so we don't emit a duplicate event.
        if (!locked || locked.deletedAt) return false;

        await tx
            .delete(transcriptions)
            .where(
                and(
                    eq(transcriptions.recordingId, id),
                    eq(transcriptions.userId, userId),
                ),
            );

        await tx
            .delete(aiEnhancements)
            .where(
                and(
                    eq(aiEnhancements.recordingId, id),
                    eq(aiEnhancements.userId, userId),
                ),
            );

        await tx
            .update(webhookDeliveries)
            .set({
                payload: createRedactedWebhookPayload(id, now),
                updatedAt: now,
            })
            .where(
                and(
                    eq(webhookDeliveries.recordingId, id),
                    eq(webhookDeliveries.userId, userId),
                ),
            );

        // Returning lets us tell whether THIS request flipped the
        // tombstone vs. a concurrent DELETE having already done it. We
        // only want to emit `recording.deleted` for the winning request.
        const tombstoned = await tx
            .update(recordings)
            .set({ deletedAt: now, updatedAt: now })
            .where(
                and(
                    eq(recordings.id, id),
                    eq(recordings.userId, userId),
                    isNull(recordings.deletedAt),
                ),
            )
            .returning({ id: recordings.id });

        return tombstoned.length > 0;
    });

    if (didTombstone) {
        await emitEvent("recording.deleted", userId, id);
    }

    return NextResponse.json({ success: true });
});
