#!/usr/bin/env node
// DEMO: boots the terminal's VM once (in Node) and saves the booted machine to
// public/terminal/state.bin.zst, so a visitor's browser restores it instead
// of booting. Run after terminal/build.sh. The settings must match
// site/scripts/terminal.ts, or the saved state won't restore.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { V86 } from "v86";

const dir = fileURLToPath(new URL("../public/terminal/", import.meta.url));
const started = Date.now();
const seconds = () => ((Date.now() - started) / 1000).toFixed(1);

const emulator = new V86({
    wasm_path: dir + "v86.wasm",
    bios: { url: dir + "seabios.bin" },
    vga_bios: { url: dir + "vgabios.bin" },
    memory_size: 512 * 1024 * 1024,
    vga_memory_size: 2 * 1024 * 1024,
    virtio_console: { type: "none" },
    filesystem: { baseurl: dir + "flat/", basefs: dir + "fs.json" },
    bzimage_initrd_from_filesystem: true,
    cmdline: "rw root=host9p rootfstype=9p rootflags=trans=virtio,cache=mmap modules=virtio_pci tsc=reliable quiet",
    autostart: true,
});

let output = "";
let saving = false;
emulator.add_listener("virtio-console0-output-bytes", async (bytes) => {
    output += new TextDecoder().decode(bytes);
    // robbyrussell's prompt, once zsh has loaded the dotfiles
    if (saving || !output.includes("➜")) return;
    saving = true;
    console.log(`Logged in after ${seconds()} s:\n${output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")}`);
    // Let the boot's background work finish before saving
    await new Promise((resolve) => setTimeout(resolve, 5000));
    emulator.stop();
    const state = new Uint8Array(await emulator.save_state());
    writeFileSync(dir + "state.bin", state);
    execFileSync("zstd", ["-19", "-f", "-q", "--rm", dir + "state.bin"]);
    console.log(`Saved ${(state.length / 1e6).toFixed(0)} MB state to public/terminal/state.bin.zst`);
    emulator.destroy();
});

setTimeout(() => {
    console.error(`No prompt after ${seconds()} s. Console so far:\n${output}`);
    process.exit(1);
}, 10 * 60 * 1000).unref();
