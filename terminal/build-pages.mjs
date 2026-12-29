// Profile a disposable copy. Publish the original paused machine, including
// every nonzero page, with the startup working set in the initial download.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { V86 } from "v86";
import { buildConsole } from "./build-console.mjs";
import { pageSize, snapshotMemory } from "./pages.ts";
import { deferInodes, detachInodes, restoreDisk } from "./shell-fs.ts";
import { resumeConsole, startupKeys } from "./tutorial.ts";
import { vmOptions } from "./vm-options.ts";

const dir = resolve(process.argv[2]) + "/";
const read = name => readFileSync(dir + name);
const write = (name, bytes) => writeFileSync(dir + name, bytes);
const module = new WebAssembly.Module(read("v86.wasm"));
const fail = error => { console.error(error); process.exit(1); };
const timer = setTimeout(() => fail("Tutorial paging replay timed out"), 180_000);
const compress = (input, level = 7) => execFileSync("zstd", ["-q", "-c", "-" + level], { input, maxBuffer: 32 << 20 });
function sized(size, bytes) {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(size);
    return Buffer.concat([header, bytes]);
}

async function machine(stopped = false) {
    const memory = snapshotMemory(module);
    const vm = new V86({
        ...vmOptions(dir), autostart: false, filesystem: { baseurl: dir + "flat/" },
        wasm_fn: imports => {
            // The re-packer never runs the CPU. Do not advance its saved
            // timestamp counter by the time taken scanning and compressing RAM.
            if (stopped) imports.env.microtick = () => 0;
            return memory.instantiate(imports);
        },
    });
    await new Promise(resolve => vm.add_listener("emulator-loaded", resolve));
    return { vm, memory, cpu: vm.v86.cpu, tty: buildConsole(vm) };
}

// Stop at the first transmit notification of a full tmux refresh. The first
// buffer is still in the Linux ring. Acknowledging it after resume lets the
// real client finish the write without recomputing the entire screen.
async function checkpoint() {
    const { vm, cpu, tty } = await machine();
    await vm.restore_state(read("state.bin.zst").buffer);
    const queue = cpu.devices.virtio_console.virtio.queues[1];
    const available = queue.has_request.bind(queue);
    const pending = Promise.withResolvers();
    queue.has_request = () => {
        if (available()) pending.resolve();
        return false;
    };
    tty.key("\x01r");
    await vm.run();
    await pending.promise;
    await vm.stop();
    const state = await vm.save_state();
    vm.destroy();
    return state;
}

const hot = new Set();
const warm = new Set();
const desktop = new Set();
const resize = new Set();
const narrow = new Set();
const listing = new Set();
async function replay(state, mode) {
    const { vm, memory, cpu, tty } = await machine();
    const verify = mode === "verify";
    const { virtio_console: device, virtio_9p: disk } = cpu.devices;
    let output = "";
    const decoder = new TextDecoder();
    const receive = bytes => { output += decoder.decode(bytes, { stream: true }); };
    vm.add_listener("virtio-console0-output-bytes", receive);
    const misses = [];
    let usedDisk = false;
    if (verify) {
        deferInodes(vm.fs9p, disk, async saved => {
            usedDisk = true;
            return restoreDisk(vm.fs9p, read("tutorial-disk.bin"), saved);
        }, fail);
        state = memory.restore(cpu, state, vm.fs9p.storage.zstd_decompress, id => {
            misses.push(id);
            return read("pages/" + id + ".bin");
        });
    }
    await vm.restore_state(state);
    const wait = async text => {
        for (let i = 0; i < 600; i++) {
            if (text instanceof RegExp ? text.test(output) : output.includes(text)) return;
            await sleep(50);
        }
        throw new Error("Missing " + text + " from " + mode + " replay: " + JSON.stringify(output.slice(-240)));
    };
    let pages = hot;
    if (!verify) memory.trace(cpu, page => pages.add(page));
    resumeConsole(device, receive);
    // Trace real first visits to Vim independently. Keep pages for the
    // initial phone resize together, ahead of the subsequent editor input.
    if (mode === "tutor" || mode === "phone") {
        if (mode === "phone") {
            pages = resize;
            tty.resize(40, 30);
            await vm.run();
            await wait("0:dotfiles*Z");
            pages = narrow;
        } else {
            pages = desktop;
            tty.key("\x01h");
            await vm.run();
        }
        tty.key(":echo 'pane-' . &filetype\r");
        await wait("pane-tutor");
        await sleep(150);
        await vm.stop();
        vm.destroy();
        return;
    }
    const line = mode === "keys" ? "print $OSTYPE $TMUX_PANE\r" : "printf 'console-%s\\n' ready\r";
    if (mode === "keys") {
        for (const key of line) tty.key(key);
    } else if (mode !== "typing" && mode !== "bursts") {
        tty.key(startupKeys(line));
    }
    await vm.run();
    // Exercise both normal keypresses and short ZLE bursts after the first
    // live redraw. The two paths use different terminal buffers.
    if (mode === "bursts") {
        await sleep(150);
        tty.key(line[0]);
        for (let i = 1; i < line.length; i += 4) {
            await sleep(64);
            tty.key(startupKeys(line.slice(i, i + 4)));
        }
    } else if (mode === "typing") {
        await sleep(180);
        for (const key of line) {
            await sleep(16);
            tty.key(key);
        }
    }
    // Cover the next usable prompt too, even if zsh returns the result
    // before it finishes updating its line editor.
    await wait(mode === "keys" ? /linux[-\w]* %\d+.*➜/s : /console-ready.*➜/s);
    await wait("Welcome to the Neovim Tutorial");
    await wait("Try the dotfiles");
    if (verify) {
        console.log("Paged tmux command verified. RAM packs:", misses.slice(), "9p:", usedDisk);
        // Exercise the deferred filesystem, kernel, tmux, and actual Tutor.
        tty.key("test -n \"$ZSH_VERSION\" && test -f test.md && tmux send-keys -t :.0 \":echo 'live-' . &filetype\" Enter\r");
        await wait("live-tutor");
        console.log("Live Tutor replied through the restored filesystem and RAM packs");
        if (!misses.length || !usedDisk) throw new Error("Paging replay did not exercise deferred resources");
    } else {
        await sleep(mode === "bursts" ? 450 : 100);
        pages = warm;
        // Include delayed clock and prompt work in the next, small pack.
        if (mode === "keys") await sleep(5500);
        if (mode === "typing") {
            pages = listing;
            tty.key("ls -1 && printf 'listed-%s\\n' files\r");
            await wait("listed-files");
            await sleep(250);
        }
    }
    await vm.stop();
    vm.destroy();
}

async function pack(state) {
    const { vm, cpu } = await machine(true);
    await vm.restore_state(state);
    const rows = detachInodes(vm.fs9p);
    const disk = vm.fs9p.get_state();
    const dirty = disk[2];
    disk[2] = [];
    const files = dirty.map(([id, data]) => [id, data.length]);
    const line = Buffer.from(`[${rows},[],${JSON.stringify(files)}]\n`);
    const raw = Buffer.concat([line, ...dirty.map(([, data]) => data)]);
    write("tutorial-disk.bin", sized(raw.length, compress(raw, 13)));

    const ram = cpu.mem8;
    const map = new Uint8Array(ram.length / pageSize);
    const order = JSON.parse(read("../page-order.json"));
    // Pack in first-touch order, with physical-address order within a
    // pack. Bound the cost of a stray fault in a large editor working set.
    // Pages allocated by multiple traces belong only to the first one.
    let group = 0;
    function assign(pages, limit) {
        let count = 0;
        for (const page of pages) {
            if (page < 256 || map[page] || hot.has(page) || cpu.is_memory_zeroed(page * pageSize, pageSize)) continue;
            if (count % limit === 0) {
                group++;
                if (group > 255) throw new Error("Too many RAM packs");
            }
            map[page] = group;
            count++;
        }
    }
    for (const pages of [warm, desktop, resize, narrow, listing]) assign(pages, 256);
    assign(order, 512);
    assign(map.keys(), 512);
    mkdirSync(dir + "pages");
    for (let id = 1; id <= group; id++) {
        const pages = [];
        for (let p = 0; p < map.length; p++) {
            if (map[p] !== id) continue;
            const bytes = ram.subarray(p * pageSize, (p + 1) * pageSize);
            pages.push(bytes.slice());
            bytes.fill(0);
        }
        if (pages.length) write("pages/" + id + ".bin", compress(Buffer.concat(pages)));
    }
    // v86 omits the now-empty pages and retains its normal state format.
    const compact = compress(new Uint8Array(await vm.save_state()), 17);
    const table = compress(map);
    write("state.bin.zst", sized(table.length, Buffer.concat([table, compact])));
    console.log("Tutorial:", hot.size, "startup pages,", compact.length, "compressed bytes,", group, "RAM groups");
    vm.destroy();
}

const original = await checkpoint();
await replay(original, "keys");
await replay(original, "batch");
await replay(original, "typing");
await replay(original, "bursts");
await replay(original, "tutor");
await replay(original, "phone");
await pack(original);
await replay(read("state.bin.zst").buffer, "verify");
clearTimeout(timer);
