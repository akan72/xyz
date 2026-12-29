import { loadState, shellEmbedSrc, terminalEmbedSrc } from "./terminal-assets.ts";

type Terminal = {
    figure: HTMLElement;
    start(focus?: boolean): void;
    stop(): void;
    frame(): HTMLIFrameElement | undefined;
    sendState(current: HTMLIFrameElement): Promise<void>;
    focusWhenReady(): boolean;
};
const terminals = new Set<Terminal>();
let resume: Terminal[] = [];

function allowsAutostart() {
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
    return typeof WebAssembly !== "undefined" && !connection?.saveData && !window.matchMedia("(prefers-reduced-data: reduce)").matches;
}

type ShellDownload = { controller: AbortController; state: Promise<ArrayBuffer | null> };

function takeShellDownload(version: string) {
    const script = document.querySelector<HTMLScriptElement & { download?: ShellDownload }>("script[data-shell-version]");
    if (script?.dataset.shellVersion !== version) return;
    const pending = script.download;
    delete script.download;
    return pending;
}

function mount(figure: HTMLElement): Terminal {
    const button = figure.querySelector("button")!;
    const version = figure.dataset.assetVersion ?? "";
    const explore = figure.dataset.explorer === "yes" && (figure.dataset.autostart === "nearby" ||
        new URLSearchParams(location.search).get("mode") === "explore");
    const shell = Boolean(figure.dataset.shellParts) && (figure.dataset.autostart === "nearby" ||
        new URLSearchParams(location.search).get("mode") === "shell");
    const partCount = Number(shell ? figure.dataset.shellParts : figure.dataset.stateParts);
    let frame: HTMLIFrameElement | undefined;
    let download: AbortController | undefined;
    let state: Promise<ArrayBuffer | null> | undefined;
    let observer: IntersectionObserver | undefined;
    let focusWhenReady = false;
    const terminal: Terminal = {
        figure,
        frame: () => frame,
        focusWhenReady: () => focusWhenReady,
        start(focus = false) {
            if (frame) return;
            observer?.disconnect();
            observer = undefined;
            focusWhenReady = focus;
            const current = frame = document.createElement("iframe");
            current.title = "Dotfiles terminal";
            current.setAttribute("sandbox", "allow-scripts");
            current.referrerPolicy = "no-referrer";
            current.src = explore ? "/terminal-explore" : shell ? shellEmbedSrc : terminalEmbedSrc;
            figure.querySelector("figcaption")!.before(current);
            // Fetch public state under the page's origin so it can use the browser
            // cache across new opaque-origin frames. The frame does not choose what to fetch.
            if (!explore && typeof WebAssembly !== "undefined") {
                const early = shell && partCount === 1 ? takeShellDownload(version) : undefined;
                const controller = download = early?.controller ?? new AbortController();
                state = early?.state ?? loadState(version, controller.signal, partCount, shell).catch(() => null);
            }
            if (focus) current.focus();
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
            observer?.disconnect();
            observer = undefined;
            download?.abort();
            download = undefined;
            state = undefined;
            frame?.remove();
            frame = undefined;
            button.textContent = "Start the terminal";
        },
    };
    button.addEventListener("click", () => {
        if (frame) terminal.stop();
        else terminal.start(true);
    });
    if (allowsAutostart()) {
        if (figure.dataset.autostart === "immediate") terminal.start(true);
        else if (figure.dataset.autostart === "nearby" && typeof IntersectionObserver !== "undefined") {
            observer = new IntersectionObserver((entries) => {
                if (observer && figure.isConnected && !figure.closest("[data-outgoing-page]") && allowsAutostart() &&
                    entries.some((entry) => entry.isIntersecting)) terminal.start();
            }, { rootMargin: `${window.innerHeight}px 0px` });
            observer.observe(figure);
        }
    }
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
            (document.activeElement === frame || (terminal.focusWhenReady() &&
                (!document.activeElement || document.activeElement === document.body || document.activeElement === button)))) {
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
