import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { shellEmbedSrc, terminalEmbedSrc } from "../site/scripts/terminal-assets.ts";

const launcher = stripTypeScriptTypes(readFileSync(new URL("../site/scripts/terminal-launcher.ts", import.meta.url), "utf8"))
    .replace(/^import .*\n/, "");

function mount(mode = "projects", saveData = false, reduced = false, wasm = true, shellParts?: string, search = "", explorer?: string, early?: object) {
    const handlers = new Map<string, (event: unknown) => void>();
    const button = { textContent: "Start the terminal", addEventListener: handlers.set.bind(handlers), focus() {} };
    const body = {};
    const frames: string[] = [];
    const sent: unknown[] = [];
    const fetches: number[] = [];
    const shellFetches: boolean[] = [];
    let focused = 0;
    const frame = {
        src: "",
        style: { opacity: "" },
        addEventListener: handlers.set.bind(handlers),
        focus() { focused++; },
        remove() { frames.pop(); },
        setAttribute() {},
        contentWindow: { postMessage(message: unknown) { sent.push(message); } },
    };
    const caption = { before() { frames.push(frame.src); } };
    const elements: Record<string, object> = { button, figcaption: caption };
    const figure = {
        dataset: { autostart: "immediate", embedded: mode === "projects" ? "yes" : undefined, stateParts: "14", assetVersion: "test", shellParts, explorer },
        isConnected: true,
        closest: () => null,
        querySelector: (selector: string) => elements[selector],
    };
    runInNewContext(launcher, {
        AbortController, shellEmbedSrc, terminalEmbedSrc, URLSearchParams,
        location: { search }, WebAssembly: wasm ? WebAssembly : undefined,
        loadState: async (_version: string, _signal: AbortSignal, count: number, shell: boolean, first?: Promise<ArrayBuffer | null>) => {
            if (first) return first;
            fetches.push(count);
            shellFetches.push(shell);
            return new ArrayBuffer(1);
        },
        navigator: { connection: { saveData } },
        window: { innerHeight: 800, matchMedia: () => ({ matches: reduced }), addEventListener: handlers.set.bind(handlers) },
        document: {
            querySelector: (selector: string) => selector === "script[data-terminal-version]" ? early : null,
            body, activeElement: body, createElement: () => frame,
            addEventListener: handlers.set.bind(handlers), querySelectorAll: () => [figure],
        },
    });
    return {
        button, frames, fetches, shellFetches, sent, focused: () => focused,
        opacity: () => frame.style.opacity,
        loaded: () => handlers.get("load")?.(null),
        click: () => handlers.get("click")?.(null),
        message: (data: unknown) => handlers.get("message")?.({ origin: "null", source: frame.contentWindow, data }),
    };
}

test("Projects mounts the tutorial immediately with both alternatives available and leaves focus alone", async () => {
    const app = mount("projects", false, false, true, "1", "", "yes");
    assert.deepEqual(app.frames, [terminalEmbedSrc]);
    assert.deepEqual(app.fetches, [14]);
    assert.deepEqual(app.shellFetches, [false]);
    app.message({ type: "terminal:state-request" });
    await setImmediate();
    assert.deepEqual(app.sent.map(message => (message as { type: string }).type), ["terminal:state-loading", "terminal:state"]);
    app.message("terminal:ready");
    assert.equal(app.focused(), 0);
    app.click();
    assert.deepEqual(app.frames, []);
    assert.equal(app.button.textContent, "Start the terminal");
    app.click();
    assert.deepEqual(app.frames, [terminalEmbedSrc]);
    assert.equal(app.focused(), 0);
    app.message({ type: "terminal:state-request" });
    assert.equal(app.focused(), 1);
});

test("Save-Data and reduced-data prevent autostart but leave the tutorial available", () => {
    for (const mode of ["projects", "terminal"]) {
        for (const [saveData, reduced] of [[true, false], [false, true]]) {
            const app = mount(mode, saveData, reduced, true, "1", "", "yes");
            assert.deepEqual(app.frames, []);
            assert.deepEqual(app.fetches, []);
            app.click();
            assert.deepEqual(app.frames, [terminalEmbedSrc]);
            assert.deepEqual(app.fetches, [14]);
        }
    }
});

test("the dedicated terminal focuses the loaded sandbox before Linux is ready", () => {
    const app = mount("terminal", false, false, true, "1", "", "yes");
    assert.deepEqual(app.frames, [terminalEmbedSrc]);
    assert.equal(app.focused(), 0);
    app.message({ type: "terminal:state-request" });
    assert.equal(app.focused(), 1);
    app.message("terminal:ready");
    assert.equal(app.sent.at(-1), "terminal:focus");
});

test("without WebAssembly the button opens the unsupported message without downloading the snapshot", () => {
    for (const mode of ["projects", "terminal"]) {
        const app = mount(mode, false, false, false);
        assert.deepEqual(app.frames, []);
        assert.deepEqual(app.fetches, []);
        app.click();
        assert.deepEqual(app.frames, [terminalEmbedSrc]);
        assert.deepEqual(app.fetches, []);
    }
});

test("only the direct shell conceals the shared frame until its mode is applied", () => {
    const direct = mount("terminal", false, false, true, "1", "?mode=shell", "yes");
    assert.equal(direct.opacity(), "0");
    assert.equal(direct.focused(), 1);
    direct.loaded();
    assert.equal(direct.opacity(), "");
    for (const path of ["projects", "terminal"]) assert.equal(mount(path).opacity(), "");
});

test("only the dedicated terminal honors explicit mode requests with matching assets", () => {
    const quick = mount("terminal", false, false, true, "4", "?mode=shell", "yes");
    assert.deepEqual(quick.frames, [shellEmbedSrc]);
    assert.deepEqual(quick.fetches, [4]);

    const olderAssets = mount("terminal", false, false, true, undefined, "?mode=shell");
    assert.deepEqual(olderAssets.frames, [terminalEmbedSrc]);
    assert.deepEqual(olderAssets.fetches, [14]);
    for (const query of ["", "?mode=shell", "?mode=explore"]) {
        const app = mount("projects", false, false, true, "1", query, "yes");
        assert.deepEqual(app.frames, [terminalEmbedSrc]);
        assert.deepEqual(app.fetches, [14]);
    }
});

test("the explicit explorer never requests Linux, including after stop and restart", () => {
    const app = mount("terminal", false, false, true, "1", "?mode=explore", "yes");
    assert.deepEqual(app.frames, ["/terminal-explore"]);
    app.message({ type: "terminal:state-request" });
    assert.deepEqual(app.sent, []);
    app.click();
    app.click();
    assert.deepEqual(app.frames, ["/terminal-explore"]);
    assert.deepEqual(app.fetches, []);
});

test("only a matching mode and version consume a head request, which stop aborts", async () => {
    for (const shell of [false, true]) {
        const search = shell ? "?mode=shell" : "";
        const controller = new AbortController();
        const buffer = new ArrayBuffer(8);
        const early = { dataset: { terminalVersion: "test" }, download: { controller, shell, first: Promise.resolve(buffer) } };
        const start = (hint: object) => mount("terminal", false, false, true, "1", search, "yes", hint);
        const expected = [shell ? 1 : 14];
        assert.deepEqual(start({ ...early, dataset: { terminalVersion: "old" } }).fetches, expected);
        assert.deepEqual(start({ ...early, download: { ...early.download, shell: !shell } }).fetches, expected);
        const app = start(early);
        assert.deepEqual(app.fetches, []);
        app.message({ type: "terminal:state-request" });
        await setImmediate();
        assert.equal((app.sent.at(-1) as { buffer: ArrayBuffer }).buffer, buffer);
        app.click();
        assert.ok(controller.signal.aborted);
        app.click();
        assert.deepEqual(app.fetches, expected);
    }
});

test("early transfers start the first tutorial part on both pages and respect explicit choices", () => {
    const source = readFileSync(new URL("../site/components/TerminalPreload.astro", import.meta.url), "utf8");
    const early = source.match(/<script [^>]*data-terminal-version[^>]*>([\s\S]*?)<\/script>/)![1];
    const calls: string[] = [];
    function visit(search: string, saveData = false, reduced = false, wasm = true, embedded?: string) {
        runInNewContext(early, {
            AbortController, URLSearchParams, WebAssembly: wasm ? WebAssembly : undefined,
            document: { currentScript: { dataset: { terminalVersion: "v1", stateParts: "10", shellParts: "1", explorer: "yes", embedded } } },
            location: { search }, navigator: { connection: { saveData } },
            matchMedia: () => ({ matches: reduced }),
            fetch: (url: string, options: RequestInit) => {
                calls.push(url);
                assert.equal(options.credentials, "omit");
                return Promise.resolve(new Response("state"));
            },
        });
    }
    visit("?mode=explore");
    for (const mode of ["", "?mode=shell"]) {
        visit(mode, true);
        visit(mode, false, true);
        visit(mode, false, false, false);
    }
    assert.deepEqual(calls, []);
    visit("");
    visit("?mode=explore", false, false, true, "yes");
    visit("?mode=shell");
    assert.deepEqual(calls, ["state", "state", "shell"].map(name => `/terminal-assets/${name}/part-000?v=v1`));
});
