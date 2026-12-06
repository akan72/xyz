#!/usr/bin/env node
// DEMO: records which files the VM reads when a visitor tries the shell,
// Neovim, tmux and git, and packs each set into one download in
// public/terminal/packs/. v86 fetches a file only when the VM opens it, one
// at a time, so Neovim's first start was about 550 requests in a row. The
// page (site/scripts/terminal.ts) fetches a whole pack the first time the VM
// asks for any file in it. Run after build-state.mjs: it starts from the
// saved machine, the same as a visitor.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { V86 } from "v86";

const dir = fileURLToPath(new URL("../public/terminal/", import.meta.url));

// What a visitor is likely to try, in the order the motd suggests. A file
// goes in the first pack that reads it.
const PACKS = [
    { name: "shell", label: "the shell", run: () => command("ls") },
    {
        name: "nvim", label: "Neovim", run: async () => {
            await nvim("~/dotfiles/README.md");
            await nvim("~/dotfiles/nvim/lua/config/remaps.lua");
        },
    },
    {
        name: "tmux", label: "tmux", run: async () => {
            await command("tmux", PROMPT, { drawing: false });
            // The dotfiles' prefix (C-a), then tmux's own prompt
            press("\x01");
            await sleep(1000);
            press(":");
            await sleep(1000);
            await command("kill-server", /exited/, { drawing: false });
        },
    },
    { name: "git", label: "git", run: () => command("cd ~/dotfiles && gl && cd") },
];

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
    initial_state: { url: dir + "state.bin.zst" },
    autostart: true,
});

// The same input handling as the page: v86 drops console input that arrives
// while the VM has no buffer posted for it
let input = Buffer.alloc(0);
let size = null;
const pump = () => {
    const queues = emulator.v86?.cpu.devices.virtio_console.virtio.queues;
    if (queues) {
        if (size && queues[2].is_configured() && queues[2].has_request()) {
            emulator.bus.send("virtio-console0-resize", [size[1], size[0]]);
            size = null;
        }
        while (input.length && queues[0].has_request()) {
            emulator.bus.send("virtio-console0-input-bytes", new Uint8Array(input.subarray(0, 1024)));
            input = input.subarray(1024);
        }
    }
    if (input.length || size) setTimeout(pump, 10);
};
const type = (text) => { input = Buffer.concat([input, Buffer.from(text)]); pump(); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The console's output since the last key, without escape sequences
let output = "";
let lastActivity = Date.now();
emulator.add_listener("virtio-console0-output-bytes", (bytes) => {
    const text = Buffer.from(bytes).toString();
    output += text;
    lastActivity = Date.now();
    // Answer what Neovim asks the terminal at startup, as the browser's does:
    // the background colour (gruvbox's), and whether it's there at all
    if (text.includes("\x1b]11;?")) type("\x1b]11;rgb:2828/2828/2828\x1b\\");
    if (text.includes("\x1b[5n")) type("\x1b[0n");
});
const screen = () => output.replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b[()][0-9A-Z]|\x1b[=>]/g, "");
const press = (keys) => {
    if (process.env.DEBUG) console.log(`--- screen before ${JSON.stringify(keys)}:\n${screen().slice(-600)}`);
    output = "";
    type(keys);
};

const order = [];
let lastLoad = Date.now();
// Done once the VM has read no new file and drawn nothing for a while (and,
// if given, the screen matches). tmux's status bar redraws all the time, so
// there only files count.
const settle = async (until, { drawing = true } = {}) => {
    const sent = Date.now();
    while (Date.now() - sent < 3 * 60 * 1000) {
        await sleep(500);
        const quiet = Date.now() - Math.max(lastLoad, drawing ? lastActivity : 0, sent);
        if (quiet > 6000 && (!until || until.test(screen()))) return;
    }
    throw new Error(`Stuck after ${JSON.stringify(output.slice(-200))}`);
};
// robbyrussell's prompt, back at the shell
const PROMPT = /➜/;
const command = async (line, until = PROMPT, options) => { press(line + "\r"); await settle(until, options); };
const nvim = async (file) => {
    await command(`nvim ${file}`, /./);
    // Mason's failed installs (no network here) each wait for Enter. Only
    // then: the dotfiles map Enter to add a blank line.
    for (let i = 0; i < 10 && /Press ENTER/.test(screen()); i++) await command("", /./);
    // Then quit. Escape starts a mapping, and the dotfiles map ":q" to
    // ":wqa" (nvim-tree.lua), so wait out 'timeoutlen' (1 s) after each.
    for (const key of ["\x1b", ":"]) {
        press(key);
        await sleep(1500);
    }
    await command("qa!");
};

emulator.add_listener("emulator-ready", async () => {
    const storage = emulator.fs9p.storage;
    storage.uncache = () => {};
    const load = storage.load_from_server.bind(storage);
    storage.load_from_server = (sha256sum, fileSize) => {
        order.push({ sha256sum, fileSize });
        lastLoad = Date.now();
        return load(sha256sum, fileSize);
    };

    // A typical laptop window's size, then the redraw the page asks for
    size = [160, 40];
    press("\x0c");
    await settle(PROMPT);
    order.length = 0;

    const packs = [];
    for (const pack of PACKS) {
        const start = order.length;
        await pack.run();
        packs.push({ ...pack, files: order.slice(start) });
    }
    emulator.stop();

    rmSync(dir + "packs", { recursive: true, force: true });
    mkdirSync(dir + "packs");
    const seen = new Set();
    const index = [];
    for (const pack of packs) {
        const files = pack.files.filter(({ sha256sum }) => !seen.has(sha256sum) && seen.add(sha256sum));
        const parts = files.map(({ sha256sum }) => readFileSync(dir + "flat/" + sha256sum));
        writeFileSync(`${dir}packs/${pack.name}.bin`, Buffer.concat(parts));
        index.push({
            name: pack.name,
            label: pack.label,
            // [file, its size, its length in the pack (compressed)], in the order the VM read them
            files: files.map(({ sha256sum, fileSize }, i) => [sha256sum, fileSize, parts[i].length]),
        });
        const bytes = parts.reduce((total, part) => total + part.length, 0);
        console.log(`${pack.name}: ${files.length} files, ${(bytes / 1e6).toFixed(1)} MB`);
    }
    writeFileSync(dir + "packs/index.json", JSON.stringify(index));
    emulator.destroy();
});

setTimeout(() => {
    console.error("Recording took over 15 minutes");
    process.exit(1);
}, 15 * 60 * 1000).unref();
