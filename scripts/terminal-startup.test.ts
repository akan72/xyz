import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTerminalIcons, waitForGuestOutput } from "../site/scripts/terminal-startup.ts";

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
    await loadTerminalIcons("/terminal-assets/SymbolsNerdFontMono-Regular.ttf");
    assert.equal(load.mock.callCount(), 1);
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
