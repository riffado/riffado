import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { plaudConnections, recordings, userSettings } from "@/db/schema";
import { generateTitleFromTranscription } from "@/lib/ai/generate-title";
import { encryptText } from "@/lib/encryption/fields";
import { createPlaudClient } from "@/lib/plaud/client-factory";
import { sanitizeGeneratedTitle } from "@/lib/recordings/filename";

/**
 * Generate a title from a plaintext transcript and store it as the
 * recording's (encrypted) filename, honouring the user's
 * `autoGenerateTitle` (default on) and `syncTitleToPlaud` (default off)
 * settings. Never throws: a failed generation or Plaud push is logged and
 * must not fail the transcription or summary that triggered it.
 *
 * @returns The stored title, or null when nothing was written.
 */
export async function applyGeneratedTitle(
    userId: string,
    recordingId: string,
    transcript: string,
): Promise<string | null> {
    if (!transcript.trim()) return null;

    try {
        const [settings] = await db
            .select({
                autoGenerateTitle: userSettings.autoGenerateTitle,
                syncTitleToPlaud: userSettings.syncTitleToPlaud,
            })
            .from(userSettings)
            .where(eq(userSettings.userId, userId))
            .limit(1);

        if (!(settings?.autoGenerateTitle ?? true)) return null;

        const title = sanitizeGeneratedTitle(
            (await generateTitleFromTranscription(userId, transcript)) ?? "",
        );
        if (!title) return null;

        const [updated] = await db
            .update(recordings)
            .set({ filename: encryptText(title), updatedAt: new Date() })
            .where(
                and(
                    eq(recordings.id, recordingId),
                    eq(recordings.userId, userId),
                    isNull(recordings.deletedAt),
                ),
            )
            .returning({ plaudFileId: recordings.plaudFileId });

        if (!updated) return null;

        if (settings?.syncTitleToPlaud ?? false) {
            try {
                const [connection] = await db
                    .select()
                    .from(plaudConnections)
                    .where(eq(plaudConnections.userId, userId))
                    .limit(1);

                if (connection) {
                    const plaudClient = await createPlaudClient(connection);
                    await plaudClient.updateFilename(
                        updated.plaudFileId,
                        title,
                    );
                    const resolved = plaudClient.workspaceId;
                    if (resolved && resolved !== connection.workspaceId) {
                        await db
                            .update(plaudConnections)
                            .set({ workspaceId: resolved })
                            .where(
                                and(
                                    eq(plaudConnections.id, connection.id),
                                    eq(plaudConnections.userId, userId),
                                ),
                            );
                    }
                }
            } catch (error) {
                console.error("Failed to sync title to Plaud:", error);
            }
        }

        return title;
    } catch (error) {
        console.error("Failed to generate title:", error);
        return null;
    }
}
