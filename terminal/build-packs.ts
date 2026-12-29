#!/usr/bin/env node
// DEMO: records which files the VM reads when a visitor tries the shell,
// Neovim and git, and packs each set into one download in
// packs/. Run after build-state.ts, from the same saved machine as a visitor.
// The task after the directory is "record" (writes the packs), "layout" or
// "slots" (check the restored demo). Each restores its own copy of the machine,
// so build.sh runs all three at once. "layout" times how fast the editors quit,
// so it holds that part until the file named after the task exists, which
// build.sh creates once the other two are done with the CPU.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { V86 } from "v86";
import { buildConsole } from "./build-console.ts";
import { packFiles, type Pack } from "./pack-files.ts";
import type { Emulator } from "./v86-internals.ts";
import { firstScreen } from "./first-screen.ts";
import { vmOptions } from "./vm-options.ts";

const dir = process.argv[2] ? resolve(process.argv[2]) + "/" : fileURLToPath(new URL("../public/terminal-assets/", import.meta.url));
const task = process.argv[3] ?? "record";
const quietFile = process.argv[4];
if (!["record", "layout", "slots"].includes(task)) throw new Error(`Unknown task ${task}`);
const assertParked = (slots: string, label: string) => command(
    `(for slot in ${slots}; do test -d "$slot/ready" && read -r pid < "$slot"/session.*/pid && read -rA stat < /proc/$pid/stat && [[ $stat[3] = T ]] || exit 1; done) && printf '%s-%s\\n' ${label} preloaded`,
    // The marker can be printed before the shell is ready for the editor command.
    new RegExp(`${label}-preloaded.*➜`, "s"),
);

// The first redraw and then what a visitor is likely to try. A file goes
// in the first pack that reads it.
const PACKS = [
    {
        name: "startup", run: async () => {
            if (task === "record") {
                // Capture the actual startup layouts before exercising any commands.
                const capture = async (cols: number, rows: number) => {
                    terminal.resize(cols, rows);
                    press("\x01r");
                    await settle(/Welcome to the Neovim Tutorial/);
                    return firstScreen(dir, output, cols, rows);
                };
                const wide = await capture(116, 36);
                const narrow = await capture(40, 30);
                writeFileSync(dir + "tutorial-screen.json", JSON.stringify({ wide, narrow }));
            }
            // Match the browser's first resize and tmux redraw, then exercise
            // shell input without pulling in the files for an external command.
            terminal.resize(160, 40);
            press("\x01r");
            await settle(/Try the dotfiles/);
            if (!screen().includes("Welcome to the Neovim Tutorial")) throw new Error("The restored demo is missing the tutorial pane");
            await command("printf 'shell-%s\\n' ready", /shell-ready/);
        },
    },
    { name: "shell", run: () => command("ls") },
    {
        name: "nvim", run: async () => {
            await assertParked("/tmp/terminal-nvim/1", "editor");
            await nvim("README.md", "README.md", /For my development setup/, () => {
                if (!screen().includes("\uebc8 tmux.conf")) throw new Error("The Neovim file tree is missing the dotfiles icons");
            });
            await command("until [[ -d /tmp/terminal-nvim/1/ready ]]; do sleep 1; done; printf 'refill-%s\\n' ready", /refill-ready/);
            await nvim("nvim/lua/config/remaps.lua", "remaps.lua", /Map <leader> to space/);
        },
    },
    { name: "git", run: () => command("gl", /Public demo dotfiles/) },
    {
        name: "tutor", run: async () => {
            await assertParked("/tmp/vimtutor-preload-1", "tutor");
            await command("vimtutor", /Welcome to the Neovim Tutorial/);
            press(":exe 'edit' stdpath('config')..'/init.lua' | lua assert(vim.fn.getcwd() == vim.env.HOME .. '/dotfiles'); assert(vim.env.XDG_CONFIG_HOME == '/tmp/vimtutor-preload-1'); assert(vim.fn.expand('%:p') == vim.env.XDG_CONFIG_HOME .. '/nvim/init.lua'); vim.fn.mkdir(vim.fn.stdpath('config'), 'p'); vim.fn.writefile({'first lesson'}, vim.fn.expand('%:p')); print('tutor-config-' .. 'isolated')\r");
            await settle(/tutor-config-isolated/);
            press(":q!\r");
            await settle(PROMPT);
            // Depending on whether the slot has refilled, a cold or parked Neovim.
            await command("vimtutor", /Welcome to the Neovim Tutorial/);
            press(":lua assert(vim.env.XDG_CONFIG_HOME:match('^/tmp/tmp%.') or vim.env.XDG_CONFIG_HOME == '/tmp/vimtutor-preload-1'); assert(vim.fn.filereadable(vim.fn.stdpath('config') .. '/init.lua') == 0); print('tutor-config-' .. 'fresh')\r");
            await settle(/tutor-config-fresh/);
            press(":q!\r");
            await settle(PROMPT);
        },
    },
];

const emulator = new V86({
    ...vmOptions(dir),
    initial_state: { url: dir + "state.bin.zst" },
}) as unknown as Emulator;
const terminal = buildConsole(emulator);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The console's output since the last key, without escape sequences
let output = "";
const decoder = new TextDecoder();
emulator.add_listener("virtio-console0-output-bytes", (bytes) => {
    output += decoder.decode(bytes, { stream: true });
});
const screen = () => output.replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b[()][0-9A-Z]|\x1b[=>]/g, "");
const press = (keys: string) => {
    if (process.env.DEBUG) console.log(`--- screen before ${JSON.stringify(keys)}:\n${screen().slice(-600)}`);
    output = "";
    terminal.key(keys);
};

const order: string[] = [];
let lastLoad = Date.now();
// tmux's status bar redraws all the time. Wait for file loads to settle
// and for the expected output, rather than waiting for the screen to go quiet.
const settle = async (until?: RegExp) => {
    const sent = Date.now();
    // Recording must capture late file reads even after the command prints its output.
    const wait = task === "record" || !until ? 6000 : 1500;
    while (Date.now() - sent < 3 * 60 * 1000) {
        await sleep(500);
        const quiet = Date.now() - Math.max(lastLoad, sent);
        if (quiet > wait && (!until || until.test(screen()))) return;
    }
    console.error(`Timed out waiting for ${until}. Recent console output: ${JSON.stringify(screen().slice(-500))}`);
    // Distinguish a stalled console from failed assertions and timing checks.
    // No packs have been published yet. The build can replay the same VM once.
    process.exit(75);
};
// robbyrussell's prompt, back at the shell
const PROMPT = /➜/;
const command = async (line: string, until = PROMPT) => { press(line + "\r"); await settle(until); };
const verifyEditorQuit = async (pane: { id: string }, label: string) => {
    // Zoom so the other panes' prompts cannot satisfy the timing check.
    press(`tmux resize-pane -Z -t ${pane.id} \\; send-keys -t ${pane.id} Escape ":echo 'quit-' . 'ready'" Enter\r`);
    await settle(/quit-ready/);
    const quitStarted = performance.now();
    press("\x1b:wqa\r");
    const promptTimeout = 5000;
    while (!/➜ +dotfiles/.test(screen()) && performance.now() - quitStarted < promptTimeout) await sleep(25);
    const promptMs = Math.round(performance.now() - quitStarted);
    if (promptMs >= promptTimeout) {
        throw new Error(`No ${label} shell prompt within ${promptTimeout} ms of :wqa. Recent console output: ${JSON.stringify(screen().slice(-500))}`);
    }
    await command(`test -n "$ZSH_VERSION" && test "$PWD" = "$HOME/dotfiles" && test "$TMUX_PANE" = ${pane.id} && printf 'editor-%s\\n' quit`, /editor-quit/);
    console.log(`Saving and quitting ${label} with :wqa restored the prompt in ${promptMs} ms (limit ${promptTimeout} ms) and left a working shell in the same tmux pane.`);
    await command("tmux resize-pane -Z");
};
const nvim = async (file: string, name: string, content: RegExp, check = () => {}) => {
    await command(`nvim ${file}`, content);
    check();
    const injection = name.endsWith(".md")
        ? "local fence = string.rep(string.char(96), 3); local buf = vim.api.nvim_create_buf(false, true); vim.api.nvim_buf_set_lines(buf, 0, -1, false, {fence .. 'lua', 'local x = 1', fence}); local parser = vim.treesitter.get_parser(buf, 'markdown'); assert(parser:parse(true) and parser:children().lua); vim.api.nvim_buf_delete(buf, {}); "
        : "";
    press(`\x1b:lua assert(vim.v.servername:match('^/tmp/terminal%-nvim/1/session%.[^/]+/socket$')); assert(vim.fn.getcwd() == vim.env.HOME .. '/dotfiles'); assert(vim.fn.argc() == 1 and vim.fn.fnamemodify(vim.fn.argv(0), ':t') == '${name}'); assert(vim.fn.expand('%:t') == '${name}'); assert(not vim.v.errmsg:find("call method 'range'", 1, true), vim.v.errmsg); assert(vim.treesitter.highlighter.active[vim.api.nvim_get_current_buf()]); assert(vim.treesitter.get_parser():parse(true)); ${injection}print('editor-' .. 'verified')\r`);
    await settle(/editor-verified/);
    await command("\x1b:NvimTreeClose\r:q");
};

emulator.add_listener("emulator-loaded", async () => {
    const { net, virtio_net } = emulator.v86!.cpu.devices;
    if (net || virtio_net || emulator.network_adapter) throw new Error("The terminal VM has an emulated network device or relay");
    const storage = emulator.fs9p.storage;
    storage.uncache = () => {};
    const load = storage.load_from_server.bind(storage);
    storage.load_from_server = (sha256sum, fileSize) => {
        order.push(sha256sum);
        lastLoad = Date.now();
        return load(sha256sum, fileSize);
    };

    if (task === "record") {
        const packs: Pack[] = [];
        for (const pack of PACKS) {
            const start = order.length;
            console.log(`Replaying ${pack.name}`);
            await pack.run();
            packs.push({ name: pack.name, files: order.slice(start) });
        }
        console.log("Vimtutor opened the built-in tutorial with a fresh, isolated config on both launches.");
        emulator.stop();
        mkdirSync(dir + "packs");
        packs.unshift({ name: "prompt", files: JSON.parse(readFileSync(dir + "shell-files.json", "utf8")) });
        packFiles(dir + "flat", dir + "packs", packs, JSON.parse(readFileSync(dir + "fs.json", "utf8")).fsroot);
    } else {
        // Both checks start from the redrawn startup screen, like a visitor.
        await PACKS[0].run();
        await (task === "layout" ? verifyLayout() : verifySlots());
        emulator.stop();
    }
    emulator.destroy();
});

async function verifyLayout() {
    // tmux itself is in the foreground of the shell pane during list-panes.
    const format = "#{pane_id}:#{pane_top}:#{pane_left}:#{pane_height}:#{pane_width}:#{pane_active}:#{?pane_active,,#{pane_current_command}}:#{pane_current_path}";
    // Put the pane rows on one line so tmux can't redraw shared prefixes
    // using cursor movement instead of writing the repeated text.
    const geometry = /geometry-([A-Za-z0-9+/=]+);/;
    await command(
        `test -n "$ZSH_VERSION" && printf 'geometry-%s;\\n' "$(tmux list-panes -F '${format}' | base64 -w0)"`,
        geometry,
    );
    const reported = Buffer.from(screen().match(geometry)![1], "base64").toString();
    const panes = Array.from(reported.matchAll(/^(%\d+):(\d+):(\d+):(\d+):(\d+):([01]):([^:\n]*):([^\n]*)$/gm),
        ([, id, y, x, rows, cols, active, command, cwd]) => ({ id, y: +y, x: +x, rows: +rows, cols: +cols, active: active === "1", command, cwd }));
    // Each editor runs under its pane's shell, which tmux reports as the
    // command; the checks below ask those Neovims for their windows.
    const tutor = panes.find(pane => !pane.x && !pane.y && !pane.active);
    const guide = panes.find(pane => pane.x && !pane.y && !pane.active);
    const shell = panes.find(pane => pane.x && pane.y && pane.active);
    if (panes.length !== 3 || !tutor || !guide || !shell || guide.x !== tutor.cols + 1 || shell.x !== guide.x ||
        tutor.cols <= guide.cols || shell.cols !== guide.cols || shell.y !== guide.rows + 1 ||
        tutor.rows !== guide.rows + shell.rows + 1 || panes.some(pane => pane.cwd !== "/home/visitor/dotfiles")) {
        throw new Error(`Unexpected restored pane layout: ${JSON.stringify(reported)}`);
    }

    await command(`tmux send-keys -t ${tutor.id} ":echo join([&filetype, winnr('$'), g:colors_name, &wrap, &linebreak, synIDattr(synIDtrans(hlID('SignColumn')), 'name'), &ttyfast], '-')" Enter`, /tutor-1-gruvbox-1-1-Normal-0/);
    await command(`tmux send-keys -t ${guide.id} ":echo join([expand('%:t'), &wrap, &linebreak, &number, winnr('$'), g:colors_name, &ttyfast], '-')" Enter`, /test\.md-1-1-0-1-gruvbox-0/);
    await command('test "$(id -un)" = visitor && test "$HOME" = /home/visitor && test -w "$HOME" && printf "guest-%s\\n" visitor', /guest-visitor/);
    await command('test -f test.md && test -z "$(git status --porcelain)" && printf "guide-%s\\n" clean', /guide-clean/);
    await command('test "$LANG" = C.UTF-8 && test "$(git config user.email)" = demo@example.invalid && test "$(git config core.pager)" = cat && printf "guest-%s\\n" ok', /guest-ok/);
    await command('test "$(ls /sys/class/net)" = lo && printf "guest-%s\\n" offline', /guest-offline/);
    await command('nvim --headless "+lua assert(vim.g.colors_name == \'gruvbox\'); print(\'nvim-\' .. vim.g.colors_name)" +qa', /nvim-gruvbox/);
    await command("test \"$(tmux show-options -gv status-interval)\" = 2 && [[ $(tmux show-options -gv status-right) == *%H:%M* && $(tmux show-options -gv 'status-format[0]') == *status-right* ]] && printf 'status-%s\\n' restored", /status-restored/);
    console.log("Demo restored in ~/dotfiles with Neovim's tutorial in the wider left pane, the wrapping guide without a file tree at the top right, and the focused shell below it. Git is clean; the guest has only loopback; Neovim loaded gruvbox.");

    await command("tmux resize-pane -Z");
    terminal.resize(100, 40);
    press("\x01r");
    await settle();
    const zoom = /zoom-[01]:%\d+:\d+/;
    await command("tmux display-message -p 'zoom-#{window_zoomed_flag}:#{pane_id}:#{pane_width}'", zoom);
    const zoomed = screen().match(zoom)![0];
    if (zoomed !== `zoom-1:${shell.id}:100`) throw new Error(`Resize did not preserve the zoomed shell: ${zoomed}`);
    console.log("The shell stayed zoomed across a console resize.");
    await command("tmux resize-pane -Z");

    terminal.resize(50, 40);
    press("\x01r");
    await settle();
    const narrow = /narrow-z1:0:50:50,17,17;/;
    await command(`:echo 'narrow-' . substitute(system("tmux display -p 'z#{window_zoomed_flag}:#{pane_index}:#{pane_width}:'; tmux list-panes -F '#{pane_width}' | paste -sd,"), '\\n', '', 'g') . ';'`, narrow);
    console.log("At 50 columns the tutorial fills the window.");
    // Widening repaints the other panes without waiting for a key.
    terminal.resize(100, 40);
    await settle(/Try the dotfiles/);

    for (const cols of [100, 160]) {
        terminal.resize(cols, 40);
        press("\x01r");
        await settle();
        // A pane redraw can repeat the previous result. Tag each probe so
        // only the new measurement can satisfy it, even in scrollback.
        const widths = new RegExp('widths-' + cols + '-([0-9]+),([0-9]+),([0-9]+);');
        await command(`printf 'widths-%s-%s;\\n' ${cols} "$(tmux list-panes -F '#{pane_width}' | paste -sd,)"`, widths);
        const [left, top, right] = screen().match(widths)!.slice(1).map(Number);
        if (left !== Math.floor(cols * 0.65) || top !== right || left + right + 1 !== cols) {
            throw new Error(`Unexpected pane widths at ${cols} columns: ${left}, ${top}, ${right}`);
        }
        console.log(`At ${cols} columns: tutorial ${left}, guide and shell ${right}.`);
    }
    while (quietFile && !existsSync(quietFile)) await sleep(250);
    await verifyEditorQuit(guide, "test.md");
    await verifyEditorQuit(tutor, "the tutorial");
    await command(`tmux select-pane -t ${shell.id}`);
}

async function verifySlots() {
    await command("until [[ -d /tmp/terminal-nvim/1/ready ]]; do sleep 1; done; printf 'refill-%s\\n' ready", /refill-ready/);
    await command("SHELL=/bin/sh nvim test.md", /Try the dotfiles/);
    await command("\x1b:lua assert(vim.o.shell == '/bin/sh'); assert(not vim.v.servername:match('^/tmp/terminal%-nvim/')); vim.cmd('qa!')");
    await command("test -d /tmp/terminal-nvim/1/ready && printf 'slot-%s\\n' preserved", /slot-preserved/);
    console.log("Neovim honored the shell override without claiming the resident slot.");
    await command("tutor_slot=/tmp/vimtutor-preload-1; until [[ -d \"$tutor_slot/ready\" ]]; do sleep 1; done; printf 'slot-%s\\n' ready", /slot-ready/);
    await command("pane=$(tmux split-window -dP -F '#{pane_id}' -c \"$PWD\" 'exec vimtutor'); until tmux capture-pane -pt \"$pane\" | grep -q 'Welcome to the Neovim Tutorial'; do sleep 1; done; printf 'tutor-pane-%s\\n' attached", /tutor-pane-attached/);
    await command("pid=$(pgrep -f '^/usr/bin/nvim --headless --listen /tmp/vimtutor-preload-1/'); test -n \"$pid\" && test -d /tmp/vimtutor-preload-1/claimed && tmux kill-pane -t \"$pane\" && printf 'tutor-pane-%s\\n' closed", /tutor-pane-closed/);
    await command("until ! kill -0 \"$pid\" 2>/dev/null && [[ -d \"$tutor_slot/ready\" ]]; do sleep 1; done; printf 'tutor-slot-%s\\n' replenished", /tutor-slot-replenished/);
    await command("vimtutor", /Welcome to the Neovim Tutorial/);
    await command(":lua assert(vim.env.XDG_CONFIG_HOME == '/tmp/vimtutor-preload-1'); vim.cmd('qa!')");
    console.log("Closing a Tutor pane stopped its headless editor and the replenished slot opened the tutorial again.");
    await command("pane=$(tmux split-window -dP -F '#{pane_id}' -c \"$PWD\" 'exec nvim'); until tmux capture-pane -pt \"$pane\" | grep -q 'NORMAL'; do sleep 1; done; printf 'editor-pane-%s\\n' attached", /editor-pane-attached/);
    await command("pid=$(pgrep -f '^/usr/bin/nvim --headless --listen /tmp/terminal-nvim/1/session\\.'); test -n \"$pid\" && test -d /tmp/terminal-nvim/1/claimed && tmux kill-pane -t \"$pane\" && printf 'editor-pane-%s\\n' closed", /editor-pane-closed/);
    await command("until ! kill -0 \"$pid\" 2>/dev/null && [[ -d /tmp/terminal-nvim/1/ready ]]; do sleep 1; done; printf 'editor-slot-%s\\n' replenished", /editor-slot-replenished/);
    await nvim("test.md", "test.md", /Try the dotfiles/);
    console.log("Closing a resident Neovim pane stopped its headless editor and the replenished slot opened test.md.");
}

setTimeout(() => {
    console.error(`The ${task} task took over 15 minutes`);
    process.exit(1);
}, 15 * 60 * 1000).unref();
