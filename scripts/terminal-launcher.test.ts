import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { shellEmbedSrc, terminalEmbedSrc } from "../site/scripts/terminal-assets.ts";

const launcher = stripTypeScriptTypes(readFileSync(new URL("../site/scripts/terminal-launcher.ts", import.meta.url), "utf8"))
    .replace(/^import .*\n/, "");

function mount(mode = "nearby", saveData = false, reduced = false, wasm = true, shellParts?: string, search = "", explorer?: string, early?: object) {
    const handlers = new Map<string, (event: unknown) => void>();
    const button = { textContent: "Start the terminal", addEventListener: handlers.set.bind(handlers), focus() {} };
    const body = {};
    const frames: string[] = [];
    const sent: unknown[] = [];
    const fetches: number[] = [];
    const shellFetches: boolean[] = [];
    let focused = 0;
    let disconnected = 0;
    let intersect: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
    const frame = {
        src: "",
        focus() { focused++; },
        remove() { frames.pop(); },
        setAttribute() {},
        contentWindow: { postMessage(message: unknown) { sent.push(message); } },
    };
    const caption = { before() { frames.push(frame.src); } };
    const elements: Record<string, object> = { button, figcaption: caption };
    const figure = {
        dataset: { autostart: mode, stateParts: "14", assetVersion: "test", shellParts, explorer },
        isConnected: true,
        closest: () => null,
        querySelector: (selector: string) => elements[selector],
    };
    runInNewContext(launcher, {
        AbortController, shellEmbedSrc, terminalEmbedSrc, URLSearchParams,
        location: { search }, WebAssembly: wasm ? WebAssembly : undefined,
        loadState: async (_version: string, _signal: AbortSignal, count: number, shell: boolean) => {
            fetches.push(count);
            shellFetches.push(shell);
            return new ArrayBuffer(1);
        },
        navigator: { connection: { saveData } },
        window: { innerHeight: 800, matchMedia: () => ({ matches: reduced }), addEventListener: handlers.set.bind(handlers) },
        document: {
            querySelector: (selector: string) => selector === "script[data-shell-version]" ? early : null,
            body, activeElement: body, createElement: () => frame,
            addEventListener: handlers.set.bind(handlers), querySelectorAll: () => [figure],
        },
        IntersectionObserver: class {
            constructor(callback: typeof intersect, { rootMargin }: { rootMargin: string }) {
                assert.equal(rootMargin, "800px 0px");
                intersect = callback;
            }
            observe() {}
            disconnect() { disconnected++; }
        },
    });
    return {
        button, frames, fetches, shellFetches, sent, focused: () => focused, disconnected: () => disconnected,
        isObserved: () => !!intersect,
        intersect: (isIntersecting: boolean) => intersect?.([{ isIntersecting }]),
        click: () => handlers.get("click")?.(null),
        message: (data: unknown) => handlers.get("message")?.({ origin: "null", source: frame.contentWindow, data }),
    };
}

test("the nearby terminal starts once without stealing focus and shares the snapshot", async () => {
    const app = mount();
    app.intersect(false);
    assert.deepEqual(app.frames, []);
    app.intersect(true);
    assert.deepEqual(app.frames, [terminalEmbedSrc]);
    assert.deepEqual(app.fetches, [14]);
    assert.equal(app.disconnected(), 1);
    app.message({ type: "terminal:state-request" });
    await setImmediate();
    assert.deepEqual(app.sent.map(message => (message as { type: string }).type), ["terminal:state-loading", "terminal:state"]);
    app.message("terminal:ready");
    assert.equal(app.focused(), 0);
    app.click();
    app.intersect(true);
    assert.deepEqual(app.frames, []);
    assert.equal(app.button.textContent, "Start the terminal");
    app.click();
    assert.deepEqual(app.frames, [terminalEmbedSrc]);
    assert.equal(app.focused(), 1);
});

test("Save-Data and reduced-data prevent autostart but leave the button usable", () => {
    for (const mode of ["nearby", "immediate"]) {
        for (const [saveData, reduced] of [[true, false], [false, true]]) {
            const app = mount(mode, saveData, reduced);
            assert.equal(app.isObserved(), false);
            assert.deepEqual(app.fetches, []);
            app.click();
            assert.deepEqual(app.fetches, [14]);
        }
    }
});

test("the dedicated terminal starts immediately and focuses shell input when ready", () => {
    const app = mount("immediate");
    assert.deepEqual(app.frames, [terminalEmbedSrc]);
    assert.equal(app.focused(), 1);
    app.message("terminal:ready");
    assert.deepEqual(app.sent, ["terminal:focus"]);
});

test("without WebAssembly the button opens the unsupported message without downloading the snapshot", () => {
    for (const mode of ["nearby", "immediate"]) {
        const app = mount(mode, false, false, false);
        assert.equal(app.isObserved(), false);
        assert.deepEqual(app.frames, []);
        assert.deepEqual(app.fetches, []);
        app.click();
        assert.deepEqual(app.frames, [terminalEmbedSrc]);
        assert.deepEqual(app.fetches, []);
    }
});

test("Without an explorer Projects defaults to the quick shell while the dedicated terminal opts into it", () => {
    const nearby = mount("nearby", false, false, true, "4");
    nearby.intersect(true);
    assert.deepEqual(nearby.frames, [shellEmbedSrc]);
    assert.deepEqual(nearby.fetches, [4]);
    assert.deepEqual(nearby.shellFetches, [true]);

    const tutorial = mount("immediate", false, false, true, "4");
    assert.deepEqual(tutorial.frames, [terminalEmbedSrc]);
    assert.deepEqual(tutorial.shellFetches, [false]);

    const quick = mount("immediate", false, false, true, "4", "?mode=shell");
    assert.deepEqual(quick.frames, [shellEmbedSrc]);
    assert.deepEqual(quick.fetches, [4]);

    const olderAssets = mount("immediate", false, false, true, undefined, "?mode=shell");
    assert.deepEqual(olderAssets.frames, [terminalEmbedSrc]);
    assert.deepEqual(olderAssets.fetches, [14]);
});

test("the explorer never requests a Linux snapshot, including after stop and restart", () => {
    const projects = mount("nearby", false, false, true, "9", "", "yes");
    projects.intersect(true);
    assert.deepEqual(projects.frames, ["/terminal-explore"]);
    projects.message({ type: "terminal:state-request" });
    assert.deepEqual(projects.sent, []);
    projects.click();
    projects.click();
    assert.deepEqual(projects.frames, ["/terminal-explore"]);
    assert.deepEqual(projects.fetches, []);

    const selected = mount("immediate", false, false, true, "9", "?mode=explore", "yes");
    assert.deepEqual(selected.frames, ["/terminal-explore"]);
    assert.deepEqual(selected.fetches, []);
    const linux = mount("immediate", false, false, true, "9", "?mode=shell", "yes");
    assert.deepEqual(linux.frames, [shellEmbedSrc]);
    assert.deepEqual(linux.fetches, [9]);
    const saver = mount("nearby", true, false, true, "9", "", "yes");
    assert.deepEqual(saver.frames, []);
    saver.click();
    assert.deepEqual(saver.frames, ["/terminal-explore"]);
});

test("the shell consumes its page download exactly once and stops it with the frame", async () => {
    const controller = new AbortController();
    const buffer = new ArrayBuffer(8);
    const early = { dataset: { shellVersion: "test" }, download: { controller, state: Promise.resolve(buffer) } };
    const app = mount("immediate", false, false, true, "1", "?mode=shell", "yes", early);
    assert.deepEqual(app.fetches, []);
    app.message({ type: "terminal:state-request" });
    await setImmediate();
    assert.equal((app.sent.at(-1) as { buffer: ArrayBuffer }).buffer, buffer);
    app.click();
    assert.ok(controller.signal.aborted);
    app.click();
    assert.deepEqual(app.fetches, [1]);
    const stale = { dataset: { shellVersion: "old" }, download: { controller, state: Promise.resolve(buffer) } };
    assert.deepEqual(mount("immediate", false, false, true, "1", "?mode=shell", "yes", stale).fetches, [1]);
});

test("the early request respects data preferences and only fetches a versioned single-part shell", () => {
    const source = readFileSync(new URL("../site/pages/terminal.astro", import.meta.url), "utf8");
    const early = source.match(/<script [^>]*data-shell-version[^>]*>([\s\S]*?)<\/script>/)![1];
    const calls: string[] = [];
    function visit(search: string, saveData = false, reduced = false, wasm = true, shellVersion = "v1") {
        runInNewContext(early, {
            AbortController, URLSearchParams, WebAssembly: wasm ? WebAssembly : undefined,
            document: { currentScript: { dataset: { shellVersion } } },
            location: { search }, navigator: { connection: { saveData } },
            matchMedia: () => ({ matches: reduced }),
            fetch: (url: string, options: RequestInit) => {
                calls.push(url);
                assert.equal(options.credentials, "omit");
                return Promise.resolve(new Response("state"));
            },
        });
    }
    visit("");
    visit("?mode=explore");
    visit("?mode=shell", true);
    visit("?mode=shell", false, true);
    visit("?mode=shell", false, false, false);
    visit("?mode=shell", false, false, true, "");
    assert.deepEqual(calls, []);
    visit("?mode=shell");
    assert.deepEqual(calls, ["/terminal-assets/shell/part-000?v=v1"]);
});
