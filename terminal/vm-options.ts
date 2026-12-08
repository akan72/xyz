import type { V86Options } from "v86";

export function vmOptions(files: string): V86Options {
    return {
        wasm_path: files + "v86.wasm",
        bios: { url: files + "seabios.bin" },
        vga_bios: { url: files + "vgabios.bin" },
        memory_size: 512 * 1024 * 1024,
        vga_memory_size: 2 * 1024 * 1024,
        // Omitting this in v86 0.5.473 emulates an NE2K without a backend.
        // A type other than "ne2k" or "virtio" suppresses the device itself.
        net_device: { type: "none" as never },
        virtio_console: { type: "none" },
        filesystem: { baseurl: files + "flat/", basefs: files + "fs.json" },
        bzimage_initrd_from_filesystem: true,
        // v86 omits zero pages from the snapshot. Clear freed boot memory so
        // visitors don't download it, while keeping the guest's live caches.
        cmdline: "rw root=host9p rootfstype=9p rootflags=trans=virtio,cache=mmap modules=virtio_pci tsc=reliable init_on_free=1 quiet",
        disable_keyboard: true,
        disable_mouse: true,
        disable_speaker: true,
        autostart: true,
    };
}
