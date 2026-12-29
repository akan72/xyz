import { type GuestMemory, trackAllocation } from "./terminal-memory.ts";
import { snapshotMemory, type PageCPU } from "../../terminal/pages.ts";
import { initialPrompt } from "./terminal-input.ts";
import { type ConsoleDevice, resumeConsole } from "../../terminal/tutorial.ts";
import { V86 } from "v86";
import { deferInodes, restoreDisk, type DiskDevice, type ShellDisk } from "../../terminal/shell-fs.ts";
import { vmOptions } from "../../terminal/vm-options.ts";
import { type PackIndex, createPackLoader, fetchAsset, fetchBuffer, versionedAsset } from "./terminal-assets.ts";

export type Prepare = {
    type: "prepare";
    wasm: WebAssembly.Module;
    files: string;
    version: string;
    shell: boolean;
    promptFiles: PackIndex;
};
export type Request = Prepare | { type: "restore"; state: ArrayBuffer; cols: number; rows: number }
    | { type: "resize"; cols: number; rows: number } | { type: "key"; text: string };

function failed(error: unknown) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
}

// Queue input behind the restore, even if the user types into the frame early.
type Machine = Awaited<ReturnType<typeof prepare>>;
let release: (machine: Machine) => void;
const running = new Promise<Machine>(resolve => { release = resolve; });
let prepared: Promise<Machine>;
let early: string | undefined = "";
self.onmessage = async ({ data }: MessageEvent<Request>) => {
    try {
        if (data.type === "prepare") {
            prepared = prepare(data);
            await prepared;
        } else if (data.type === "restore") {
            const vm = await prepared;
            await vm.restore(data.state, data.cols, data.rows);
            release(vm);
        } else if (data.type === "key" && early !== undefined) {
            early += data.text;
        } else {
            const vm = await running;
            if (data.type === "resize") vm.resize(data.cols, data.rows);
            else vm.send(data.text);
        }
    } catch (error) {
        failed(error);
    }
};

// Instantiate the CPU and allocate RAM while the parent downloads the snapshot.
// Only the sandbox draws the terminal. The VM thread never touches the DOM.
async function prepare({ files, shell, version, wasm, promptFiles }: Prepare) {
    const memory = snapshotMemory(wasm);
    const allocation = trackAllocation(memory.instantiate);
    const emulator = new V86({
        ...vmOptions(files, shell),
        wasm_fn: allocation.wasm,
        filesystem: { baseurl: files + "packs/" },
        autostart: false,
    });
    await new Promise<void>(resolve => emulator.add_listener("emulator-loaded", () => resolve()));
    const { fs9p } = emulator as unknown as { fs9p: ShellDisk & { storage: FileStorage } };
    loadPacks(fs9p.storage, files + "packs/", version, promptFiles);
    emulator.add_listener("virtio-console0-output-bytes", (bytes: Uint8Array) => self.postMessage({ bytes }));

    // v86's virtio console drops input, and resizes, that arrive while the
    // VM has no buffer posted for them ("TODO: Buffer" in its source), so
    // fast typing and pastes lost characters. Hold them here until the VM
    // is ready for each. The bus and queues aren't in v86's types.
    const internals = emulator as unknown as {
        bus: { send(event: string, data: unknown): void };
        v86: { cpu: GuestMemory & PageCPU & { devices: { virtio_9p: DiskDevice; virtio_console: ConsoleDevice } } };
    };
    {
        const url = versionedAsset(files + (shell ? "shell-disk.bin" : "tutorial-disk.bin"), version);
        deferInodes(fs9p, internals.v86.cpu.devices.virtio_9p, async state => {
            const bytes = await fetchBuffer(url, { credentials: "omit" });
            return restoreDisk(fs9p, new Uint8Array(bytes), state);
        }, failed);
    }
    const restoreMemory = allocation.prepare(internals.v86.cpu);
    const { bus } = internals;
    const encoder = new TextEncoder();
    let input = new Uint8Array(0);
    let size: [number, number] | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pump = () => {
        clearTimeout(timer);
        const queues = internals.v86.cpu.devices.virtio_console.virtio.queues;
        if (size && queues[2].is_configured() && queues[2].has_request()) {
            // v86 writes the two numbers in the order Linux reads as
            // rows, then columns, so they go in swapped
            bus.send("virtio-console0-resize", [size[1], size[0]]);
            size = null;
        }
        // Each buffer the VM posts is at least a page, so 1 KB always fits
        while (input.length && queues[0].has_request()) {
            bus.send("virtio-console0-input-bytes", input.slice(0, 1024));
            input = input.slice(1024);
        }
        if (input.length || size) timer = setTimeout(pump, 10);
    };
    const send = (text: string) => {
        const bytes = encoder.encode(text);
        const joined = new Uint8Array(input.length + bytes.length);
        joined.set(input);
        joined.set(bytes, input.length);
        input = joined;
        pump();
    };
    let prompt: ReturnType<typeof initialPrompt> | undefined;
    function resize(cols: number, rows: number) {
        prompt?.stop();
        size = [cols, rows];
        pump();
    }
    async function restore(state: ArrayBuffer, cols: number, rows: number) {
        if (!shell) {
            state = memory.restore(internals.v86.cpu, state, fs9p.storage.zstd_decompress, id => {
                // The guest must see the saved bytes before this instruction
                // completes. Only this dedicated worker waits on a miss.
                const url = versionedAsset(files + "pages/" + id + ".bin", version);
                const xhr = new XMLHttpRequest();
                xhr.open("GET", url, false);
                xhr.responseType = "arraybuffer";
                xhr.send();
                if (xhr.status !== 200 || !xhr.response?.byteLength) throw new Error("Cannot load tutorial memory " + id);
                return new Uint8Array(xhr.response);
            });
        }
        await restoreMemory(() => emulator.restore_state(state));
        const keys = early ?? "";
        early = undefined;
        if (shell) {
            resize(cols, rows);
            send("\x0c" + keys);
        } else {
            resumeConsole(internals.v86.cpu.devices.virtio_console, bytes => self.postMessage({ bytes, pending: true }));
            if (cols !== 116 || rows !== 36) resize(cols, rows);
            if (cols >= 80) prompt = initialPrompt(send, keys);
            else if (keys) send(keys);
        }
        await emulator.run();
    }
    return { restore, resize, send: (text: string) => (prompt ? prompt.key(text) : send(text)) };
}

// v86's 9p storage looks up a complete file on a cache miss. The asset
// chunks contain independently zstd-compressed files; inflate only the one it needs.
type FileStorage = {
    load_from_server(sha: string, size: number): Promise<Uint8Array>;
    cache(sha: string, data: Uint8Array): Promise<void>;
    uncache(sha: string): void;
    zstd_decompress(size: number, compressed: Uint8Array): ArrayBuffer;
};

// Most commands in the initial shell run entirely from restored RAM. Do not
// block them on the index of every file in the guest.
function loadPacks(storage: FileStorage, url: string, version: string, promptFiles: PackIndex) {
    const load = createPackLoader(url, version);
    let index: Promise<PackIndex> | undefined;
    const allFiles = () => index ??= fetchAsset(versionedAsset(url + "index.json", version))
        .then(response => response.json() as Promise<PackIndex>);
    // Keep files the VM has read even after close; the chunk cache stays bounded.
    storage.uncache = () => {};
    storage.load_from_server = async (sha, size) => {
        try {
            const [pack, offset, length] = promptFiles[sha] ?? (await allFiles())[sha];
            const bytes = (await load(pack)).subarray(offset, offset + length);
            if (bytes.length !== length) throw new Error("Incomplete terminal file");
            const data = new Uint8Array(storage.zstd_decompress(size, bytes));
            await storage.cache(sha, data);
            return data;
        } catch (error) {
            failed(error);
            throw error;
        }
    };
}
