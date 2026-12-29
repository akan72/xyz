#!/usr/bin/env node
// DEMO: boots the terminal's VM once (in Node) and saves the booted machine to
// state.bin.zst, so a visitor's browser restores it instead of booting.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { V86 } from "v86";
import { buildConsole } from "./build-console.mjs";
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
if (shell) options.cmdline += " xyz_shell=1";
const emulator = new V86(options);
const terminal = buildConsole(emulator);

let output = "";
let phase = "login";
let lastOutput = Date.now();
// During cold boot v86 can stall after opening just one pane. Only retry
// a silent login. Keep the total deadline and every screen assertion.
if (!shell) setInterval(() => {
    if (phase === "login" && Date.now() - lastOutput > 180_000) {
        console.error("Silent tutorial login after", seconds(), "s", JSON.stringify(output.slice(-300)));
        process.exit(75);
    }
}, 10_000).unref();
let deadline;
const decoder = new TextDecoder();
const plain = () => output.replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b[()][0-9A-Z]|\x1b[=>]/g, "");
const setDeadline = (ms) => {
    clearTimeout(deadline);
    deadline = setTimeout(() => {
        console.error(`No prewarmed ${shell ? "shell" : "tutorial"} terminal after ${seconds()} s (phase: ${phase}). Console so far:\n${output}`);
        process.exit(1);
    }, ms).unref();
};
setDeadline(10 * 60 * 1000);

function trim() {
    phase = "trim";
    setDeadline(snapshotDeadline);
    output = "";
    // Stay in zsh so that waiting doesn't fault sleep and its libraries back in.
    terminal.key(" zmodload zsh/zselect && : >/tmp/trim-request && until [[ -f /run/trimmed ]]; do builtin zselect -t 15; done; printf 'snapshot-%s\\n' ready\r");
}

emulator.add_listener("emulator-ready", () => {
    emulator.fs9p.storage.uncache = () => {};
    terminal.resize(100, 32);
});
emulator.add_listener("virtio-console0-output-bytes", async (bytes) => {
    lastOutput = Date.now();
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
        // Keep the focused tmux shell's writes on tmpfs and use ZLE's
        // built-in bracketed paste for input queued during resume.
        if (!shell) {
            terminal.key(" HISTFILE=/tmp/visitor-history; unset MAIL MAILPATH; DISABLE_AUTO_TITLE=true; unsetopt correctall; setopt correct; zle -A .bracketed-paste bracketed-paste\r");
            // No host terminal consumes OSC 7. Avoid two URL-encoding
            // subshells on every prompt. Restore the space after the path
            // that was part of the omitted Git segment of this theme.
            terminal.key(" add-zsh-hook -d precmd omz_termsupport_cwd; PROMPT+=' '\r");
        }
        terminal.key("\x1b[200~ [[ -o histignorespace ]] && printf 'shell-%s\\n' ready\x1b[201~\r");
        return;
    }
    if (phase === "prime") {
        const text = plain();
        const ready = text.indexOf("shell-ready");
        if (ready === -1 || !text.slice(ready + "shell-ready".length).includes("➜")) return;
        if (shell) return trim();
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
        return trim();
    }
    if (phase === "trim" || phase === "warm") {
        // A redraw of the previous prompt can arrive while the command is
        // still being typed. A split marker cannot match the echoed input.
        const text = plain();
        const marker = phase === "trim" ? "snapshot-ready" : "input-warm";
        const ready = text.lastIndexOf(marker);
        if (ready < 0 || !text.slice(ready + marker.length).includes("➜")) return;
        if (phase === "trim") {
            // Fault in the pages needed to resize, redraw, edit and execute.
            // Run tmux again after trim to warm its client and reset the status bar.
            phase = "warm";
            output = "";
            terminal.resize(120, 35);
            const status = shell ? "" : "tmux source-file /usr/local/share/status.tmux && ";
            terminal.key(`\x0c [[ -n $ZSH_VERSION && -f /run/trimmed && $PWD = $HOME/dotfiles ]] && ${status}printf 'input-%s\\n' warm\r`);
            return;
        }
        phase = "clear";
        // The 960 × 550 desktop embed normally fits 116 columns by 36 rows.
        // Restoring at that geometry avoids resizing two live Neovim panes.
        if (shell) terminal.resize(100, 32);
        else {
            terminal.resize(116, 36);
            terminal.key("\x1b[I"); // Save a focused client, like the dedicated page.
        }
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
    // Match repeated pages across the resident editors without requiring
    // a decompression window the size of the whole VM state.
    execFileSync("zstd", ["-19", "--long=25", "-T1", "-f", "-q", "--rm", outputFile]);
    console.log(`Saved ${(state.length / 1e6).toFixed(0)} MB state to ${outputFile}.zst`);
    clearTimeout(deadline);
    emulator.destroy();
});
