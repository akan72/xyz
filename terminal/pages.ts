// Each byte describes one physical page. Zero is resident (including zero
// pages). Nonzero values select compressed packs, in physical address order.
export const pageSize = 4096;
const pageCount = 512 * 1024 * 1024 / pageSize;
export type PageCPU = {
    mem8: Uint8Array;
    read_blob(offset: number, length: number): Uint8Array;
    write_blob(bytes: Uint8Array, offset: number): void;
};
type Inflate = (size: number, bytes: Uint8Array) => ArrayBuffer;

export function snapshotMemory(module: WebAssembly.Module) {
    let memory: WebAssembly.Memory;
    let pointer: number;
    let fault: (id: number, page: number) => void;
    // A Wasm allocation may have grown memory since the previous fault.
    const table = () => new Uint8Array(memory.buffer, pointer, pageCount);
    function touch(page: number) {
        const id = table()[page];
        if (id) fault(id, page);
    }
    async function instantiate(imports: WebAssembly.Imports) {
        imports.env.load_snapshot_page = touch;
        const { exports } = await WebAssembly.instantiate(module, imports);
        memory = exports.memory as WebAssembly.Memory;
        pointer = (exports.snapshot_pages as () => number)();
        return exports;
    }
    function install(cpu: PageCPU, map: Uint8Array, load: (id: number, page: number) => void) {
        if (map.length !== pageCount || cpu.mem8.length !== pageCount * pageSize) {
            throw new Error("Invalid tutorial page table");
        }
        fault = load;
        table().set(map);
        // Virtio DMA bypasses the CPU's TLB. A partial write still needs
        // the original bytes on both sides of the write.
        const range = (start: number, length: number) => {
            for (let p = start >>> 12; p * pageSize < start + length; p++) touch(p);
        };
        const read = cpu.read_blob.bind(cpu);
        const write = cpu.write_blob.bind(cpu);
        cpu.read_blob = (start, length) => { range(start, length); return read(start, length); };
        cpu.write_blob = (bytes, start) => { range(start, bytes.length); write(bytes, start); };
    }
    function trace(cpu: PageCPU, record: (page: number) => void) {
        const bytes = table();
        bytes.fill(1);
        // The emulator provides the physical address. Trace once per page,
        // with exactly the same guards used when running in the browser.
        install(cpu, bytes, (_, page) => { table()[page] = 0; record(page); });
    }
    function restore(cpu: PageCPU, state: ArrayBuffer, inflate: Inflate, fetchPack: (id: number) => Uint8Array) {
        const length = new DataView(state).getUint32(0, true);
        if (!length || length + 4 >= state.byteLength) throw new Error("Invalid tutorial snapshot");
        const map = new Uint8Array(inflate(pageCount, new Uint8Array(state, 4, length)));
        const groups = new Map<number, number[]>();
        for (let p = 0; p < map.length; p++) {
            const id = map[p];
            if (!id) continue;
            if (!groups.has(id)) groups.set(id, []);
            groups.get(id)!.push(p);
        }
        install(cpu, map, id => {
            const pages = groups.get(id)!;
            const bytes = new Uint8Array(inflate(pages.length * pageSize, fetchPack(id)));
            if (bytes.length !== pages.length * pageSize) throw new Error("Incomplete tutorial memory");
            const flags = table();
            for (const [index, page] of pages.entries()) {
                cpu.mem8.set(bytes.subarray(index * pageSize, (index + 1) * pageSize), page * pageSize);
                flags[page] = 0;
            }
            groups.delete(id);
        });
        return state.slice(4 + length);
    }
    return { instantiate, trace, restore };
}
