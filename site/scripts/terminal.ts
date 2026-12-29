import type { Request } from "./vm.worker.ts";
import { assetError, fetchAsset, loadStartupState, shellEmbedSrc, terminalAssets, versionedAsset } from "./terminal-assets.ts";
import { terminalReplies, terminalResponseQueue } from "./terminal-replies.ts";
import { hasWebAssembly, loadTerminalIcons, missingWebAssemblyMessage, startupFailureMessage, waitForGuestOutput, waitForTutorFocus } from "./terminal-startup.ts";

const figure = document.querySelector<HTMLElement>(".terminal-figure");
const preview = figure?.querySelector(".restore");
if (figure && !hasWebAssembly()) {
    preview?.remove();
    figure.querySelector<HTMLElement>(".status")!.textContent = missingWebAssemblyMessage;
} else if (figure) {
    const status = figure.querySelector<HTMLElement>(".status")!;
    const screen = figure.querySelector<HTMLElement>(".screen")!;
    const started = performance.now();
    let skippedKeys = false;
    let zoomTimeout: number | undefined;
    const startup = waitForGuestOutput(() => {
        preview?.remove();
        const elapsed = performance.now() - started;
        status.textContent = `Running, started in ${(elapsed / 1000).toFixed(1)} s. It stops when you leave the page.`;
        if (skippedKeys) status.textContent = "Running. The layout changed while loading. Please retype your input.";
        figure.dataset.startedMs = String(Math.round(elapsed));
        window.parent.postMessage("terminal:ready", "*");
    }, () => {
        status.textContent = "Still waiting for the Linux guest. If this continues, stop it and try again.";
    });
    // During the first paint the sandbox can have keyboard focus before
    // Ghostty has loaded. Replay these keys through its normal encoder.
    const earlyKeys: KeyboardEvent[] = [];
    const queueKey = (event: KeyboardEvent) => {
        if (event.isComposing || event.metaKey || event.key === "Tab" || event.ctrlKey && event.code === "KeyV") return;
        event.preventDefault();
        earlyKeys.push(new KeyboardEvent("keydown", event));
    };
    let worker: Worker | undefined;
    let stopped = false;
    const failed = (error: unknown) => {
        stopped = true;
        clearTimeout(zoomTimeout);
        preview?.remove();
        window.removeEventListener("keydown", queueKey);
        earlyKeys.length = 0;
        worker?.terminate();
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
        if (shell) preview?.remove();
        const partCount = Number(shell ? figure!.dataset.shellParts : figure!.dataset.stateParts);
        if (!shell) {
            window.addEventListener("keydown", queueKey);
            status.textContent = "Restoring Linux… Keystrokes are queued.";
        }
        // Handle download failures even while the renderer is still loading.
        const stateDownload = loadStartupState(window, version, partCount, shell)
            .catch(error => { failed(error); return null; });
        const [{ ghostty, Terminal, FitAddon }, { default: VMWorker }, wasm] = await Promise.all([
            import("ghostty-web").then(async ({ Ghostty, Terminal, FitAddon }) => ({
                ghostty: await Ghostty.load(files + "ghostty-vt.wasm"), Terminal, FitAddon,
            })),
            import("./vm.worker.ts?worker&inline"),
            WebAssembly.compileStreaming(fetchAsset(versionedAsset(files + "v86.wasm", version)))
                .catch((error) => { throw assetError(files + "v86.wasm", error); }),
        ]);
        if (stopped) return;
        const vm = worker = new VMWorker();
        window.addEventListener("pagehide", () => vm.terminate(), { once: true });
        vm.onerror = (event) => failed(new Error(event.message || "Emulator worker stopped"));
        vm.onmessage = ({ data }) => failed(new Error(data.error));
        vm.onmessageerror = () => failed(new Error("Invalid emulator response"));
        const post = (message: Request, transfer: Transferable[] = []) => vm.postMessage(message, transfer);
        post({ type: "prepare", wasm, version, shell,
            promptFiles: JSON.parse(figure!.dataset.promptFiles ?? "{}"),
            files: new URL(files, location.href).href });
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
        // The generic addon reserves a scrollbar even on tmux's alternate
        // screen. Keep the saved geometry when its actual cells fit. A
        // one-column change otherwise wakes both editors for a full repaint.
        class TutorialFit extends FitAddon {
            override proposeDimensions() {
                const proposed = super.proposeDimensions();
                const cell = term.renderer?.getMetrics();
                if (proposed && cell && cell.width * 116 <= screen.clientWidth &&
                    cell.height * 36 <= screen.clientHeight) return { cols: 116, rows: 36 };
                return proposed;
            }
        }
        const fit = shell ? new FitAddon() : new TutorialFit();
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

        const send = (text: string) => post({ type: "key", text });
        // Keep escape sequences intact when the virtio receive buffer becomes available.
        const inputQueue = terminalResponseQueue(send, flush => window.setTimeout(flush, 10));
        let zoom = !shell && term.cols < 80 ? waitForTutorFocus(inputQueue.key) : undefined;
        const key = (text: string) => (zoom ?? inputQueue).key(text);
        // Ghostty answers DSR (including cursor position) through onData.
        const reply = terminalReplies(colors, inputQueue.reply);
        let writing = false;
        vm.onmessage = ({ data }) => {
            if (data.error) return failed(new Error(data.error));
            const bytes: Uint8Array = data.bytes;
            reply(bytes);
            writing = true;
            term.write(bytes);
            writing = false;
            // The first DMA buffer was already queued at save time. Wait for
            // Linux to continue the write before signalling a live terminal.
            if (data.pending) return;
            if (zoom && !zoom.output(bytes)) {
                // Keep protocol replies flowing while tmux switches panes.
                // Allow for memory faults during the resize. If neither
                // status nor title confirms focus, discard ambiguous input.
                zoomTimeout ??= window.setTimeout(() => {
                    skippedKeys = zoom?.discard() ?? false;
                    zoom = undefined;
                    startup.output(bytes);
                }, 15000);
                return;
            }
            if (zoom) {
                clearTimeout(zoomTimeout);
                zoom = undefined;
            }
            startup.output(bytes);
        };
        term.onData((text) => {
            if (writing) inputQueue.reply(text);
            else key(text);
        });
        term.onResize(({ cols, rows }) => {
            if (zoom && cols >= 80) {
                clearTimeout(zoomTimeout);
                skippedKeys = zoom.discard();
                zoom = undefined;
            }
            post({ type: "resize", cols, rows });
        });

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
            if (pos) key(`\x1b[<${mouseButton(event)};${pos.col};${pos.row}M`);
        });
        screen.addEventListener("mouseup", (event) => {
            if (event.shiftKey || !term.hasMouseTracking()) return;
            const pos = cell(event);
            if (pos) key(`\x1b[<${mouseButton(event)};${pos.col};${pos.row}m`);
        });
        // The saved tmux client already has focus. Its first real transition
        // is a blur. Avoid waking the editors again when the iframe opens.
        let focused = !shell;
        screen.addEventListener("focus", () => {
            if (!focused && term.hasFocusEvents()) key("\x1b[I");
            focused = true;
        });
        screen.addEventListener("blur", () => {
            if (focused && term.hasFocusEvents()) key("\x1b[O");
            focused = false;
        });

        // Restoring a running program skips its terminal-mode negotiation.
        // Direct zsh uses bracketed paste, tmux also uses mouse reporting.
        term.write(shell ? "\x1b[?2004h" : "\x1b[?1049h\x1b[?2004h\x1b[?1004h\x1b[?1000h\x1b[?1002h\x1b[?1006h");
        // Hand off focus from the sandbox document to Ghostty without
        // waiting for the Linux redraw. Projects can still own page focus.
        if (document.hasFocus()) term.focus();
        window.removeEventListener("keydown", queueKey);
        for (const event of earlyKeys) screen.dispatchEvent(event);
        earlyKeys.length = 0;
        const state = await stateDownload;
        if (!state) return;
        post({ type: "restore", state, cols: term.cols, rows: term.rows }, [state]);
        fit.observeResize();
        const icons = () => loadTerminalIcons(files + "SymbolsNerdFontMono-Regular.ttf").then((loaded) => {
            if (!loaded) return;
            term.options.fontFamily = '"Symbols Nerd Font Mono", ' + term.options.fontFamily;
            fit.fit();
        });
        // Only the tutorial displays editor icons at startup.
        if (shell) window.setTimeout(icons, 2500);
        else void icons();
    }
}
