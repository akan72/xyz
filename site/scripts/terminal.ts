import { vmOptions } from "../../terminal/vm-options.ts";
import { terminalReplies } from "./terminal-replies.ts";

const figure = document.querySelector<HTMLElement>(".terminal-figure");
if (figure) {
    const status = figure.querySelector<HTMLElement>(".status")!;
    const screen = figure.querySelector<HTMLElement>(".screen")!;
    const failed = () => { status.textContent = "The terminal couldn't start. Stop it and try again."; };
    run().catch(failed);

    async function run() {
        const started = performance.now();
        status.textContent = "Loading the emulator and VM snapshot…";
        const files = "/terminal-assets/";
        // The dotfiles' plugins draw Nerd Font icons; the terminal falls back
        // to this font for them. Loaded before drawing, which measures fonts.
        const symbols = new FontFace("Symbols Nerd Font Mono", `url(${files}SymbolsNerdFontMono-Regular.ttf)`);
        const [{ V86 }, { Ghostty, Terminal, FitAddon }, state] = await Promise.all([
            import("v86"), import("ghostty-web"), loadState(files), symbols.load().then((font) => document.fonts.add(font)),
        ]);
        const ghostty = await Ghostty.load(files + "ghostty-vt.wasm");
        const colors = { background: "#282828", foreground: "#ebdbb2" };

        screen.hidden = false;
        const term = new Terminal({
            ghostty,
            fontSize: 13,
            fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, "Symbols Nerd Font Mono", monospace',
            cursorBlink: true,
            // gruvbox dark, the colorscheme in the dotfiles
            theme: {
                ...colors, cursor: "#ebdbb2",
                black: "#282828", red: "#cc241d", green: "#98971a", yellow: "#d79921",
                blue: "#458588", magenta: "#b16286", cyan: "#689d6a", white: "#a89984",
                brightBlack: "#928374", brightRed: "#fb4934", brightGreen: "#b8bb26", brightYellow: "#fabd2f",
                brightBlue: "#83a598", brightMagenta: "#d3869b", brightCyan: "#8ec07c", brightWhite: "#ebdbb2",
            },
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(screen);
        let escapePressed = false;
        screen.addEventListener("blur", () => { escapePressed = false; });
        term.attachCustomKeyEventHandler((event) => {
            const releaseFocus = escapePressed && event.key === "Tab" &&
                !event.ctrlKey && !event.altKey && !event.metaKey;
            escapePressed = event.key === "Escape";
            if (releaseFocus) window.parent.postMessage("terminal:release-focus", window.location.origin);
            return releaseFocus;
        });
        fit.fit();

        const emulator = new V86({
            ...vmOptions(files),
            initial_state: { buffer: state },
        });
        emulator.add_listener("download-error", failed);

        const megabytes = (bytes: number) => (bytes / 1e6).toFixed(0);
        emulator.add_listener("download-progress", (event: any) => {
            const name = String(event.file_name).split("/").pop();
            status.textContent = event.lengthComputable
                ? `Downloading ${name}: ${megabytes(event.loaded)} of ${megabytes(event.total)} MB`
                : `Downloading ${name}: ${megabytes(event.loaded)} MB`;
        });

        // v86's virtio console drops input, and resizes, that arrive while the
        // VM has no buffer posted for them ("TODO: Buffer" in its source), so
        // fast typing and pastes lost characters. Hold them here until the VM
        // is ready for each. The bus and queues aren't in v86's types.
        type Queue = { has_request(): boolean; is_configured(): boolean };
        const internals = emulator as unknown as {
            bus: { send(event: string, data: unknown): void };
            v86?: { cpu: { devices: { virtio_console: { virtio: { queues: Queue[] } } } } };
        };
        const { bus } = internals;
        const encoder = new TextEncoder();
        let input = new Uint8Array(0);
        let size: [number, number] | null = null;
        let timer = 0;
        const pump = () => {
            timer = 0;
            // Set up once the emulator has loaded, not when it's created
            const queues = internals.v86?.cpu.devices.virtio_console.virtio.queues;
            if (!queues) {
                if (!timer) timer = window.setTimeout(pump, 10);
                return;
            }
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
            if ((input.length || size) && !timer) timer = window.setTimeout(pump, 10);
        };
        const send = (text: string) => {
            const bytes = encoder.encode(text);
            const joined = new Uint8Array(input.length + bytes.length);
            joined.set(input);
            joined.set(bytes, input.length);
            input = joined;
            pump();
        };
        let responses = "";
        let responseTimer = 0;
        let bufferedKeys = "";
        const sendResponseByte = () => {
            send(responses[0]);
            responses = responses.slice(1);
            responseTimer = responses ? window.setTimeout(sendResponseByte, 2) : 0;
            if (!responses && bufferedKeys) {
                send(bufferedKeys);
                bufferedKeys = "";
            }
        };
        const queueResponse = (text: string) => {
            responses += text;
            if (!responseTimer) responseTimer = window.setTimeout(sendResponseByte, 10);
        };
        // Ghostty answers DSR (including cursor position) through onData.
        const reply = terminalReplies(colors, queueResponse);
        let writing = false;
        emulator.add_listener("virtio-console0-output-bytes", (bytes: Uint8Array) => {
            reply(bytes);
            writing = true;
            term.write(bytes);
            writing = false;
        });
        term.onData((text) => {
            if (writing) queueResponse(text);
            else if (responseTimer) bufferedKeys += text;
            else send(text);
        });
        term.onResize(({ cols, rows }) => { size = [cols, rows]; pump(); });

        // Which files are in which pack (terminal/build-packs.mjs). Asked for
        // now, so it's here before the VM reads anything.
        const packIndex: Promise<Pack[]> = fetch(files + "packs/index.json")
            .then((response) => (response.ok ? response.json() : []))
            .catch(() => []);

        let running = "";
        emulator.add_listener("emulator-loaded", () => {
            const fs9p = (emulator as unknown as { fs9p?: { storage: FileStorage } }).fs9p;
            if (fs9p) {
                // v86 drops a file's contents when the VM closes it, so every
                // reopen (each git command reruns git and libc) downloaded it
                // again. Keep what's been fetched for the life of the page.
                fs9p.storage.uncache = () => {};
                loadPacks(fs9p.storage, files + "packs/", packIndex, (text) => { status.textContent = text ?? running; });
            }

            // The saved machine is sitting at a prompt drawn for another
            // terminal: give it this one's size, then have zsh redraw (^L)
            size = [term.cols, term.rows];
            send("\x0c");
            fit.observeResize();
            term.focus();
            const seconds = ((performance.now() - started) / 1000).toFixed(1);
            running = `Running, started in ${seconds} s. It stops when you leave the page.`;
            status.textContent = running;
            figure!.dataset.startedMs = String(Math.round(performance.now() - started));
        });
    }
}

async function loadState(files: string): Promise<ArrayBuffer> {
    const get = async (path: string) => {
        const response = await fetch(files + "state/" + path);
        if (!response.ok) throw new Error(`Snapshot download failed: ${response.status}`);
        return response;
    };
    const count: number = await (await get("count.json")).json();
    const parts = await Promise.all(Array.from({ length: count }, async (_, index) =>
        (await get(`part-${String(index).padStart(3, "0")}`)).arrayBuffer()));
    return new Blob(parts).arrayBuffer();
}

// v86's file storage: the VM's root filesystem, fetched a file at a time
// from public/terminal-assets/flat/ as the VM opens them. Not in v86's types.
type FileStorage = {
    read(sha256sum: string, offset: number, count: number, fileSize: number): Promise<Uint8Array>;
    cache(sha256sum: string, data: Uint8Array): Promise<void>;
    uncache(sha256sum: string): void;
    zstd_decompress?(fileSize: number, data: Uint8Array): ArrayBuffer;
};
// [file, its size, its length in the pack (compressed)], in the order the VM reads them
type Pack = { name: string; label: string; files: [string, number, number][] };

// The VM reads files one at a time, waiting for each, so starting Neovim
// was about 550 downloads in a row. Instead, the first time the VM asks
// for a file in a pack, download the whole pack as one stream, and hand
// over each file as it arrives. If a pack fails, its files load one by
// one as before.
function loadPacks(storage: FileStorage, url: string, packIndex: Promise<Pack[]>, show: (text?: string) => void) {
    const decompress = storage.zstd_decompress?.bind(storage);
    if (!decompress) return;
    const packOf = new Map<string, Pack>();
    packIndex.then((packs) => packs.forEach((pack) => pack.files.forEach(([sha]) => packOf.set(sha, pack))));
    const arrived = new Map<string, Promise<void>>();
    const loading = new Map<string, string>();

    const load = (pack: Pack, prefetch = false) => {
        const handOver = new Map<string, () => void>();
        for (const [sha] of pack.files) arrived.set(sha, new Promise((resolve) => handOver.set(sha, resolve)));
        const total = pack.files.reduce((sum, [, , length]) => sum + length, 0);
        const progress = (bytes: number) => {
            if (prefetch) return;
            loading.set(pack.name, `Loading ${pack.label}: ${(bytes / 1e6).toFixed(0)} of ${(total / 1e6).toFixed(0)} MB`);
            show([...loading.values()].join(", ") + "…");
        };
        progress(0);
        (async () => {
            const response = await fetch(`${url}${pack.name}.bin`);
            if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
            const reader = response.body.getReader();
            let chunks: Uint8Array[] = [];
            let buffered = 0;
            let received = 0;
            let next = 0;
            while (next < pack.files.length) {
                const { done, value } = await reader.read();
                if (done) throw new Error("the pack ended early");
                chunks.push(value);
                buffered += value.length;
                received += value.length;
                if (buffered < pack.files[next][2]) continue;
                // Joined only once the next file is all here, so big files aren't copied chunk by chunk
                const data = new Uint8Array(buffered);
                chunks.reduce((at, chunk) => (data.set(chunk, at), at + chunk.length), 0);
                let at = 0;
                for (; next < pack.files.length && data.length - at >= pack.files[next][2]; next++) {
                    const [sha, size, length] = pack.files[next];
                    const bytes = data.subarray(at, at + length);
                    await storage.cache(sha, sha.endsWith(".zst") ? new Uint8Array(decompress(size, bytes)) : bytes.slice());
                    handOver.get(sha)!();
                    at += length;
                }
                chunks = at < data.length ? [data.slice(at)] : [];
                buffered = data.length - at;
                progress(received);
            }
        })()
            .catch((error) => console.warn(`The ${pack.name} pack didn't load, so its files load one by one:`, error))
            .finally(() => {
                handOver.forEach((resolve) => resolve());
                if (loading.delete(pack.name)) show(loading.size ? [...loading.values()].join(", ") + "…" : undefined);
            });
    };

    packIndex.then((packs) => {
        const nvim = packs.find((pack) => pack.name === "nvim");
        if (nvim?.files.length && !arrived.has(nvim.files[0][0])) load(nvim, true);
    });

    const read = storage.read.bind(storage);
    storage.read = async (sha, offset, count, fileSize) => {
        await packIndex;
        const pack = packOf.get(sha);
        if (pack) {
            if (!arrived.has(sha)) load(pack);
            await arrived.get(sha);
        }
        return read(sha, offset, count, fileSize);
    };
}
