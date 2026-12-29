export interface GuestMemory {
    mem8: Uint8Array;
    zero_memory(offset: number, length: number): void;
}

// v86 normally clears *every* page before unpacking a snapshot. On a new
// WebAssembly instance almost all RAM is already zero. Writing those pages
// faults in hundreds of MiB, even if the guest never touches them. Clear
// only nonzero words, including any ROMs loaded during initialization.
// Do this while the CPU is stopped and the snapshot is in flight. The
// caller must restore before running the CPU or sending any device input.
export function prepareFreshMemory(cpu: GuestMemory) {
    const ram = cpu.mem8;
    const words = new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength / 4);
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
