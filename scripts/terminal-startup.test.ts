import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchBuffer } from "../site/scripts/terminal-assets.ts";
import { hasWebAssembly, loadTerminalIcons, startupFailureMessage, waitForGuestOutput, waitForTutorFocus } from "../site/scripts/terminal-startup.ts";

test("a rejected icon font download does not reject terminal startup", async (t) => {
    const savedFontFace = Object.getOwnPropertyDescriptor(globalThis, "FontFace");
    const load = t.mock.fn(async () => { throw new Error("Font download failed"); });
    Object.defineProperty(globalThis, "FontFace", {
        configurable: true,
        value: class { load = load; },
    });
    t.after(() => {
        if (savedFontFace) Object.defineProperty(globalThis, "FontFace", savedFontFace);
        else Reflect.deleteProperty(globalThis, "FontFace");
    });
    assert.equal(await loadTerminalIcons("/terminal-assets/SymbolsNerdFontMono-Regular.ttf"), false);
    assert.equal(load.mock.callCount(), 1);
});

test("icon font loading resolves only after the downloaded face is registered", async (t) => {
    const face = Promise.withResolvers<FontFace>();
    const originals = ["FontFace", "document"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    t.after(() => {
        for (const [key, descriptor] of originals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    });
    const add = t.mock.fn();
    Object.defineProperty(globalThis, "FontFace", { configurable: true, value: class { load = () => face.promise; } });
    Object.defineProperty(globalThis, "document", { configurable: true, value: { fonts: { add } } });
    const loading = loadTerminalIcons("/terminal-assets/SymbolsNerdFontMono-Regular.ttf");
    assert.equal(add.mock.callCount(), 0);
    const font = {} as FontFace;
    face.resolve(font);
    assert.equal(await loading, true);
    assert.deepEqual(add.mock.calls[0].arguments, [font]);
});

test("guest output reports readiness once and clears the timeout", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ready = t.mock.fn();
    const timedOut = t.mock.fn();
    const startup = waitForGuestOutput(ready, timedOut);
    startup.output(new Uint8Array(0));
    assert.equal(ready.mock.callCount(), 0);
    startup.output(Uint8Array.of(65));
    startup.output(Uint8Array.of(66));
    t.mock.timers.tick(45_000);
    assert.equal(ready.mock.callCount(), 1);
    assert.equal(timedOut.mock.callCount(), 0);
});

test("split terminal controls and whitespace do not report readiness before printable guest output", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ready = t.mock.fn();
    const startup = waitForGuestOutput(ready, t.mock.fn());
    const encode = (text: string) => new TextEncoder().encode(text);
    for (const chunk of [
        "\r\n\t\x07 \x7f\u200b", "\x1b", "[?2026", "$p\x1b(", "B",
        "\x1b]0;tmux window title", "\x07\x1b]8;;https://example.com\x1b", "\\",
        "\x1bP+q", "5463\x1b", "\\\x1b_private data\x1b\\",
        "\x9b?25h\x9d0;title\x9c", "\x1b[2\x18", "\x1b[m  ",
    ]) {
        startup.output(encode(chunk));
        assert.equal(ready.mock.callCount(), 0);
    }
    const glyph = encode("界");
    startup.output(glyph.subarray(0, 2));
    assert.equal(ready.mock.callCount(), 0);
    startup.output(glyph.subarray(2));
    assert.equal(ready.mock.callCount(), 1);
});

test("a silent guest times out without reporting readiness and can recover on output", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ready = t.mock.fn();
    const timedOut = t.mock.fn();
    const startup = waitForGuestOutput(ready, timedOut);
    t.mock.timers.tick(44_999);
    assert.equal(timedOut.mock.callCount(), 0);
    t.mock.timers.tick(1);
    assert.equal(timedOut.mock.callCount(), 1);
    assert.equal(ready.mock.callCount(), 0);
    startup.output(Uint8Array.of(65));
    assert.equal(ready.mock.callCount(), 1);
});

test("after a hard startup failure neither a timeout nor late output updates readiness", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ready = t.mock.fn();
    const timedOut = t.mock.fn();
    const startup = waitForGuestOutput(ready, timedOut);
    startup.cancel();
    startup.output(Uint8Array.of(65));
    t.mock.timers.tick(45_000);
    assert.equal(ready.mock.callCount(), 0);
    assert.equal(timedOut.mock.callCount(), 0);
});

test("startup detects when WebAssembly is turned off", () => {
    assert.equal(hasWebAssembly(), true);
    assert.equal(hasWebAssembly({}), false);
});

test("a startup failure names the error", () => {
    assert.equal(
        startupFailureMessage(new RangeError("Out of memory")),
        "The terminal couldn't start (RangeError: Out of memory). Stop it and try again.",
    );
    assert.equal(startupFailureMessage(undefined), "The terminal couldn't start. Stop it and try again.");
});

test("a failed asset download names the file", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => { throw new TypeError("Load failed"); });
    await assert.rejects(fetchBuffer("/terminal-assets/seabios.bin?v=abc"), {
        name: "TypeError",
        message: "Load failed for /terminal-assets/seabios.bin",
    });
    assert.equal(fetch.mock.callCount(), 3);
});

test("a dropped asset download is retried", async (t) => {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
        calls++;
        if (calls === 1) throw new TypeError("Load failed");
        return new Response("bios");
    });
    assert.equal(new TextDecoder().decode(await fetchBuffer("/terminal-assets/seabios.bin")), "bios");
    assert.equal(calls, 2);
});

test("an HTTP error is not retried", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
    await assert.rejects(fetchBuffer("/terminal-assets/missing.bin?v=abc"), {
        message: "Terminal download failed: 404 for /terminal-assets/missing.bin",
    });
    assert.equal(fetch.mock.callCount(), 1);
});

test("early phone input reaches Vim once, after tmux zooms the tutorial", () => {
    const sent: string[] = [];
    const zoom = waitForTutorFocus(text => sent.push(text));
    const bytes = (text: string) => new TextEncoder().encode(text);
    zoom.key("2");
    assert.equal(zoom.output(bytes("Welcome to the Neovim Tutorial  0:dotfiles*")), false);
    zoom.key("j");
    assert.equal(zoom.output(bytes("\x1b[K0:dotfil")), false);
    assert.deepEqual(sent, []);
    assert.equal(zoom.output(bytes("es*Z\x1b[K")), true);
    zoom.key("k");
    assert.equal(zoom.output(bytes("0:dotfiles*Z")), true);
    assert.deepEqual(sent, ["2j", "k"]);
});

test("a narrow phone can confirm focus from the tmux title after the status changes", () => {
    const sent: string[] = [];
    const zoom = waitForTutorFocus(text => sent.push(text));
    const bytes = (text: string) => new TextEncoder().encode(text);
    zoom.key("j");
    assert.equal(zoom.output(bytes("\x1b]0;0:dotfiles*\x07")), false);
    assert.equal(zoom.output(bytes("\x1b]0;0:dotfiles*")), false);
    assert.deepEqual(sent, []);
    assert.equal(zoom.output(bytes("Z\x07")), true);
    assert.deepEqual(sent, ["j"]);
});

test("a layout change discards queued editor input before returning to zsh", () => {
    const sent: string[] = [];
    const zoom = waitForTutorFocus(text => sent.push(text));
    zoom.key(":q!\r");
    assert.equal(zoom.discard(), true);
    zoom.key("ls\r");
    assert.deepEqual(sent, ["ls\r"]);
});
