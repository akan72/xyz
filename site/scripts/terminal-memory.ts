export interface GuestMemory {
    mem8: Uint8Array;
    zero_memory(offset: number, length: number): void;
}

type Allocation = { memory: WebAssembly.Memory; start: number; size: number; oldEnd: number };

// The pinned CPU allocates all of guest RAM from one Wasm allocation.
// Observe the old heap boundary just before that allocation grows memory.
// A fresh VM has no kernel, boot media or initial_state in its options.
export function trackAllocation(instantiate: (imports: WebAssembly.Imports) => Promise<WebAssembly.Exports>) {
    let allocation: Allocation | undefined;
    return {
        async wasm(imports: WebAssembly.Imports) {
            const exports = await instantiate(imports);
            const memory = exports.memory as WebAssembly.Memory;
            const allocate = exports.allocate_memory as (size: number) => number;
            return {
                ...exports,
                allocate_memory(size: number) {
                    const oldEnd = memory.buffer.byteLength;
                    const start = allocate(size);
                    allocation = { memory, start, size, oldEnd };
                    return start;
                },
            };
        },
        prepare: (cpu: GuestMemory) => prepareFreshMemory(cpu, allocation),
    };
}

// v86 normally clears *every* page before unpacking a snapshot. On a new
// WebAssembly instance almost all RAM is already zero. Writing those pages
// faults in hundreds of MiB, even if the guest never touches them. Clear
// only nonzero words, including any ROMs loaded during initialization.
// Do this while the CPU is stopped and the snapshot is in flight. The
// caller must restore before running the CPU or sending any device input.
export function prepareFreshMemory(cpu: GuestMemory, allocation?: Allocation) {
    const ram = cpu.mem8;
    let bytes = ram.byteLength;
    if (allocation && allocation.memory.buffer === ram.buffer &&
        allocation.start === ram.byteOffset && allocation.size === bytes) {
        // Newly grown pages are zero-filled by WebAssembly. Scan only the
        // pre-existing heap overlap and the PC firmware region. No input
        // or device DMA occurs between allocation and this initial restore.
        bytes = Math.min(bytes, Math.max(1 << 20, allocation.oldEnd - ram.byteOffset));
    }
    const words = new Uint32Array(ram.buffer, ram.byteOffset, bytes / 4);
    for (let i = 0; i < words.length; i++) {
        if (words[i]) words[i] = 0;
    }
    let fresh = true;
    return async (restore: () => Promise<void>) => {
        const zero = cpu.zero_memory;
        // Only skip the initial full clear of this exact allocation. Preserve
        // partial clears, reallocated buffers and subsequent resets.
        cpu.zero_memory = (offset, length) => {
            const cleared = fresh && cpu.mem8 === ram && offset === 0 && length === ram.byteLength;
            fresh = false;
            if (!cleared) zero.call(cpu, offset, length);
        };
        try {
            await restore();
        } finally {
            cpu.zero_memory = zero;
        }
    };
}
