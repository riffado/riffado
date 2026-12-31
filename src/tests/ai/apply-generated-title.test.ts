import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/db", () => ({
    db: {
        select: vi.fn(),
        update: vi.fn(),
    },
}));

vi.mock("@/lib/encryption", () => ({
    encrypt: vi.fn((plaintext: string) => `encrypted:${plaintext}`),
}));

vi.mock("@/lib/ai/generate-title", () => ({
    generateTitleFromTranscription: vi.fn(),
}));

vi.mock("@/lib/plaud/client-factory", () => ({
    createPlaudClient: vi.fn(),
}));

import { db } from "@/db";
import { plaudConnections, recordings } from "@/db/schema";
import { applyGeneratedTitle } from "@/lib/ai/apply-generated-title";
import { generateTitleFromTranscription } from "@/lib/ai/generate-title";
import { createPlaudClient } from "@/lib/plaud/client-factory";

const userId = "user-1";
const recordingId = "rec-1";

function mockSelects(...results: unknown[][]) {
    for (const rows of results) {
        (db.select as Mock).mockReturnValueOnce({
            from: vi.fn().mockReturnValue({
                where: vi.fn().mockReturnValue({
                    limit: vi.fn().mockResolvedValue(rows),
                }),
            }),
        });
    }
}

function mockUpdates(...returned: unknown[][]) {
    const sets: Mock[] = [];
    for (const rows of returned) {
        const set = vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue(
                Object.assign(Promise.resolve(undefined), {
                    returning: vi.fn().mockResolvedValue(rows),
                }),
            ),
        });
        sets.push(set);
        (db.update as Mock).mockReturnValueOnce({ set });
    }
    return sets;
}

beforeEach(() => {
    vi.clearAllMocks();
    (generateTitleFromTranscription as Mock).mockResolvedValue(
        "Generated Title",
    );
});

describe("applyGeneratedTitle", () => {
    it("generates and stores an encrypted title when the setting is unset (default on)", async () => {
        mockSelects([]);
        const [titleSet] = mockUpdates([{ plaudFileId: "plaud-1" }]);

        const title = await applyGeneratedTitle(
            userId,
            recordingId,
            "Some transcript",
        );

        expect(title).toBe("Generated Title");
        expect(generateTitleFromTranscription).toHaveBeenCalledWith(
            userId,
            "Some transcript",
        );
        expect(db.update).toHaveBeenCalledWith(recordings);
        expect(titleSet).toHaveBeenCalledWith({
            filename: "v1:encrypted:Generated Title",
            updatedAt: expect.any(Date),
        });
        expect(createPlaudClient).not.toHaveBeenCalled();
    });

    it("does nothing when autoGenerateTitle is off", async () => {
        mockSelects([{ autoGenerateTitle: false, syncTitleToPlaud: true }]);

        const title = await applyGeneratedTitle(
            userId,
            recordingId,
            "Some transcript",
        );

        expect(title).toBeNull();
        expect(generateTitleFromTranscription).not.toHaveBeenCalled();
        expect(db.update).not.toHaveBeenCalled();
    });

    it("does nothing for a blank transcript", async () => {
        const title = await applyGeneratedTitle(userId, recordingId, "   ");

        expect(title).toBeNull();
        expect(db.select).not.toHaveBeenCalled();
        expect(generateTitleFromTranscription).not.toHaveBeenCalled();
    });

    it("leaves the name alone when no title could be generated", async () => {
        mockSelects([{ autoGenerateTitle: true, syncTitleToPlaud: false }]);
        (generateTitleFromTranscription as Mock).mockResolvedValue(null);

        const title = await applyGeneratedTitle(
            userId,
            recordingId,
            "Some transcript",
        );

        expect(title).toBeNull();
        expect(db.update).not.toHaveBeenCalled();
    });

    it("pushes the title to Plaud and backfills workspaceId when syncTitleToPlaud is on", async () => {
        mockSelects(
            [{ autoGenerateTitle: true, syncTitleToPlaud: true }],
            [{ id: "conn-1", userId, workspaceId: null }],
        );
        const [, workspaceSet] = mockUpdates([{ plaudFileId: "plaud-1" }], []);
        const updateFilename = vi.fn().mockResolvedValue(undefined);
        (createPlaudClient as Mock).mockResolvedValue({
            updateFilename,
            workspaceId: "ws-1",
        });

        const title = await applyGeneratedTitle(
            userId,
            recordingId,
            "Some transcript",
        );

        expect(title).toBe("Generated Title");
        expect(updateFilename).toHaveBeenCalledWith(
            "plaud-1",
            "Generated Title",
        );
        expect(db.update).toHaveBeenLastCalledWith(plaudConnections);
        expect(workspaceSet).toHaveBeenCalledWith({ workspaceId: "ws-1" });
    });

    it("sanitizes the title before the DB write and the Plaud push", async () => {
        mockSelects(
            [{ autoGenerateTitle: true, syncTitleToPlaud: true }],
            [{ id: "conn-1", userId, workspaceId: "ws-1" }],
        );
        const [titleSet] = mockUpdates([{ plaudFileId: "plaud-1" }]);
        const updateFilename = vi.fn().mockResolvedValue(undefined);
        (createPlaudClient as Mock).mockResolvedValue({
            updateFilename,
            workspaceId: "ws-1",
        });
        (generateTitleFromTranscription as Mock).mockResolvedValue(
            "Team\u0000 sync\u001b\nInjected line",
        );

        const title = await applyGeneratedTitle(
            userId,
            recordingId,
            "Some transcript",
        );

        expect(title).toBe("Team sync");
        expect(titleSet).toHaveBeenCalledWith({
            filename: "v1:encrypted:Team sync",
            updatedAt: expect.any(Date),
        });
        expect(updateFilename).toHaveBeenCalledWith("plaud-1", "Team sync");
    });

    it("writes nothing when the title is only control characters", async () => {
        mockSelects([{ autoGenerateTitle: true, syncTitleToPlaud: true }]);
        (generateTitleFromTranscription as Mock).mockResolvedValue(
            "\u0000\u001b\u007f\n",
        );

        const title = await applyGeneratedTitle(
            userId,
            recordingId,
            "Some transcript",
        );

        expect(title).toBeNull();
        expect(db.update).not.toHaveBeenCalled();
        expect(createPlaudClient).not.toHaveBeenCalled();
    });

    it("keeps the stored title when the Plaud push fails", async () => {
        mockSelects(
            [{ autoGenerateTitle: true, syncTitleToPlaud: true }],
            [{ id: "conn-1", userId, workspaceId: "ws-1" }],
        );
        mockUpdates([{ plaudFileId: "plaud-1" }]);
        (createPlaudClient as Mock).mockResolvedValue({
            updateFilename: vi.fn().mockRejectedValue(new Error("Plaud down")),
            workspaceId: "ws-1",
        });
        const consoleError = vi
            .spyOn(console, "error")
            .mockImplementation(() => {});

        const title = await applyGeneratedTitle(
            userId,
            recordingId,
            "Some transcript",
        );

        expect(title).toBe("Generated Title");
        expect(consoleError).toHaveBeenCalledWith(
            "Failed to sync title to Plaud:",
            expect.any(Error),
        );
        consoleError.mockRestore();
    });

    it("skips the Plaud push when the recording was deleted before the write", async () => {
        mockSelects([{ autoGenerateTitle: true, syncTitleToPlaud: true }]);
        mockUpdates([]);

        const title = await applyGeneratedTitle(
            userId,
            recordingId,
            "Some transcript",
        );

        expect(title).toBeNull();
        expect(createPlaudClient).not.toHaveBeenCalled();
    });

    it("never throws when title generation fails", async () => {
        mockSelects([{ autoGenerateTitle: true, syncTitleToPlaud: false }]);
        (generateTitleFromTranscription as Mock).mockRejectedValue(
            new Error("boom"),
        );
        const consoleError = vi
            .spyOn(console, "error")
            .mockImplementation(() => {});

        await expect(
            applyGeneratedTitle(userId, recordingId, "Some transcript"),
        ).resolves.toBeNull();
        expect(consoleError).toHaveBeenCalledWith(
            "Failed to generate title:",
            expect.any(Error),
        );
        consoleError.mockRestore();
    });
});
