#!/usr/bin/env node
// DEMO: boots the terminal's VM once (in Node) and saves the booted machine to
// state.bin.zst, so a visitor's browser restores it instead of booting.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { V86 } from "v86";
import { vmOptions } from "./vm-options.ts";

const dir = process.argv[2] ? resolve(process.argv[2]) + "/" : fileURLToPath(new URL("../public/terminal-assets/", import.meta.url));
const started = Date.now();
const seconds = () => ((Date.now() - started) / 1000).toFixed(1);

const emulator = new V86(vmOptions(dir));

let output = "";
let phase = "login";
const decoder = new TextDecoder();
const encoder = new TextEncoder();
emulator.add_listener("emulator-ready", () => {
    emulator.fs9p.storage.uncache = () => {};
});
function send(text) {
    const queue = emulator.v86.cpu.devices.virtio_console.virtio.queues[0];
    if (!queue.has_request()) {
        setTimeout(send, 10, text);
        return;
    }
    emulator.bus.send("virtio-console0-input-bytes", encoder.encode(text));
}
emulator.add_listener("virtio-console0-output-bytes", async (bytes) => {
    output += decoder.decode(bytes, { stream: true });
    if (phase === "login") {
        if (!output.includes("➜")) return;
        console.log(`Logged in after ${seconds()} s`);
        phase = "prime";
        output = "";
        send(" [[ -o histignorespace ]] && printf 'shell-%s\\n' ready\r");
        return;
    }
    if (phase === "prime") {
        if (!/shell-ready\r\n[\s\S]*➜/.test(output)) return;
        phase = "clear";
        output = "";
        // Zsh drops the leading-space command from history after Space, Enter.
        send(" \r");
        return;
    }
    if (phase !== "clear" || !/\r\n[\s\S]*➜/.test(output)) return;
    phase = "save";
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
    console.error(`No prewarmed shell after ${seconds()} s. Console so far:\n${output}`);
    process.exit(1);
}, 10 * 60 * 1000).unref();
