import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { packFiles } from "../terminal/pack-files.mjs";

test("terminal chunks retain every file without duplicating hot files", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "terminal-packs-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const flat = join(dir, "flat"), packs = join(dir, "packs");
    mkdirSync(flat);
    mkdirSync(packs);
    const files = {
        "redraw.zst": Buffer.from("prompt redraw"),
        "nvim.zst": Buffer.from("hot file"),
        "shared.zst": Buffer.from("shared"),
        "cold.zst": Buffer.alloc(2 * 1024 ** 2 - 1, 0xaa),
        "other.zst": Buffer.from("another cold file"),
    };
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(flat, name), bytes);
    packFiles(flat, packs, [
        { name: "startup", files: ["redraw.zst"] },
        { name: "shell", files: ["redraw.zst"] },
        { name: "nvim", files: ["nvim.zst", "shared.zst"] },
        { name: "tmux", files: ["shared.zst"] },
    ], []);

    const index: Record<string, [string, number, number]> = JSON.parse(readFileSync(join(packs, "index.json"), "utf8"));
    assert.deepEqual(Object.keys(index).sort(), Object.keys(files).sort());
    assert.equal(index["redraw.zst"][0], "startup-0.bin");
    assert.deepEqual(readdirSync(packs).sort(), ["fs-0.bin", "fs-1.bin", "index.json", "nvim-0.bin", "startup-0.bin"]);
    for (const [name, bytes] of Object.entries(files)) {
        const [file, offset, length] = index[name];
        assert.deepEqual(readFileSync(join(packs, file)).subarray(offset, offset + length), bytes);
    }
});
