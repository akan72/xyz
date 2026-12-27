import { vmOptions } from "../../terminal/vm-options.ts";
import { assetError, createPackLoader, fetchAsset, fetchBuffer, loadStartupState, shellEmbedSrc, terminalAssets, versionedAsset } from "./terminal-assets.ts";
import { terminalReplies, terminalResponseQueue } from "./terminal-replies.ts";
import { hasWebAssembly, loadTerminalIcons, missingWebAssemblyMessage, startupFailureMessage, waitForGuestOutput } from "./terminal-startup.ts";

const figure = document.querySelector<HTMLElement>(".terminal-figure");
if (figure && !hasWebAssembly()) {
    figure.querySelector<HTMLElement>(".status")!.textContent = missingWebAssemblyMessage;
} else if (figure) {
    const status = figure.querySelector<HTMLElement>(".status")!;
    const screen = figure.querySelector<HTMLElement>(".screen")!;
    const started = performance.now();
    const startup = waitForGuestOutput(() => {
        const elapsed = performance.now() - started;
        status.textContent = `Running, started in ${(elapsed / 1000).toFixed(1)} s. It stops when you leave the page.`;
        figure.dataset.startedMs = String(Math.round(elapsed));
        window.parent.postMessage("terminal:ready", "*");
    }, () => {
        status.textContent = "Still waiting for the Linux guest. If the terminal stays blank, stop it and try again.";
    });
    const failed = (error: unknown) => {
        startup.cancel();
        console.error("The terminal couldn't start", error);
        status.textContent = startupFailureMessage(error);
    };
    run().catch(failed);

    async function run() {
        status.textContent = "Loading the emulator and VM snapshot…";
        const files = terminalAssets;
        const version = figure!.dataset.assetVersion ?? "";
        const shell = location.hash === new URL(shellEmbedSrc, location.href).hash;
        const partCount = shell ? undefined : Number(figure!.dataset.stateParts);
        const loadPack = createPackLoader(files + "packs/", version);
        const [{ V86 }, { ghostty, Terminal, FitAddon }, state, packIndex, wasm, bios, vgaBios] = await Promise.all([
            import("v86"),
            import("ghostty-web").then(async ({ Ghostty, Terminal, FitAddon }) => ({
                ghostty: await Ghostty.load(files + "ghostty-vt.wasm"), Terminal, FitAddon,
            })),
            loadStartupState(window, version, partCount, shell),
            fetchAsset(versionedAsset(files + "packs/index.json", version)).then((response): Promise<PackIndex> => response.json()),
            WebAssembly.compileStreaming(fetchAsset(versionedAsset(files + "v86.wasm", version)))
                .catch((error) => { throw assetError(files + "v86.wasm", error); }),
            fetchBuffer(files + "seabios.bin"),
            fetchBuffer(files + "vgabios.bin"),
        ]);
        const colors = { background: "#282828", foreground: "#ebdbb2" };

        screen.hidden = false;
        class EmbeddedTerminal extends Terminal {
            override focus(requestedByParent = false) {
                if (requestedByParent || document.hasFocus()) super.focus();
            }
        }
        const term = new EmbeddedTerminal({
            ghostty,
            fontSize: 13,
            fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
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
        // Ghostty's container paste handler skips bracketed-paste mode.
        screen.addEventListener("paste", (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
            const text = event.clipboardData?.getData("text/plain");
            if (text) term.paste(text);
        }, { capture: true });
        let escapePressed = false;
        screen.addEventListener("blur", () => { escapePressed = false; });
        term.attachCustomKeyEventHandler((event) => {
            const releaseFocus = escapePressed && event.key === "Tab" &&
                !event.ctrlKey && !event.altKey && !event.metaKey;
            escapePressed = event.key === "Escape";
            if (releaseFocus) window.parent.postMessage("terminal:release-focus", "*");
            return releaseFocus;
        });
        window.addEventListener("focus", () => term.focus());
        window.addEventListener("message", (event) => {
            if (event.source === window.parent && event.data === "terminal:focus") term.focus(true);
        });
        fit.fit();

        const emulator = new V86({
            ...vmOptions(files),
            wasm_fn: async (imports) => (await WebAssembly.instantiate(wasm, imports)).exports,
            bios: { buffer: bios },
            vga_bios: { buffer: vgaBios },
            filesystem: { baseurl: files + "packs/" },
            bzimage_initrd_from_filesystem: false,
            initial_state: { buffer: state },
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
        // Keep escape sequences intact when the virtio receive buffer becomes available.
        const inputQueue = terminalResponseQueue(send, flush => window.setTimeout(flush, 10));
        // Ghostty answers DSR (including cursor position) through onData.
        const reply = terminalReplies(colors, inputQueue.reply);
        let writing = false;
        emulator.add_listener("virtio-console0-output-bytes", (bytes: Uint8Array) => {
            reply(bytes);
            writing = true;
            term.write(bytes);
            writing = false;
            startup.output(bytes);
        });
        term.onData((text) => {
            if (writing) inputQueue.reply(text);
            else inputQueue.key(text);
        });
        term.onResize(({ cols, rows }) => { size = [cols, rows]; pump(); });

        // ghostty-web tracks mouse and focus-event modes in VT state but does not
        // emit their sequences; forward them when active so tmux mouse/focus work.
        const cell = (event: MouseEvent) => {
            const canvas = screen.querySelector("canvas");
            if (!canvas) return null;
            const rect = canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return null;
            const col = Math.min(term.cols, Math.max(1, Math.floor(((event.clientX - rect.left) / rect.width) * term.cols) + 1));
            const row = Math.min(term.rows, Math.max(1, Math.floor(((event.clientY - rect.top) / rect.height) * term.rows) + 1));
            return { col, row };
        };
        const mouseButton = (event: MouseEvent) => (event.button === 1 ? 1 : event.button === 2 ? 2 : 0);
        screen.addEventListener("mousedown", (event) => {
            if (event.shiftKey || !term.hasMouseTracking()) return;
            const pos = cell(event);
            if (pos) inputQueue.key(`\x1b[<${mouseButton(event)};${pos.col};${pos.row}M`);
        });
        screen.addEventListener("mouseup", (event) => {
            if (event.shiftKey || !term.hasMouseTracking()) return;
            const pos = cell(event);
            if (pos) inputQueue.key(`\x1b[<${mouseButton(event)};${pos.col};${pos.row}m`);
        });
        screen.addEventListener("focus", () => {
            if (term.hasFocusEvents()) inputQueue.key("\x1b[I");
        });
        screen.addEventListener("blur", () => {
            if (term.hasFocusEvents()) inputQueue.key("\x1b[O");
        });

        emulator.add_listener("emulator-loaded", () => {
            const { fs9p } = emulator as unknown as { fs9p: { storage: FileStorage } };
            loadPacks(fs9p.storage, loadPack, packIndex, failed);

            // The saved tmux client has already set these modes. Its redraw
            // doesn't resend them to the new browser terminal.
            term.write("\x1b[?1049h\x1b[?2004h\x1b[?1004h\x1b[?1000h\x1b[?1002h\x1b[?1006h");

            // Resize and redraw with the dotfiles' prefix (Ctrl+A), then r.
            size = [term.cols, term.rows];
            send("\x01r");
            fit.observeResize();
        });
        void loadTerminalIcons(files + "SymbolsNerdFontMono-Regular.ttf").then((loaded) => {
            if (!loaded) return;
            term.options.fontFamily = '"Symbols Nerd Font Mono", ' + term.options.fontFamily;
            fit.fit();
        });
    }
}

// v86's 9p storage looks up a complete file on a cache miss. The asset
// chunks contain independently zstd-compressed files; inflate only the one it needs.
type FileStorage = {
    load_from_server(sha: string, size: number): Promise<Uint8Array>;
    cache(sha: string, data: Uint8Array): Promise<void>;
    uncache(sha: string): void;
    zstd_decompress(size: number, compressed: Uint8Array): ArrayBuffer;
};
type PackIndex = Record<string, [pack: string, offset: number, length: number]>;

type LoadPack = ReturnType<typeof createPackLoader>;

// The restored panes and shell can respond while background jobs read
// files. Start pack downloads on the first read so they don't compete
// with the VM snapshot on a cold connection.
function loadPacks(storage: FileStorage, load: LoadPack, index: PackIndex, failed: (error: unknown) => void) {
    // Keep files the VM has read even after close; the chunk cache stays bounded.
    storage.uncache = () => {};
    storage.load_from_server = async (sha, size) => {
        try {
            const [pack, offset, length] = index[sha];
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
