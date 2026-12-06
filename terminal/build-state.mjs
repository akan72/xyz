#!/usr/bin/env node
// DEMO: boots the terminal's VM once (in Node) and saves the booted machine to
// state.bin.zst, so a visitor's browser restores it instead of booting.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { V86 } from "v86";
import { buildConsole } from "./build-console.mjs";
import { vmOptions } from "./vm-options.ts";

const dir = process.argv[2] ? resolve(process.argv[2]) + "/" : fileURLToPath(new URL("../public/terminal-assets/", import.meta.url));
const started = Date.now();
const seconds = () => ((Date.now() - started) / 1000).toFixed(1);

const emulator = new V86(vmOptions(dir));
const terminal = buildConsole(emulator);

let output = "";
let saving = false;
const decoder = new TextDecoder();
emulator.add_listener("emulator-ready", () => {
    emulator.fs9p.storage.uncache = () => {};
    terminal.resize(100, 32);
});
emulator.add_listener("virtio-console0-output-bytes", async (bytes) => {
    output += decoder.decode(bytes, { stream: true });
    // Wait for the welcome buffer and the right pane's robbyrussell prompt.
    if (saving || !output.includes("Try the dotfiles") || !output.includes("➜")) return;
    saving = true;
    console.log(`Logged in after ${seconds()} s:\n${output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")}`);
    // Let the boot's background work finish before saving
    await new Promise((resolve) => setTimeout(resolve, 5000));
    emulator.stop();
    const state = new Uint8Array(await emulator.save_state());
    writeFileSync(dir + "state.bin", state);
    execFileSync("zstd", ["-19", "-f", "-q", "--rm", dir + "state.bin"]);
    console.log(`Saved ${(state.length / 1e6).toFixed(0)} MB state to ${dir}state.bin.zst`);
    emulator.destroy();
});

setTimeout(() => {
    console.error(`No split demo after ${seconds()} s. Console so far:\n${output}`);
    process.exit(1);
}, 10 * 60 * 1000).unref();
