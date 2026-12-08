#!/usr/bin/env node
// DEMO: records which files the VM reads when a visitor tries the shell,
// Neovim, tmux and git, and packs each set into one download in
// packs/. Run after build-state.mjs, from the same saved machine as a visitor.
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { V86 } from "v86";
import { packFiles } from "./pack-files.mjs";
import { vmOptions } from "./vm-options.ts";

const dir = process.argv[2] ? resolve(process.argv[2]) + "/" : fileURLToPath(new URL("../public/terminal-assets/", import.meta.url));

// The first redraw and then what a visitor is likely to try. A file goes
// in the first pack that reads it.
const PACKS = [
    {
        name: "startup", run: async () => {
            // Match the first resize and prompt redraw, then exercise shell input
            // without pulling in the files for an external command.
            size = [160, 40];
            press("\x0c");
            await command("printf 'shell-%s\\n' ready", /shell-ready/);
        },
    },
    { name: "shell", run: () => command("ls") },
    {
        name: "nvim", run: async () => {
            await nvim("~/dotfiles/README.md");
            await nvim("~/dotfiles/nvim/lua/config/remaps.lua");
        },
    },
    {
        name: "tmux", run: async () => {
            await command("tmux", PROMPT, { drawing: false });
            // The dotfiles' prefix (C-a), then tmux's own prompt
            press("\x01");
            await sleep(1000);
            press(":");
            await sleep(1000);
            await command("kill-server", /exited/, { drawing: false });
        },
    },
    { name: "git", run: () => command("cd ~/dotfiles && gl && cd", /Public demo dotfiles/) },
];

const emulator = new V86({
    ...vmOptions(dir),
    initial_state: { url: dir + "state.bin.zst" },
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
    await command(`nvim -c "lua vim.defer_fn(function() vim.cmd('qa!') end, 2000)" ${file}`);
};

emulator.add_listener("emulator-loaded", async () => {
    const { net, virtio_net } = emulator.v86.cpu.devices;
    if (net || virtio_net || emulator.network_adapter) throw new Error("The terminal VM has an emulated network device or relay");
    const storage = emulator.fs9p.storage;
    storage.uncache = () => {};
    const load = storage.load_from_server.bind(storage);
    storage.load_from_server = (sha256sum, fileSize) => {
        order.push(sha256sum);
        lastLoad = Date.now();
        return load(sha256sum, fileSize);
    };

    const packs = [];
    for (const pack of PACKS) {
        const start = order.length;
        await pack.run();
        packs.push({ name: pack.name, files: order.slice(start) });
    }
    await command('test "$(id -un)" = visitor && test "$HOME" = /home/visitor && test -w "$HOME" && printf "guest-%s\\n" visitor', /guest-visitor/);
    await command('test "$LANG" = C.UTF-8 && test "$(git config user.email)" = demo@example.invalid && test "$(git config core.pager)" = cat && printf "guest-%s\\n" config', /guest-config/);
    await command('test "$(ls /sys/class/net)" = lo && printf "guest-%s\\n" offline', /guest-offline/);
    await command('nvim --headless "+lua assert(vim.g.colors_name == \'gruvbox\'); print(\'nvim-\' .. vim.g.colors_name)" +qa', /nvim-gruvbox/);
    console.log("Guest has only loopback; Neovim loaded the gruvbox configuration");
    emulator.stop();

    mkdirSync(dir + "packs");
    packFiles(dir + "flat", dir + "packs", packs, JSON.parse(readFileSync(dir + "fs.json", "utf8")).fsroot);
    emulator.destroy();
});

setTimeout(() => {
    console.error("Recording took over 15 minutes");
    process.exit(1);
}, 15 * 60 * 1000).unref();
