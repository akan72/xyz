// v86 saves 9p's entire inode table, even for files that Linux never opens.
// Keep the rest of the filesystem state (including dirty file data) in RAM.
type State = [unknown[], ...unknown[]];
export interface ShellDisk {
    get_state(): State;
    set_state(state: State): void;
    storage: {
        read(sha: string, offset: number, count: number, size: number): Promise<Uint8Array>;
        zstd_decompress(size: number, bytes: Uint8Array): ArrayBuffer;
    };
}
export interface DiskDevice {
    virtqueue: {
        has_request(): boolean;
        pop_request(): unknown;
        notify_me_after(count: number): void;
    };
    ReceiveRequest(chain: unknown): Promise<void>;
}

// Only used by the builder on a stopped VM, just before its final save_state.
export function detachInodes(fs: ShellDisk) {
    const state = fs.get_state();
    const rows = state[0];
    if (!rows.length) throw new Error("Missing shell filesystem");
    state[0] = [];
    fs.get_state = () => state;
    // Match v86's serialization of Inode and nested lock records.
    return JSON.stringify(rows, (_, value) => value?.get_state?.() ?? value);
}

// Cache only exact immutable storage reads. Guest writes live above this layer
// in v86's inodedata. A different range still goes through the normal packs.
export function cacheKey(sha: string, offset: number, count: number) {
    return `${sha}:${offset}:${count}`;
}

export function restoreDisk(fs: ShellDisk, bytes: Uint8Array, state?: State) {
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(0, true);
    if (!size || size > 32 * 1024 * 1024) throw new Error("Invalid shell filesystem size");
    const data = new Uint8Array(fs.storage.zstd_decompress(size, bytes.subarray(4)));
    if (data.length !== size) throw new Error("Incomplete shell filesystem");
    const end = data.indexOf(10);
    if (end < 0) throw new Error("Incomplete shell filesystem");
    const [rows, index, files] = JSON.parse(new TextDecoder().decode(data.subarray(0, end)));
    if (!Array.isArray(rows) || !rows.length || !Array.isArray(index)) throw new Error("Invalid shell filesystem");
    const pages = new Map<string, Uint8Array>();
    let offset = end + 1;
    for (const [key, length] of index) {
        if (!Number.isSafeInteger(length) || length <= 0) throw new Error("Invalid shell read");
        pages.set(key, data.slice(offset, offset + length));
        offset += length;
    }
    if (files) {
        if (!state || !Array.isArray(files)) throw new Error("Invalid tutorial filesystem");
        state[2] = files.map(([id, length]: [string, number]) => {
            if (!Number.isSafeInteger(length) || length < 0) throw new Error("Invalid tutorial file");
            offset += length;
            return [id, data.slice(offset - length, offset)];
        });
    }
    if (offset !== data.length) throw new Error("Incomplete shell reads");
    const read = fs.storage.read.bind(fs.storage);
    fs.storage.read = async (sha, start, count, size) =>
        pages.get(cacheKey(sha, start, count)) ?? read(sha, start, count, size);
    return rows as unknown[];
}

// Install before restore. Keep requests in the guest's ring until v86 has
// restored the filesystem. The CPU and console can run independently.
export function deferInodes(fs: ShellDisk, device: DiskDevice, read: (state: State) => Promise<unknown[]>,
    failed: (error: unknown) => void) {
    const restore = fs.set_state.bind(fs);
    fs.set_state = state => {
        fs.set_state = restore;
        if (state[0].length) return restore(state); // self-contained snapshot
        const queue = device.virtqueue;
        const available = queue.has_request.bind(queue);
        async function mount() {
            const rows = await read(state);
            if (!Array.isArray(rows) || !rows.length) throw new Error("Invalid shell filesystem");
            state[0] = rows;
            restore(state);
            queue.has_request = available;
            // Replay the pending notification exactly as v86's 9p handler does.
            while (available()) void device.ReceiveRequest(queue.pop_request()).catch(failed);
            queue.notify_me_after(0);
        }
        queue.has_request = () => {
            if (available()) {
                queue.has_request = () => false;
                void mount().catch(failed);
            }
            return false;
        };
    };
}
