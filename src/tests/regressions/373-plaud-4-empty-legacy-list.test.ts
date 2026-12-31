/**
 * Regression: #373, Plaud 4.0 accounts whose legacy list answers an empty
 * success.
 *
 * Some accounts already on Plaud 4.0 get HTTP 200 `{ status: 0,
 * data_file_total: 0, data_file_list: [] }` from `/file/simple/web` instead
 * of the "Account migrated to 4.0" envelope, so the client never switched to
 * the v4 API and sync reported success with 0 recordings. For email-code
 * tokens `/file-app/v4/recordings/all` answers `{ status: -1800907, msg:
 * "Please re-align version" }`.
 *
 * - An empty first legacy page probes the v4 list once and switches to it
 *   only when it has items.
 * - An account empty on both still syncs to 0 without an error.
 * - "Please re-align version" fails the sync with an actionable message
 *   (reconnect with Sign in with Plaud), without flagging the connection.
 * - A non-empty legacy list never calls the v4 API.
 */
import {
    afterAll,
    beforeEach,
    describe,
    expect,
    it,
    type Mock,
    vi,
} from "vitest";

vi.mock("@/lib/env", () => ({
    env: {
        WEBSHARE_API_KEY: undefined,
        DEFAULT_STORAGE_TYPE: "local",
        ENCRYPTION_KEY:
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    },
}));

vi.mock("@/db", () => ({
    db: {
        select: vi.fn(),
        insert: vi.fn(),
        update: vi.fn(),
        transaction: vi.fn(),
    },
}));

vi.mock("@/lib/entitlements", () => ({
    isHostedLockedOut: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/lib/hosted/billing/storage-cap", () => ({
    enforceStorageCap: vi.fn().mockResolvedValue({
        allowed: true,
        currentBytes: 0,
        limitBytes: null,
    }),
}));

vi.mock("@/lib/plaud/client-factory", () => ({
    createPlaudClient: vi.fn(),
}));

vi.mock("@/lib/plaud/persist-connection", () => ({
    markPlaudConnectionInvalidated: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/storage/factory", () => ({
    createUserStorageProvider: vi.fn().mockResolvedValue({
        uploadFile: vi.fn().mockResolvedValue(undefined),
        downloadFile: vi.fn(),
        deleteFile: vi.fn().mockResolvedValue(undefined),
    }),
}));

vi.mock("@/lib/notifications/bark", () => ({
    sendNewRecordingBarkNotification: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/notifications/email", () => ({
    sendNewRecordingEmail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/transcription/transcribe-recording", () => ({
    transcribeRecording: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("@/lib/webhooks/emit", () => ({
    emitEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/posthog-server", () => ({
    captureServerEvent: vi.fn(),
    captureServerException: vi.fn(),
}));

import { db } from "@/db";
import { AppError, ErrorCode } from "@/lib/errors";
import { PlaudClient } from "@/lib/plaud/client";
import { createPlaudClient } from "@/lib/plaud/client-factory";
import { markPlaudConnectionInvalidated } from "@/lib/plaud/persist-connection";
import {
    isPlaudV4RealignError,
    isPlaudV4RealignResponse,
    PLAUD_V4_REALIGN_MESSAGE,
} from "@/lib/plaud/v4";
import { syncRecordingsForUser } from "@/lib/sync/sync-recordings";

const API = "https://api-euc1.plaud.ai";
const USER = "user-373";
const START = Date.UTC(2026, 11, 1, 9, 30, 0);
const mp3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);
const REALIGN = { status: -1800907, msg: "Please re-align version" };

type Scenario = {
    legacy: "empty" | "items";
    v4: "items" | "empty" | "realign" | "error";
};

const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });

let scenario: Scenario;
const calls: string[] = [];
const originalFetch = global.fetch;

afterAll(() => {
    global.fetch = originalFetch;
});

function legacyItem() {
    return {
        id: "legacy1",
        filename: "Legacy recording",
        keywords: [],
        filesize: mp3.length,
        filetype: "mp3",
        fullname: "legacy1.mp3",
        file_md5: "",
        ori_ready: true,
        version: 1,
        version_ms: 1,
        edit_time: 1,
        edit_from: "",
        is_trash: false,
        start_time: START,
        end_time: START + 1000,
        duration: 1000,
        timezone: 0,
        zonemins: 0,
        scene: 0,
        filetag_id_list: [],
        serial_number: "SN-1",
        is_trans: false,
        is_summary: false,
    };
}

function installPlaudMock(next: Scenario) {
    scenario = next;
    calls.length = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        const u = new URL(url);

        if (u.pathname === "/user-app/auth/workspace/token/ws_test") {
            return json({ status: 0, data: { workspace_token: "wt-373" } });
        }
        if (u.pathname === "/file/simple/web") {
            const list =
                scenario.legacy === "items" &&
                u.searchParams.get("is_trash") === "0" &&
                u.searchParams.get("skip") === "0"
                    ? [legacyItem()]
                    : [];
            return json({
                status: 0,
                msg: "success",
                data_file_total: list.length,
                data_file_list: list,
            });
        }
        if (u.pathname === "/file/temp-url/legacy1") {
            return json({
                status: 0,
                temp_url: "https://bucket.s3.amazonaws.com/legacy1.mp3?sig=1",
            });
        }
        if (u.pathname === "/file-app/v4/recordings/all") {
            if (scenario.v4 === "realign") return json(REALIGN);
            if (scenario.v4 === "error") {
                return json({ status: -1, msg: "unexpected" });
            }
            return json({
                status: 0,
                data: {
                    items:
                        scenario.v4 === "items"
                            ? [
                                  {
                                      file_id: "f_new373",
                                      name: "2026-12-01 10:30:00",
                                      duration_ms: 1000,
                                      created_at_show_ms: START,
                                      version_ms: 1796117400000,
                                  },
                              ]
                            : [],
                    next_cursor: null,
                },
            });
        }
        if (u.pathname === "/file-app/v4/files/detail/f_new373") {
            return json({
                status: 0,
                data: {
                    meta: {
                        file_id: "f_new373",
                        duration: 1000,
                        start_time: START,
                        serial_number: "SN-4",
                    },
                    objects: [
                        {
                            object_type: "AUDIO_TRANSCODED",
                            content_id: "c_tc",
                            content_url:
                                "https://bucket.s3.amazonaws.com/f_new373.mp3?sig=1",
                            mime_type: "audio/mpeg",
                            object_size: mp3.length,
                        },
                    ],
                },
            });
        }
        if (u.hostname === "bucket.s3.amazonaws.com") {
            return new Response(mp3, { status: 200 });
        }
        return new Response("not found", { status: 404 });
    }) as typeof fetch;
}

const v4ListCalls = () =>
    calls.filter((c) => c.includes("/file-app/v4/recordings/all"));

function stubDb() {
    const chain = (result: unknown[]) => ({
        from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValue(result),
            }),
        }),
    });
    const select = (db.select as Mock).mockReset();
    for (const result of [
        [{ id: "conn-373", userId: USER, bearerToken: "enc-ut" }],
        [{ id: "settings-1" }],
        [{ email: "t@example.com" }],
    ]) {
        select.mockReturnValueOnce(chain(result));
    }
    select.mockImplementation(() => chain([]));

    const inserted: Record<string, unknown>[] = [];
    (db.insert as Mock).mockReset().mockReturnValue({
        values: vi.fn((row: Record<string, unknown>) => {
            inserted.push(row);
            return {
                returning: vi
                    .fn()
                    .mockResolvedValue([{ id: `rec-${inserted.length}` }]),
            };
        }),
    });

    const updates: Record<string, unknown>[] = [];
    (db.update as Mock).mockReset().mockReturnValue({
        set: vi.fn((payload: Record<string, unknown>) => {
            updates.push(payload);
            return { where: vi.fn().mockResolvedValue(undefined) };
        }),
    });
    return { inserted, updates };
}

function useRealClient() {
    (createPlaudClient as Mock).mockImplementation(
        async () => new PlaudClient("ut-373", API, "ws_test"),
    );
}

describe("#373 PlaudClient with an empty legacy list", () => {
    it("switches to the v4 list when the first legacy page is empty and v4 has items", async () => {
        installPlaudMock({ legacy: "empty", v4: "items" });
        const client = new PlaudClient("ut-373", API, "ws_test");

        const page = await client.getRecordings(0, 50, 0);

        expect(client.usingPlaudV4).toBe(true);
        expect(page.data_file_total).toBe(1);
        expect(page.data_file_list.map((r) => r.id)).toEqual(["f_new373"]);
        expect(v4ListCalls()).toHaveLength(1);
    });

    it("keeps the empty legacy result when v4 is empty too, with one probe", async () => {
        installPlaudMock({ legacy: "empty", v4: "empty" });
        const client = new PlaudClient("ut-373", API, "ws_test");

        const first = await client.getRecordings(0, 50, 0);
        const again = await client.getRecordings(0, 50, 0);

        expect(client.usingPlaudV4).toBe(false);
        expect(first.data_file_list).toEqual([]);
        expect(again.data_file_list).toEqual([]);
        expect(v4ListCalls()).toHaveLength(1);
    });

    it("throws an actionable reconnect error when v4 answers re-align version", async () => {
        installPlaudMock({ legacy: "empty", v4: "realign" });
        const client = new PlaudClient("ut-373", API, "ws_test");

        const err = await client.getRecordings(0, 50, 0).catch((e) => e);

        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).code).toBe(ErrorCode.PLAUD_API_ERROR);
        expect((err as AppError).message).toBe(PLAUD_V4_REALIGN_MESSAGE);
        expect((err as AppError).message).toContain("Sign in with Plaud");
        expect(isPlaudV4RealignError(err)).toBe(true);
        expect(client.usingPlaudV4).toBe(false);
    });

    it("keeps the empty legacy result when the v4 probe fails for another reason", async () => {
        installPlaudMock({ legacy: "empty", v4: "error" });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const client = new PlaudClient("ut-373", API, "ws_test");

            const page = await client.getRecordings(0, 50, 0);

            expect(page.data_file_list).toEqual([]);
            expect(client.usingPlaudV4).toBe(false);
            expect(warn).toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it("does not probe v4 when the legacy list has items", async () => {
        installPlaudMock({ legacy: "items", v4: "items" });
        const client = new PlaudClient("ut-373", API, "ws_test");

        const page = await client.getRecordings(0, 50, 0);

        expect(page.data_file_list.map((r) => r.id)).toEqual(["legacy1"]);
        expect(client.usingPlaudV4).toBe(false);
        expect(v4ListCalls()).toHaveLength(0);
    });

    it("does not probe v4 for later pages or the trash", async () => {
        installPlaudMock({ legacy: "empty", v4: "items" });
        const client = new PlaudClient("ut-373", API, "ws_test");

        await client.getRecordings(50, 50, 0);
        await client.getRecordings(0, 50, 1);

        expect(v4ListCalls()).toHaveLength(0);
    });

    it("recognizes the re-align envelope", () => {
        expect(isPlaudV4RealignResponse(REALIGN)).toBe(true);
        expect(
            isPlaudV4RealignResponse({
                status: 1,
                msg: "Please realign version",
            }),
        ).toBe(true);
        expect(isPlaudV4RealignResponse({ status: 0, data: {} })).toBe(false);
    });
});

describe("#373 sync with an empty legacy list", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useRealClient();
    });

    it("imports v4 recordings when the legacy list is empty", async () => {
        installPlaudMock({ legacy: "empty", v4: "items" });
        const { inserted, updates } = stubDb();

        const result = await syncRecordingsForUser(USER);

        expect(result.errors).toEqual([]);
        expect(result.newRecordings).toBe(1);
        expect(inserted).toHaveLength(1);
        expect(inserted[0]).toMatchObject({
            userId: USER,
            plaudFileId: "f_new373",
            deviceSn: "SN-4",
        });
        expect(v4ListCalls()).toHaveLength(1);
        expect(updates.at(-1)).toMatchObject({ invalidatedAt: null });
    });

    it("syncs a library that is empty on both APIs to 0 without an error", async () => {
        installPlaudMock({ legacy: "empty", v4: "empty" });
        const { inserted, updates } = stubDb();

        const result = await syncRecordingsForUser(USER);

        expect(result.errors).toEqual([]);
        expect(result.newRecordings).toBe(0);
        expect(result.needsReconnect).toBeUndefined();
        expect(inserted).toHaveLength(0);
        expect(v4ListCalls()).toHaveLength(1);
        expect(updates.at(-1)).toHaveProperty("lastSync");
    });

    it("fails the sync with the reconnect message on re-align version, without flagging the connection", async () => {
        installPlaudMock({ legacy: "empty", v4: "realign" });
        const { inserted, updates } = stubDb();

        const result = await syncRecordingsForUser(USER);

        expect(result.errors).toEqual([PLAUD_V4_REALIGN_MESSAGE]);
        expect(result.newRecordings).toBe(0);
        expect(result.needsReconnect).toBeUndefined();
        expect(result.skipped).toBeUndefined();
        expect(inserted).toHaveLength(0);
        expect(updates).toHaveLength(0);
        expect(markPlaudConnectionInvalidated).not.toHaveBeenCalled();
    });

    it("syncs a non-empty legacy list without any v4 request", async () => {
        installPlaudMock({ legacy: "items", v4: "realign" });
        const { inserted } = stubDb();

        const result = await syncRecordingsForUser(USER);

        expect(result.errors).toEqual([]);
        expect(result.newRecordings).toBe(1);
        expect(inserted[0]).toMatchObject({ plaudFileId: "legacy1" });
        expect(v4ListCalls()).toHaveLength(0);
        expect(calls.some((c) => c.includes("/file-app/v4/"))).toBe(false);
    });
});
