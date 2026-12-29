// A saved Linux tty can be partway through a write. Service the outstanding
// transmit notification as v86's virtio_console.js would. Linux supplies the
// rest of the redraw after the acknowledgement.
type Chain = { length_readable: number; get_next_blob(bytes: Uint8Array): void };
export type ConsoleDevice = {
    virtio: { queues: { has_request(): boolean; pop_request(): Chain; is_configured(): boolean }[] };
    Ack(index: number, chain: Chain): void;
};

export function resumeConsole(device: ConsoleDevice, write: (bytes: Uint8Array) => void) {
    const queue = device.virtio.queues[1];
    if (!queue.has_request()) throw new Error("Missing pending tmux redraw");
    while (queue.has_request()) {
        const chain = queue.pop_request();
        const bytes = new Uint8Array(chain.length_readable);
        chain.get_next_blob(bytes);
        write(bytes);
        device.Ack(1, chain);
    }
}

// The first desktop pane is zsh. Insert a burst of queued, printable text
// in a single ZLE operation. Keep Enter outside the paste, and preserve
// keybindings, edits, escape sequences and multiline pastes verbatim.
export function startupKeys(keys: string) {
    const line = keys.endsWith("\r") ? keys.slice(0, -1) : keys;
    if (line.length < 2 || /[\p{Cc}]/u.test(line)) return keys;
    return "\x1b[200~" + line + "\x1b[201~" + keys.slice(line.length);
}
