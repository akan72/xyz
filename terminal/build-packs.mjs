#!/usr/bin/env node
// DEMO: records which files the VM reads when a visitor tries the shell,
// Neovim and git, and packs each set into one download in
// packs/. Run after build-state.mjs, from the same saved machine as a visitor.
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { V86 } from "v86";
import { buildConsole } from "./build-console.mjs";
import { packFiles } from "./pack-files.mjs";
import { vmOptions } from "./vm-options.ts";

const dir = process.argv[2] ? resolve(process.argv[2]) + "/" : fileURLToPath(new URL("../public/terminal-assets/", import.meta.url));

// The first redraw and then what a visitor is likely to try. A file goes
// in the first pack that reads it.
const PACKS = [
    {
        name: "startup", run: async () => {
            // Match the browser's first resize and tmux redraw, then exercise
            // shell input without pulling in the files for an external command.
            terminal.resize(160, 40);
            press("\x01r");
            await settle(/Try the dotfiles/);
            await command("printf 'shell-%s\\n' ready", /shell-ready/);
        },
    },
    { name: "shell", run: () => command("ls") },
    {
        name: "nvim", run: async () => {
            await nvim("~/dotfiles/README.md", "README.md", /For my development setup/);
            await command("until [[ -d /tmp/terminal-nvim/1/ready ]]; do sleep 1; done; printf 'refill-%s\\n' ready", /refill-ready/);
            await nvim("~/dotfiles/nvim/lua/config/remaps.lua", "remaps.lua", /Map <leader> to space/);
        },
    },
    { name: "git", run: () => command("cd ~/dotfiles && gl && cd", /Public demo dotfiles/) },
];

const emulator = new V86({
    ...vmOptions(dir),
    initial_state: { url: dir + "state.bin.zst" },
});
const terminal = buildConsole(emulator);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The console's output since the last key, without escape sequences
let output = "";
const decoder = new TextDecoder();
emulator.add_listener("virtio-console0-output-bytes", (bytes) => {
    output += decoder.decode(bytes, { stream: true });
});
const screen = () => output.replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b[()][0-9A-Z]|\x1b[=>]/g, "");
const press = (keys) => {
    if (process.env.DEBUG) console.log(`--- screen before ${JSON.stringify(keys)}:\n${screen().slice(-600)}`);
    output = "";
    terminal.key(keys);
};

const order = [];
let lastLoad = Date.now();
// tmux's status bar redraws all the time. Wait for file loads to settle
// and for the expected output, rather than waiting for the screen to go quiet.
const settle = async (until) => {
    const sent = Date.now();
    while (Date.now() - sent < 3 * 60 * 1000) {
        await sleep(500);
        const quiet = Date.now() - Math.max(lastLoad, sent);
        if (quiet > 6000 && (!until || until.test(screen()))) return;
    }
    throw new Error(`Timed out waiting for ${until}. Recent console output: ${JSON.stringify(screen().slice(-500))}`);
};
// robbyrussell's prompt, back at the shell
const PROMPT = /➜/;
const command = async (line, until = PROMPT) => { press(line + "\r"); await settle(until); };
const nvim = async (file, name, content) => {
    await command(`nvim ${file}`, content);
    const injection = name.endsWith(".md")
        ? "local fence = string.rep(string.char(96), 3); local buf = vim.api.nvim_create_buf(false, true); vim.api.nvim_buf_set_lines(buf, 0, -1, false, {fence .. 'lua', 'local x = 1', fence}); local parser = vim.treesitter.get_parser(buf, 'markdown'); assert(parser:parse(true) and parser:children().lua); vim.api.nvim_buf_delete(buf, {}); "
        : "";
    press(`\x1b:lua assert(vim.v.servername == '/tmp/terminal-nvim/1/socket'); assert(vim.fn.getcwd() == vim.env.HOME); assert(vim.fn.argc() == 1 and vim.fn.fnamemodify(vim.fn.argv(0), ':t') == '${name}'); assert(vim.fn.expand('%:t') == '${name}'); assert(not vim.v.errmsg:find("call method 'range'", 1, true), vim.v.errmsg); assert(vim.treesitter.highlighter.active[vim.api.nvim_get_current_buf()]); assert(vim.treesitter.get_parser():parse(true)); ${injection}print('editor-' .. 'verified')\r`);
    await settle(/editor-verified/);
    await command("\x1b:NvimTreeClose\r:q");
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

    // tmux itself is in the foreground of the shell pane during list-panes.
    const format = "#{pane_top}:#{pane_left}:#{pane_height}:#{pane_active}:#{?pane_active,,#{pane_current_command}}";
    // Put the pane rows on one line so tmux can't redraw shared prefixes
    // using cursor movement instead of writing the repeated text.
    const geometry = /geometry-([A-Za-z0-9+/=]+);/;
    await command(
        `test -n "$ZSH_VERSION" && printf 'geometry-%s;\\n' "$(tmux list-panes -F '${format}' | base64 -w0)"`,
        geometry,
    );
    const reported = Buffer.from(screen().match(geometry)[1], "base64").toString();
    const panes = Array.from(reported.matchAll(/^(\d+):(\d+):(\d+):([01]):([^\n]*)$/gm),
        ([, y, x, rows, active, command]) => ({ y: +y, x: +x, rows: +rows, active: active === "1", command }));
    const guide = panes.find(pane => !pane.x && !pane.y && !pane.active && pane.command === "nvim");
    const upper = panes.find(pane => pane.x && !pane.y && pane.active);
    const lower = panes.find(pane => pane.x && pane.y && !pane.active && pane.command === "zsh");
    if (panes.length !== 3 || !guide || !upper || !lower || upper.x !== lower.x ||
        lower.y !== upper.rows + 1 || guide.rows !== upper.rows + lower.rows + 1 ||
        Math.abs(upper.rows - lower.rows) > 1) {
        throw new Error(`Unexpected restored pane layout: ${JSON.stringify(reported)}`);
    }

    await command('test "$(id -un)" = visitor && test "$HOME" = /home/visitor && test -w "$HOME" && printf "guest-%s\\n" visitor', /guest-visitor/);
    await command('test "$LANG" = C.UTF-8 && test "$(git config user.email)" = demo@example.invalid && test "$(git config core.pager)" = cat && printf "guest-%s\\n" ok', /guest-ok/);
    await command('test "$(ls /sys/class/net)" = lo && printf "guest-%s\\n" offline', /guest-offline/);
    await command('nvim --headless "+lua assert(vim.g.colors_name == \'gruvbox\'); print(\'nvim-\' .. vim.g.colors_name)" +qa', /nvim-gruvbox/);
    await command("until [[ -d /tmp/terminal-nvim/1/ready ]]; do sleep 1; done; printf 'refill-%s\\n' ready", /refill-ready/);
    await command("SHELL=/bin/sh nvim ~/test.md", /Try the dotfiles/);
    await command("\x1b:lua assert(vim.o.shell == '/bin/sh'); assert(vim.v.servername ~= '/tmp/terminal-nvim/1/socket'); vim.cmd('qa!')");
    await command("test -d /tmp/terminal-nvim/1/ready && printf 'slot-%s\\n' preserved", /slot-preserved/);
    console.log("Neovim honored the shell override without claiming the resident slot.");
    console.log("Demo restored with full-height Neovim on the left and two equal-height shells on the right, with the upper shell focused. Guest has only loopback; Neovim loaded gruvbox.");
    emulator.stop();

    mkdirSync(dir + "packs");
    packFiles(dir + "flat", dir + "packs", packs, JSON.parse(readFileSync(dir + "fs.json", "utf8")).fsroot);
    emulator.destroy();
});

setTimeout(() => {
    console.error("Recording took over 15 minutes");
    process.exit(1);
}, 15 * 60 * 1000).unref();
