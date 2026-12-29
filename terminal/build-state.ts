#!/usr/bin/env node
// Boot a terminal once in Node and save the tutorial or quick-shell VM so
// visitors can restore an existing session.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { V86 } from "v86";
import { buildConsole } from "./build-console.ts";
import type { Emulator } from "./v86-internals.ts";
import { detachInodes } from "./shell-fs.ts";
import { vmOptions } from "./vm-options.ts";

const dir = process.argv[2] ? resolve(process.argv[2]) + "/" : fileURLToPath(new URL("../public/terminal-assets/", import.meta.url));
const started = Date.now();
const seconds = () => ((Date.now() - started) / 1000).toFixed(1);

const shell = process.argv[3] === "--shell";
const outputFile = dir + (shell ? "shell.bin" : "state.bin");
const snapshotDeadline = 2 * 60 * 1000;
const options = vmOptions(dir, shell);
// Only a cold boot needs the PC firmware. Both the browser and CI
// replays resume from RAM and talk to the guest over virtio.
options.bios = { url: fileURLToPath(new URL("./v86-bios/seabios.bin", import.meta.url)) };
options.vga_bios = { url: fileURLToPath(new URL("./v86-bios/vgabios.bin", import.meta.url)) };
options.bzimage = { url: dir + "vmlinuz" };
if (shell) options.cmdline = options.cmdline + " xyz_shell=1";
const emulator = new V86(options) as unknown as Emulator;
const terminal = buildConsole(emulator);

let output = "";
let phase = "login";
let deadline: NodeJS.Timeout | undefined;
const decoder = new TextDecoder();
const plain = () => output.replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b[()][0-9A-Z]|\x1b[=>]/g, "");
const setDeadline = (ms: number) => {
    clearTimeout(deadline);
    deadline = setTimeout(() => {
        console.error(`No prewarmed ${shell ? "shell" : "tutorial"} terminal after ${seconds()} s (phase: ${phase}). Console so far:\n${output}`);
        process.exit(1);
    }, ms).unref();
};
setDeadline(10 * 60 * 1000);

emulator.add_listener("emulator-ready", () => {
    emulator.fs9p.storage.uncache = () => {};
    terminal.resize(100, 32);
});
emulator.add_listener("virtio-console0-output-bytes", async (bytes) => {
    output += decoder.decode(bytes, { stream: true });
    if (phase === "login") {
        // Wait for the tutorial, the guide and the shell's robbyrussell prompt.
        if (!output.includes("➜")) return;
        if (!shell && (!output.includes("Try the dotfiles") || !output.includes("Welcome to the Neovim Tutorial"))) return;
        console.log(`Logged in after ${seconds()} s`);
        // A cold tutorial boot can use most of the login budget. Give the
        // editor preloads their own deadline.
        setDeadline(6 * 60 * 1000);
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
        if (shell) {
            phase = "trim";
            setDeadline(snapshotDeadline);
            output = "";
            // Wait using builtins. Launching sleep here would bring the
            // dynamic linker and its cold pages straight back after trim.
            terminal.key(" zmodload zsh/zselect && : >/tmp/trim-request && until [[ -f /run/trimmed ]]; do builtin zselect -t 15; done; printf 'snapshot-%s\\n' ready\r");
            return;
        }
        phase = "editors";
        output = "";
        terminal.key(" (VIMTUTOR_PRELOAD=1 vimtutor </dev/null >/dev/null 2>&1 & nvim --terminal-preload </dev/null >/dev/null 2>&1 &) && until [[ -d /tmp/vimtutor-preload-1/ready && -d /tmp/terminal-nvim/1/ready ]]; do sleep 1; done; printf 'editors-%s\\n' ready\r");
        return;
    }
    if (phase === "editors") {
        const text = plain();
        const ready = text.indexOf("editors-ready");
        if (ready === -1 || !text.slice(ready + "editors-ready".length).includes("➜")) return;
        console.log(`Preloaded editors after ${seconds()} s`);
        phase = "trim";
        setDeadline(snapshotDeadline);
        output = "";
        terminal.key(" tmux source-file /usr/local/share/status.tmux && printf 'snapshot-%s\\n' ready\r");
        return;
    }
    if (phase === "trim" || phase === "warm") {
        // A redraw of the previous prompt can arrive while the command is
        // still being typed. A split marker cannot match the echoed input.
        const text = plain();
        const marker = phase === "trim" ? "snapshot-ready" : "input-warm";
        const ready = text.lastIndexOf(marker);
        if (ready < 0 || !text.slice(ready + marker.length).includes("➜")) return;
        if (shell && phase === "trim") {
            // Fault in the pages needed to resize, redraw, edit and run
            // a command. The replay will block disk reads to verify this.
            phase = "warm";
            output = "";
            terminal.resize(120, 35);
            terminal.key("\x0c [[ -n $ZSH_VERSION && -f /run/trimmed && $PWD = $HOME/dotfiles ]] && printf 'input-%s\\n' warm\r");
            return;
        }
        phase = "clear";
        if (shell) terminal.resize(100, 32);
        output = "";
        // Clear the priming output and drop the leading-space command from zsh history.
        terminal.key("\x0c");
        return;
    }
    if (phase !== "clear" || !plain().includes("➜")) return;
    phase = "save";
    // Let the boot's background work finish before saving
    await new Promise((resolve) => setTimeout(resolve, 5000));
    await emulator.stop();
    if (shell) writeFileSync(dir + "shell-inodes.json", detachInodes(emulator.fs9p));
    const state = new Uint8Array(await emulator.save_state());
    writeFileSync(outputFile, state);
    // Keep the shell compression single-threaded alongside the tutorial build.
    const compression = shell ? ["-19", "-T1"] : ["-19", "-T0", "-B32MiB"];
    execFileSync("zstd", [...compression, "--long=25", "-f", "-q", "--rm", outputFile]);
    console.log(`Saved ${(state.length / 1e6).toFixed(0)} MB state to ${outputFile}.zst`);
    clearTimeout(deadline);
    emulator.destroy();
});
