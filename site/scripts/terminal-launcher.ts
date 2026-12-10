import { loadState, terminalEmbedSrc } from "./terminal-assets.ts";

type Terminal = {
    figure: HTMLElement;
    start(): void;
    stop(): void;
    frame(): HTMLIFrameElement | undefined;
    sendState(current: HTMLIFrameElement): Promise<void>;
};
const terminals = new Set<Terminal>();
let resume: Terminal[] = [];

function mount(figure: HTMLElement): Terminal {
    const button = figure.querySelector("button")!;
    const hint = figure.querySelector<HTMLElement>(".keyboard-hint")!;
    const version = figure.dataset.assetVersion ?? "";
    let frame: HTMLIFrameElement | undefined;
    let download: AbortController | undefined;
    let state: Promise<ArrayBuffer | null> | undefined;
    const terminal: Terminal = {
        figure,
        frame: () => frame,
        start() {
            if (frame) return;
            const current = frame = document.createElement("iframe");
            const controller = download = new AbortController();
            // Fetch public state under the page's origin so it can use the browser
            // cache across new opaque-origin frames. The frame does not choose what to fetch.
            state = loadState(version, controller.signal).catch(() => null);
            current.title = "Dotfiles terminal";
            current.setAttribute("sandbox", "allow-scripts");
            current.referrerPolicy = "no-referrer";
            current.src = terminalEmbedSrc;
            figure.querySelector("figcaption")!.before(current);
            current.focus();
            hint.hidden = false;
            button.textContent = "Stop the terminal";
        },
        // The frame asks as soon as it starts, so it waits for this download instead of starting its own.
        async sendState(current) {
            const pending = state;
            state = undefined;
            if (!pending) return;
            current.contentWindow?.postMessage({ type: "terminal:state-loading", version }, "*");
            const buffer = await pending;
            if (frame === current) current.contentWindow?.postMessage(
                { type: "terminal:state", version, buffer }, "*", buffer ? [buffer] : [],
            );
        },
        stop() {
            download?.abort();
            download = undefined;
            state = undefined;
            frame?.remove();
            frame = undefined;
            hint.hidden = true;
            button.textContent = "Start the terminal";
        },
    };
    button.addEventListener("click", () => {
        if (frame) terminal.stop();
        else terminal.start();
    });
    return terminal;
}

// Stops terminals on the page page-navigation.js is fading out, and mounts the incoming page's
function mountAll() {
    for (const terminal of terminals) {
        if (!terminal.figure.isConnected || terminal.figure.closest("[data-outgoing-page]")) {
            terminal.stop();
            terminals.delete(terminal);
        }
    }
    for (const figure of document.querySelectorAll<HTMLElement>(".terminal-figure[data-asset-version]:not([data-mounted])")) {
        if (figure.closest("[data-outgoing-page]")) continue;
        figure.dataset.mounted = "";
        const terminal = mount(figure);
        terminals.add(terminal);
        if (figure.hasAttribute("data-autostart")) terminal.start();
    }
}

window.addEventListener("message", (event) => {
    if (event.origin !== "null") return;
    for (const terminal of terminals) {
        const frame = terminal.frame();
        if (!frame || event.source !== frame.contentWindow) continue;
        if (event.data?.type === "terminal:state-request") {
            void terminal.sendState(frame);
            return;
        }
        const button = terminal.figure.querySelector("button")!;
        if (event.data === "terminal:release-focus") {
            button.focus();
        } else if (event.data === "terminal:ready" &&
            (!document.activeElement || document.activeElement === document.body ||
                document.activeElement === button || document.activeElement === frame)) {
            frame.focus();
            frame.contentWindow?.postMessage("terminal:focus", "*");
        }
    }
});
window.addEventListener("pagehide", () => {
    resume = [...terminals].filter((terminal) => terminal.frame());
    for (const terminal of resume) terminal.stop();
});
window.addEventListener("pageshow", (event) => {
    if (event.persisted) for (const terminal of resume) terminal.start();
    resume = [];
});

mountAll();
document.addEventListener("xyz:navigated", mountAll);
