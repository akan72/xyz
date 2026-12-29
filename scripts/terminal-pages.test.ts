import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { initialPrompt } from "../site/scripts/terminal-input.ts";
import { trackAllocation } from "../site/scripts/terminal-memory.ts";
import { pageSize, snapshotMemory } from "../terminal/pages.ts";
import { restoreDisk, type ShellDisk } from "../terminal/shell-fs.ts";
import { resumeConsole, startupKeys } from "../terminal/tutorial.ts";

test("the fresh heap scan covers old allocator bytes and falls back if the allocation changed", async () => {
    const memory = new WebAssembly.Memory({ initial: 32 });
    const start = 64 * 1024;
    const size = 3 << 20;
    const oldEnd = memory.buffer.byteLength;
    new Uint8Array(memory.buffer).fill(73);
    const tracked = trackAllocation(async () => ({
        memory, allocate_memory() { memory.grow(20); return start; },
    }));
    const wasm = await tracked.wasm({});
    assert.equal(wasm.allocate_memory(size), start);
    const mem8 = new Uint8Array(memory.buffer, start, size);
    assert.equal(mem8[oldEnd - start - 1], 73);
    assert.equal(mem8[oldEnd - start], 0);
    const cpu = { mem8, zero_memory(_start: number, _length: number) { assert.fail("unexpected second clear"); } };
    const restore = tracked.prepare(cpu);
    await restore(async () => cpu.zero_memory(0, size));
    assert.equal(mem8.some(Boolean), false);
    assert.equal(new Uint8Array(memory.buffer)[start - 1], 73);
    const other = new Uint8Array(size).fill(5);
    tracked.prepare({ ...cpu, mem8: other });
    assert.equal(other.some(Boolean), false);
});

test("only queued plain text uses one ZLE paste, with the submitted Enter outside", () => {
    assert.equal(startupKeys("echo 'a b'\r"), "\x1b[200~echo 'a b'\x1b[201~\r");
    assert.equal(startupKeys("partial"), "\x1b[200~partial\x1b[201~");
    for (const keys of ["", "x", "\r", "e\t", "x\r\n", "q\x7f", "\x01h", "\x1b[200~a\x1b[201~", "a\rb\r"]) {
        assert.equal(startupKeys(keys), keys);
    }
});

test("the pending console buffer is read before its acknowledgement and only once", () => {
    const events: number[] = [];
    const chain = { length_readable: 1, get_next_blob(bytes: Uint8Array) { bytes[0] = 7; } };
    const queue = { has_request: () => events.length === 0, pop_request: () => chain, is_configured: () => true };
    const device = { virtio: { queues: [queue, queue] }, Ack(id: number, sent: unknown) {
        assert.equal(sent, chain);
        events.push(id);
    } };
    resumeConsole(device, bytes => events.push(bytes[0]));
    assert.deepEqual(events, [7, 1]);
    assert.throws(() => resumeConsole(device, () => assert.fail()), /pending tmux/);
});

function diskImage(data: string) {
    const bytes = new TextEncoder().encode(data);
    const result = new Uint8Array(4 + bytes.length);
    new DataView(result.buffer).setUint32(0, bytes.length, true);
    result.set(bytes, 4);
    return result;
}

test("9p restores modified files with their original IDs, including empty files", () => {
    const state: [unknown[], ...unknown[]] = [[], 14, []];
    const fs = {
        get_state: () => state, set_state() {},
        storage: {
            zstd_decompress: (_size, bytes) => bytes.slice().buffer,
            read: async () => new Uint8Array(),
        },
    } satisfies ShellDisk;
    const image = diskImage('[[[1]],[],[["2",3],["7",0]]]\na\nb');
    assert.deepEqual(restoreDisk(fs, image, state), [[1]]);
    assert.deepEqual(state[2], [["2", new Uint8Array([97, 10, 98])], ["7", new Uint8Array()]]);
    assert.throws(() => restoreDisk(fs, diskImage('[[[1]],[],[["2",3]]]\nx'), state), /Incomplete/);
});

async function fixture(t: TestContext) {
    const memory = new WebAssembly.Memory({ initial: 2 });
    const imports = { env: {} as Record<string, (page: number) => void> };
    t.mock.method(WebAssembly, "instantiate", async () => ({
        exports: { memory, snapshot_pages: () => 0 },
    }));
    const pager = snapshotMemory({} as WebAssembly.Module);
    await pager.instantiate(imports);
    const bytes = new Uint8Array(6 * pageSize);
    const cpu = {
        // Model a 512 MiB address space backed only at the test addresses.
        mem8: { length: 512 << 20, set: bytes.set.bind(bytes) } as Uint8Array,
        read_blob: (start: number, length: number) => bytes.slice(start, start + length),
        write_blob: (blob: Uint8Array, start: number) => bytes.set(blob, start),
    };
    const map = new Uint8Array(memory.buffer.byteLength);
    map[1] = map[4] = 2;
    map[2] = 1;
    const state = new Uint8Array(4 + map.length + 1);
    new DataView(state.buffer).setUint32(0, map.length, true);
    state.set(map, 4);
    state[state.length - 1] = 42;
    return { memory, cpu, pager, state, fault: imports.env.load_snapshot_page };
}

test("page faults hydrate whole packs once, including cross-page DMA and partial writes", async t => {
    const { pager, memory, cpu, fault, state } = await fixture(t);
    const calls: number[] = [];
    const snapshot = pager.restore(cpu, state.buffer, (_, bytes) => bytes.slice().buffer, id => {
        calls.push(id);
        memory.grow(1);
        return id === 2 ? new Uint8Array(pageSize * 2).fill(6).fill(7, pageSize) : new Uint8Array(pageSize).fill(8);
    });
    assert.deepEqual([...new Uint8Array(snapshot)], [42]);
    assert.deepEqual(calls, []);
    cpu.write_blob(new Uint8Array([1, 2]), 2 * pageSize - 1);
    assert.deepEqual([...cpu.read_blob(2 * pageSize - 2, 4)], [6, 1, 2, 8]);
    fault(4);
    assert.equal(cpu.read_blob(4 * pageSize, 1)[0], 7);
    fault(2);
    assert.deepEqual(calls, [2, 1]);
    assert.equal(cpu.read_blob(2 * pageSize, 1)[0], 2);
});

test("a truncated memory pack fails before DMA reads or writes can observe missing RAM", async t => {
    const { pager, cpu, state } = await fixture(t);
    pager.restore(cpu, state.buffer, (_, bytes) => bytes.slice().buffer, () => new Uint8Array(3));
    assert.throws(() => cpu.read_blob(pageSize - 1, 3), /Incomplete/);
    assert.throws(() => cpu.write_blob(new Uint8Array([1]), pageSize), /Incomplete/);
});

test("initial prompt streams individual keys, coalesces rapid bursts and flushes before Enter", t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const sent: string[] = [];
    const prompt = initialPrompt(text => sent.push(text), "");
    prompt.key("a", 0);
    prompt.key("b", 100);
    assert.deepEqual(sent, ["a", "b"]);
    prompt.key("c", 110);
    t.mock.timers.tick(15);
    prompt.key("d", 125);
    t.mock.timers.tick(49);
    assert.deepEqual(sent, ["a", "b", startupKeys("cd")]);
    prompt.key("e", 200);
    prompt.key("f", 210);
    prompt.key("g", 220);
    prompt.key("\r", 230);
    prompt.key("j", 240);
    prompt.key("k", 250);
    t.mock.timers.tick(100);
    assert.deepEqual(sent.slice(3), ["e", startupKeys("fg"), "\r", "j", "k"]);
});

test("pane switches, pastes, editing and resizes permanently end prompt batching", () => {
    for (const control of ["\x01h", "\x7f", "\x1b[200~text\x1b[201~", "\t", ""]) {
        const sent: string[] = [];
        const prompt = initialPrompt(text => sent.push(text), "abc");
        prompt.key("d", 100);
        prompt.key("e", 110);
        if (control) prompt.key(control, 120);
        else prompt.stop();
        prompt.key("j", 130);
        prompt.key("k", 140);
        assert.deepEqual(sent, [startupKeys("abc"), "d", "e", control, "j", "k"].filter(Boolean));
    }
    const sent: string[] = [];
    const submitted = initialPrompt(text => sent.push(text), "run\r");
    submitted.key("x", 1);
    submitted.key("y", 2);
    assert.deepEqual(sent, [startupKeys("run\r"), "x", "y"]);
});
