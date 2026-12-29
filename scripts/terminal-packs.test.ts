import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPackLoader, loadStartupState, loadState, parentStartup, terminalEmbedSrc } from "../site/scripts/terminal-assets.ts";
import { prepareFreshMemory } from "../site/scripts/terminal-memory.ts";
import { packFiles } from "../terminal/pack-files.mjs";

test("snapshot fetches use one version, omit credentials and preserve slice order", async (t) => {
    const controller = new AbortController();
    const fetched: string[] = [];
    let finishFirst: (response: Response) => void;
    t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
        assert.equal(options.credentials, "omit");
        assert.equal(options.priority, "low");
        assert.equal(options.signal, controller.signal);
        const [part, query] = url.split("/").at(-1)!.split("?");
        assert.equal(query, "v=test-version");
        fetched.push(part);
        if (part === "part-000") return new Promise<Response>((resolve) => { finishFirst = resolve; });
        if (part === "count.json") return Response.json(3);
        if (part === "part-001") return new Response("middle");
        finishFirst(new Response("start"));
        return new Response("end");
    });
    assert.equal(new TextDecoder().decode(await loadState("test-version", controller.signal)), "startmiddleend");
    assert.deepEqual(fetched, ["part-000", "count.json", "part-001", "part-002"]);
});

test("a standalone frame starts every part without requesting count.json when HTML supplies the count", async (t) => {
    const first = Promise.withResolvers<Response>();
    const fetch = t.mock.method(globalThis, "fetch", (url: string) => {
        if (url.endsWith("part-000?v=current")) return first.promise;
        assert.ok(url.endsWith("part-001?v=current"));
        return Promise.resolve(new Response("end"));
    });
    const frame = {} as Window;
    Object.assign(frame, { parent: frame });
    const state = loadStartupState(frame, "current", 2);
    assert.equal(fetch.mock.callCount(), 2);
    first.resolve(new Response("start"));
    assert.equal(new TextDecoder().decode(await state), "startend");
});

test("missing parent snapshot falls back once and ignores a late message", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const origin = "https://example.com";
    const parent = Object.assign(new EventTarget(), { postMessage() {} });
    const frame = Object.assign(new EventTarget(), { parent, location: { origin, search: parentStartup } });
    const removeListener = t.mock.method(frame, "removeEventListener");
    const part = Promise.withResolvers<Response>();
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
        url.endsWith("count.json?v=test-version") ? Response.json(1) : part.promise);

    const state = loadStartupState(frame as unknown as Window, "test-version");
    t.mock.timers.tick(4999);
    assert.equal(fetch.mock.callCount(), 0);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(removeListener.mock.callCount(), 1);
    assert.equal(fetch.mock.callCount(), 2);
    frame.dispatchEvent(Object.assign(new Event("message"), {
        source: parent, origin, data: { type: "terminal:state", version: "test-version", buffer: new ArrayBuffer(0) },
    }));
    part.resolve(new Response("fallback"));
    assert.equal(new TextDecoder().decode(await state), "fallback");
    assert.equal(fetch.mock.callCount(), 2);
});

test("a parent still downloading the snapshot keeps the frame from downloading it again", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const origin = "https://example.com";
    const parent = Object.assign(new EventTarget(), { postMessage() {} });
    const frame = Object.assign(new EventTarget(), { parent, location: { origin, search: parentStartup } });
    const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected frame download"); });
    const request = t.mock.method(parent, "postMessage");
    const state = loadStartupState(frame as unknown as Window, "current");
    assert.deepEqual(request.mock.calls[0].arguments, [{ type: "terminal:state-request" }, "*"]);
    frame.dispatchEvent(Object.assign(new Event("message"), {
        source: parent, origin, data: { type: "terminal:state-loading", version: "current" },
    }));
    t.mock.timers.tick(60_000);
    const buffer = new ArrayBuffer(1);
    frame.dispatchEvent(Object.assign(new Event("message"), {
        source: parent, origin, data: { type: "terminal:state", version: "current", buffer },
    }));
    assert.equal(await state, buffer);
    assert.equal(fetch.mock.callCount(), 0);
});

test("the scheduling API fragment leaves the parent snapshot transfer enabled", async (t) => {
    const origin = "https://example.com";
    const location = new URL(terminalEmbedSrc, origin);
    assert.equal(location.pathname, "/terminal-embed");
    assert.equal(location.hash, "#use-scheduling-api");
    const parent = Object.assign(new EventTarget(), { postMessage() {} });
    const frame = Object.assign(new EventTarget(), { parent, location });
    const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected frame download"); });
    const state = loadStartupState(frame as unknown as Window, "current");
    const buffer = new ArrayBuffer(1);
    frame.dispatchEvent(Object.assign(new Event("message"), {
        source: parent, origin, data: { type: "terminal:state", version: "current", buffer },
    }));
    assert.equal(await state, buffer);
    assert.equal(fetch.mock.callCount(), 0);
});

test("iframe rejects a parent snapshot from a different asset version", async (t) => {
    const origin = "https://example.com";
    const parent = Object.assign(new EventTarget(), { postMessage() {} });
    const frame = Object.assign(new EventTarget(), { parent, location: { origin, search: parentStartup } });
    t.mock.method(globalThis, "fetch", async (url: string) => {
        assert.ok(url.endsWith("?v=current"));
        return url.includes("/count.json") ? Response.json(1) : new Response("current");
    });

    const state = loadStartupState(frame as unknown as Window, "current");
    frame.dispatchEvent(Object.assign(new Event("message"), {
        source: parent, origin, data: { type: "terminal:state", version: "old", buffer: new ArrayBuffer(0) },
    }));
    assert.equal(new TextDecoder().decode(await state), "current");
});

test("startup pack stays resident while other packs cycle through the cache", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response("file"));
    const load = createPackLoader("/packs/", "test-version");
    const startup = load("startup-0.bin");
    for (let i = 0; i < 4; i++) await load(`fs-${i}.bin`);
    assert.equal(load("startup-0.bin"), startup);
    assert.equal(fetch.mock.callCount(), 5);
    assert.equal(fetch.mock.calls[0].arguments[0], "/packs/startup-0.bin?v=test-version");
    await load("fs-0.bin");
    assert.equal(fetch.mock.callCount(), 6);
});

test("terminal chunks retain every file without duplicating hot files", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "terminal-packs-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const flat = join(dir, "flat"), packs = join(dir, "packs");
    mkdirSync(flat);
    mkdirSync(packs);
    const files = {
        "redraw.zst": Buffer.from("prompt redraw"),
        "nvim.zst": Buffer.from("hot file"),
        "shared.zst": Buffer.from("shared"),
        "cold.zst": Buffer.alloc(2 * 1024 ** 2 - 1, 0xaa),
        "other.zst": Buffer.from("another cold file"),
    };
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(flat, name), bytes);
    packFiles(flat, packs, [
        { name: "startup", files: ["redraw.zst"] },
        { name: "shell", files: ["redraw.zst"] },
        { name: "nvim", files: ["nvim.zst", "shared.zst"] },
        { name: "tmux", files: ["shared.zst"] },
    ], []);

    const index: Record<string, [string, number, number]> = JSON.parse(readFileSync(join(packs, "index.json"), "utf8"));
    assert.deepEqual(Object.keys(index).sort(), Object.keys(files).sort());
    assert.equal(index["redraw.zst"][0], "startup-0.bin");
    assert.deepEqual(readdirSync(packs).sort(), ["fs-0.bin", "fs-1.bin", "index.json", "nvim-0.bin", "startup-0.bin"]);
    for (const [name, bytes] of Object.entries(files)) {
        const [file, offset, length] = index[name];
        assert.deepEqual(readFileSync(join(packs, file)).subarray(offset, offset + length), bytes);
    }
});

test("quick shell selects only its own fixed directory, including fallback", async (t) => {
    const paths: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
        paths.push(url);
        assert.equal(options.credentials, "omit");
        if (url.includes("count.json")) return Response.json(2);
        return new Response(url.includes("000") ? "a" : "b");
    });
    const frame = {} as Window;
    Object.assign(frame, { parent: frame });
    const buffer = await loadStartupState(frame, "fresh", undefined, true);
    assert.equal(new TextDecoder().decode(buffer), "ab");
    assert.deepEqual(paths, ["part-000", "count.json", "part-001"].map(p => "/terminal-assets/shell/" + p + "?v=fresh"));
});

test("count metadata cannot trigger an unbounded download", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(100000));
    await assert.rejects(loadState("x", undefined, undefined, true), /Invalid terminal part count/);
    assert.equal(fetch.mock.callCount(), 2);
});

test("snapshot downloads leave room for the frame and reassemble out-of-order parts", async (t) => {
    const parts = Array.from({ length: 7 }, () => Promise.withResolvers<Response>());
    let active = 0, peak = 0;
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
        const index = Number(url.split("-").at(-1));
        peak = Math.max(peak, ++active);
        const response = await parts[index].promise;
        active--;
        return response;
    });
    const state = loadState("", undefined, parts.length, true);
    assert.equal(fetch.mock.callCount(), 3);
    for (const index of [2, 3, 4, 1, 6, 0, 5]) {
        parts[index].resolve(new Response(String(index)));
        await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.equal(new TextDecoder().decode(await state), "0123456");
    assert.equal(peak, 3);
    assert.equal(fetch.mock.callCount(), parts.length);
});

test("fresh RAM clears firmware, leaves neighboring bytes alone and restores v86 on failure", async () => {
    const bytes = new Uint8Array(32).fill(0xff);
    const mem8 = bytes.subarray(4, 28);
    mem8.fill(0, 4, 12);
    const zero = (start: number, size: number) => { mem8.fill(0, start, start + size); };
    const cpu = { mem8, zero_memory: zero };
    const restore = prepareFreshMemory(cpu);
    assert.deepEqual(mem8, new Uint8Array(24));
    await assert.rejects(restore(async () => {
        cpu.zero_memory(0, mem8.length);
        assert.deepEqual(mem8, new Uint8Array(24));
        assert.equal(bytes[3], 0xff);
        assert.equal(bytes[28], 0xff);
        mem8.fill(42);
        cpu.zero_memory(1, 2);
        assert.deepEqual([...mem8.slice(0, 4)], [42, 0, 0, 42]);
        throw new Error("bad state");
    }), /bad state/);
    assert.equal(cpu.zero_memory, zero);
});

test("a new allocation or a second clear still goes through v86", async () => {
    let calls = 0;
    const cpu = {
        mem8: new Uint8Array(16),
        zero_memory(start: number, size: number) {
            this.mem8.fill(0, start, start + size);
            calls++;
        },
    };
    const restore = prepareFreshMemory(cpu);
    await restore(async () => {
        cpu.zero_memory(0, 16);
        assert.equal(calls, 0);
        cpu.mem8.fill(5);
        cpu.zero_memory(0, 16);
        assert.equal(calls, 1);
        assert.deepEqual(cpu.mem8, new Uint8Array(16));
    });
    const another = prepareFreshMemory(cpu);
    cpu.mem8 = new Uint8Array(16).fill(4);
    await another(async () => cpu.zero_memory(0, 16));
    assert.equal(calls, 2);
    assert.deepEqual(cpu.mem8, new Uint8Array(16));
});

test("a failed transfer stops the queue from starting more snapshot parts", async (t) => {
    const pending = Promise.withResolvers<Response>();
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
        url.endsWith("part-001") ? new Response(null, { status: 404 }) : pending.promise);
    await assert.rejects(loadState("", undefined, 10), /404/);
    pending.resolve(new Response("part"));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(fetch.mock.callCount(), 3);
});

test("a multipart tutorial reuses the head request and recovers from an early failure", async (t) => {
    const calls: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
        calls.push(url);
        return new Response(url.includes("part-000") ? "retry" : "tail");
    });
    const first = new TextEncoder().encode("head").buffer;
    const load = (part: ArrayBuffer | null) => loadState("v1", undefined, 2, false, Promise.resolve(part));
    assert.equal(new TextDecoder().decode(await load(first)), "headtail");
    assert.deepEqual(calls, ["/terminal-assets/state/part-001?v=v1"]);
    assert.equal(new TextDecoder().decode(await load(null)), "retrytail");
    assert.equal(calls.filter(url => url.includes("part-000")).length, 1);
});
