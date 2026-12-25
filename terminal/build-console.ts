import type { Emulator } from "./v86-internals.ts";

export function buildConsole(emulator: Emulator) {
    let input: Buffer = Buffer.alloc(0);
    let size: [number, number] | null = null;
    let timer: ReturnType<typeof setTimeout>;
    // v86 drops input and resize events when the guest has no buffer posted.
    const pump = () => {
        clearTimeout(timer);
        const queues = emulator.v86?.cpu.devices.virtio_console.virtio.queues;
        if (size && queues?.[2].is_configured() && queues[2].has_request()) {
            // Linux reads the virtio resize as rows, then columns.
            emulator.bus.send("virtio-console0-resize", [size[1], size[0]]);
            size = null;
        }
        while (input.length && queues?.[0].has_request()) {
            emulator.bus.send("virtio-console0-input-bytes", new Uint8Array(input.subarray(0, 1024)));
            input = input.subarray(1024);
        }
        if (input.length || size) timer = setTimeout(pump, 10);
    };
    const key = (text: string) => { input = Buffer.concat([input, Buffer.from(text)]); pump(); };
    emulator.add_listener("virtio-console0-output-bytes", (bytes) => {
        const text = Buffer.from(bytes);
        // Match the browser's gruvbox background and device status reply.
        if (text.includes("\x1b]11;?")) key("\x1b]11;rgb:2828/2828/2828\x1b\\");
        if (text.includes("\x1b[5n")) key("\x1b[0n");
    });
    return {
        key,
        resize: (cols: number, rows: number) => { size = [cols, rows]; pump(); },
    };
}
