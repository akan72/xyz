import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { terminalEmbedSrc } from "../site/scripts/terminal-assets.ts";

const launcher = stripTypeScriptTypes(readFileSync(new URL("../site/scripts/terminal-launcher.ts", import.meta.url), "utf8"))
    .replace(/^import .*\n/, "");

function mount(mode = "nearby", saveData = false, reduced = false, wasm = true) {
    const handlers = new Map<string, (event: unknown) => void>();
    const button = { textContent: "Start the terminal", addEventListener: handlers.set.bind(handlers), focus() {} };
    const hint = { hidden: true };
    const body = {};
    const frames: string[] = [];
    const sent: unknown[] = [];
    const fetches: number[] = [];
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
    const elements: Record<string, object> = { button, ".keyboard-hint": hint, figcaption: caption };
    const figure = {
        dataset: { autostart: mode, stateParts: "14", assetVersion: "test" },
        isConnected: true,
        closest: () => null,
        querySelector: (selector: string) => elements[selector],
    };
    runInNewContext(launcher, {
        AbortController, terminalEmbedSrc, WebAssembly: wasm ? WebAssembly : undefined,
        loadState: async (_version: string, _signal: AbortSignal, count: number) => { fetches.push(count); return new ArrayBuffer(1); },
        navigator: { connection: { saveData } },
        window: { innerHeight: 800, matchMedia: () => ({ matches: reduced }), addEventListener: handlers.set.bind(handlers) },
        document: {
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
        button, frames, fetches, sent, focused: () => focused, disconnected: () => disconnected,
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
