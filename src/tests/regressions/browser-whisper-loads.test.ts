/**
 * "Transcribe in browser" hung on "Decoding audio…" forever. Transformers.js
 * checks which Node modules exist with `Object.keys(module)` while it loads,
 * and the bundled browser versions were undefined, so the worker crashed.
 */

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import nextConfig from "../../../next.config";

it("stubs every Node module Transformers.js inspects while loading", () => {
    const source = readFileSync(
        "node_modules/@xenova/transformers/src/env.js",
        "utf8",
    );
    const inspected = [...source.matchAll(/!isEmpty\((\w+)\)/g)].map(
        ([, name]) => name,
    );
    const stub = { browser: "./src/lib/transcription/empty-module.ts" };

    expect(inspected).toEqual(["fs", "path"]);
    for (const name of inspected) {
        expect(nextConfig.turbopack?.resolveAlias).toHaveProperty(name, stub);
    }
});
