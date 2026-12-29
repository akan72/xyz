// Test the compressed shell through v86. No browser or deployment needed.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { V86 } from "v86";
import { buildConsole } from "./build-console.ts";
import type { Emulator } from "./v86-internals.ts";
import { cacheKey, deferInodes, restoreDisk } from "./shell-fs.ts";
import { vmOptions } from "./vm-options.ts";

const dir = resolve(process.argv[2]) + "/";
const vm = new V86({ ...vmOptions(dir, true), initial_state: { url: dir + "shell.bin.zst" } }) as unknown as Emulator;
const tty = buildConsole(vm);
const decoder = new TextDecoder();
let output = "";
let phase = "prompt";
const files = new Set<string>();
const disk = Promise.withResolvers<void>();
const reads = new Map<string, Uint8Array>();
const inodes = readFileSync(dir + "shell-inodes.json", "utf8");
const started = performance.now();
const timer = setTimeout(() => {
    console.error("Shell replay timed out", output.slice(-400));
    process.exit(1);
}, 120_000);
vm.add_listener("emulator-ready", () => {
    deferInodes(vm.fs9p, vm.v86!.cpu.devices.virtio_9p, async () => {
        await disk.promise;
        return JSON.parse(inodes);
    }, error => { console.error(error); process.exit(1); });
});
vm.add_listener("emulator-loaded", () => {
    const { net, virtio_net } = vm.v86!.cpu.devices;
    if (net || virtio_net || vm.network_adapter) throw new Error("Unexpected network device");
    // No fetch, including a background job, may hold up zsh's first command.
    const storage = vm.fs9p.storage;
    const read = storage.read.bind(storage);
    storage.read = async (sha, start, count, size) => {
        const data = await read(sha, start, count, size);
        if (data.length) reads.set(cacheKey(sha, start, count), data.slice());
        return data;
    };
    const load = storage.load_from_server.bind(storage);
    storage.load_from_server = async (sha, size) => {
        await disk.promise;
        files.add(sha);
        return load(sha, size);
    };
    tty.resize(120, 32);
    tty.key("\x0c");
    tty.key("[[ $PWD = $HOME/dotfiles && $USER = visitor && -z $TMUX && -n $ZSH_VERSION && -f /run/trimmed ]] && printf 'prompt-%s\\n' ready\r");
});
vm.add_listener("virtio-console0-output-bytes", async (bytes) => {
    output += decoder.decode(bytes, { stream: true });
    const text = output.replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b[()][0-9A-Z]|\x1b[=>]/g, "");
    if (phase === "prompt" && text.includes("prompt-ready")) {
        phase = "files";
        disk.resolve();
        tty.key(" ls -1 && [[ $(ls /sys/class/net) = lo ]] && command -v tmux && command -v nvim && printf 'offline-%s\\n' verified\r");
        return;
    }
    if (phase !== "files" || !text.includes("offline-verified")) return;
    phase = "done";
    // Compress the inode table and the exact ranges touched by ls together.
    // One JSON line describes the raw bytes that follow, in insertion order.
    const index = Array.from(reads, ([key, bytes]) => [key, bytes.length]);
    const header = Buffer.from(`[${inodes},${JSON.stringify(index)}]\n`);
    const raw = Buffer.concat([header, ...reads.values()]);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(raw.length);
    const compressed = execFileSync("zstd", ["-13", "-q", "-c"], { input: raw, maxBuffer: raw.length });
    const image = Buffer.concat([size, compressed]);
    if (!restoreDisk(vm.fs9p, image).length) throw new Error("Empty shell filesystem");
    writeFileSync(dir + "shell-disk.bin", image);
    // Retain full files in the usual packs for all other ranges.
    writeFileSync(dir + "shell-files.json", JSON.stringify([...files]));
    clearTimeout(timer);
    console.log("Verified offline zsh shell in", Math.round(performance.now() - started), "ms");
    await vm.stop();
    vm.destroy();
});
