import { describe, expect, it } from "vitest";
import { transcriptionLengthRefusal } from "@/lib/transcription/length-guard";

const HOUR = 3_600_000;
const MIB = 1024 * 1024;

describe("transcriptionLengthRefusal", () => {
    it("allows anything when both limits are 0", () => {
        expect(
            transcriptionLengthRefusal(
                { duration: 20 * HOUR, filesize: 900 * MIB },
                { maxHours: 0, maxFileMb: 0 },
            ),
        ).toBeNull();
    });
    it("refuses a recording over the hour limit", () => {
        expect(
            transcriptionLengthRefusal(
                { duration: 9.2 * HOUR, filesize: 10 * MIB },
                { maxHours: 5, maxFileMb: 0 },
            ),
        ).toContain("9.2 hours");
    });
    it("refuses a recording over the size limit", () => {
        expect(
            transcriptionLengthRefusal(
                { duration: HOUR, filesize: 504 * MIB },
                { maxHours: 5, maxFileMb: 300 },
            ),
        ).toContain("504 MiB");
    });
    it("allows a recording within both limits", () => {
        expect(
            transcriptionLengthRefusal(
                { duration: 3.9 * HOUR, filesize: 212 * MIB },
                { maxHours: 5, maxFileMb: 300 },
            ),
        ).toBeNull();
    });
});
