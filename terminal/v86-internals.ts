import type { DiskDevice, ShellDisk } from "./shell-fs.ts";
import type { V86 } from "v86";

/** One file in v86's fs.json: name, size, mtime, mode, uid, gid, then its contents' hash or its children. */
export type FsEntry = [string, number, number, number, number, number, string | FsEntry[]];

interface Queue { is_configured(): boolean; has_request(): boolean }

/** The parts of v86 the terminal build uses that its types leave out. */
export type Emulator = Omit<V86, "add_listener" | "bus"> & {
    add_listener(event: "virtio-console0-output-bytes", listener: (bytes: Uint8Array) => void): void;
    add_listener(event: "emulator-ready" | "emulator-loaded", listener: () => void): void;
    bus: { send(event: string, data: unknown): void };
    network_adapter?: object;
    v86?: { cpu: { devices: { virtio_9p: DiskDevice; net?: object; virtio_net?: object; virtio_console: { virtio: { queues: Queue[] } } } } };
    fs9p: ShellDisk & { storage: {
        uncache(): void;
        load_from_server(sha256sum: string, fileSize: number): Promise<Uint8Array>;
    } };
};
