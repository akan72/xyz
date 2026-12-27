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
let phase = "login";
const decoder = new TextDecoder();
const plain = () => output.replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b[()][0-9A-Z]|\x1b[=>]/g, "");
emulator.add_listener("emulator-ready", () => {
    emulator.fs9p.storage.uncache = () => {};
    terminal.resize(100, 32);
});
emulator.add_listener("virtio-console0-output-bytes", async (bytes) => {
    output += decoder.decode(bytes, { stream: true });
    if (phase === "login") {
        // Wait for the tutorial, the guide and the shell's robbyrussell prompt.
        if (!output.includes("Try the dotfiles") || !output.includes("Welcome to the Neovim Tutorial") || !output.includes("➜")) return;
        console.log(`Logged in after ${seconds()} s`);
        phase = "prime";
        output = "";
        // Prime zsh's lazy bracketed-paste widget as well as command execution.
        terminal.key("\x1b[200~ [[ -o histignorespace ]] && printf 'shell-%s\\n' ready\x1b[201~\r");
        return;
    }
    if (phase === "prime") {
        const text = plain();
        const ready = text.indexOf("shell-ready");
        if (ready === -1 || !text.slice(ready + "shell-ready".length).includes("➜")) return;
        phase = "editors";
        output = "";
        terminal.key(" (VIMTUTOR_PRELOAD=1 vimtutor </dev/null >/dev/null 2>&1 & nvim --terminal-preload </dev/null >/dev/null 2>&1 &) && until [[ -d /tmp/vimtutor-preload-1/ready && -d /tmp/terminal-nvim/1/ready ]]; do sleep 1; done; printf 'editors-%s\\n' ready\r");
        return;
    }
    if (phase === "editors") {
        const text = plain();
        const ready = text.indexOf("editors-ready");
        if (ready === -1 || !text.slice(ready + "editors-ready".length).includes("➜")) return;
        phase = "clear";
        output = "";
        // Clear the priming output and drop the leading-space command from zsh history.
        terminal.key(" tmux source-file /usr/local/share/status.tmux && clear\r");
        return;
    }
    if (phase !== "clear" || !plain().includes("➜")) return;
    phase = "save";
    // Let the boot's background work finish before saving
    await new Promise((resolve) => setTimeout(resolve, 5000));
    emulator.stop();
    const state = new Uint8Array(await emulator.save_state());
    writeFileSync(dir + "state.bin", state);
    // Match repeated pages across the resident editors without requiring
    // a decompression window the size of the whole VM state.
    execFileSync("zstd", ["-19", "--long=25", "-T1", "-f", "-q", "--rm", dir + "state.bin"]);
    console.log(`Saved ${(state.length / 1e6).toFixed(0)} MB state to ${dir}state.bin.zst`);
    emulator.destroy();
});

setTimeout(() => {
    console.error(`No prewarmed split demo after ${seconds()} s. Console so far:\n${output}`);
    process.exit(1);
}, 10 * 60 * 1000).unref();
