import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheKey, deferInodes, detachInodes, restoreDisk, type DiskDevice, type ShellDisk } from "../terminal/shell-fs.ts";

function fixture() {
    const rows = [{ get_state: () => [1, "file", [{ get_state: () => [2] }]] }];
    const dirty = new Uint8Array([8, 9]);
    let loaded: unknown;
    const fs: ShellDisk = {
        get_state: () => [rows, 50, [["1", dirty]]],
        set_state: state => { loaded = state; },
        storage: {
            read: async () => new Uint8Array([7]),
            zstd_decompress: (_, data) => data.slice().buffer,
        },
    };
    const requests: number[] = [];
    const handled: unknown[] = [];
    const notified = Promise.withResolvers<number>();
    const device: DiskDevice = {
        virtqueue: {
            has_request: () => requests.length > 0,
            pop_request: () => requests.shift(),
            notify_me_after: count => notified.resolve(count),
        },
        async ReceiveRequest(chain) { handled.push(chain); },
    };
    return { fs, device, requests, handled, notified, loaded: () => loaded, dirty };
}

test("shell restore parks all 9p requests until it can restore the original inode IDs and dirty data", async () => {
    const { fs, device, requests, handled, loaded, dirty, notified } = fixture();
    const rows = JSON.parse(detachInodes(fs));
    assert.deepEqual(rows, [[1, "file", [[2]]]]);
    const state = fs.get_state();
    assert.deepEqual(state[0], []);
    const disk = Promise.withResolvers<unknown[]>();
    let calls = 0;
    deferInodes(fs, device, () => { calls++; return disk.promise; }, notified.reject);
    fs.set_state(state);
    const queue = device.virtqueue;
    assert.equal(queue.has_request(), false);
    assert.equal(calls, 0);
    requests.push(10);
    assert.equal(queue.has_request(), false);
    requests.push(20);
    assert.equal(queue.has_request(), false);
    assert.equal(calls, 1);
    assert.deepEqual(handled, []);
    disk.resolve(rows);
    assert.equal(await notified.promise, 0);
    assert.deepEqual(loaded(), [rows, 50, [["1", dirty]]]);
    assert.deepEqual(handled, [10, 20]);
    requests.push(30);
    assert.equal(queue.has_request(), true);
});

test("self-contained snapshots restore directly and failed disk reads leave the ring untouched", async () => {
    const { fs, device, requests, loaded } = fixture();
    const failure = Promise.withResolvers<unknown>();
    const fail = async () => { throw new Error("disk offline"); };
    deferInodes(fs, device, fail, failure.resolve);
    const full = fs.get_state();
    fs.set_state(full);
    assert.equal(loaded(), full);
    deferInodes(fs, device, fail, failure.resolve);
    fs.set_state([[]]);
    requests.push(1);
    assert.equal(device.virtqueue.has_request(), false);
    assert.match(String(await failure.promise), /disk offline/);
    assert.deepEqual(requests, [1]);
    assert.equal(loaded(), full);
});

test("the shell read cache supplies only the recorded file, offset and length", async () => {
    const { fs } = fixture();
    const rows = [[1, "file", []]];
    const header = new TextEncoder().encode(JSON.stringify([rows, [[cacheKey("abc", 4, 2), 2]]]) + "\n");
    const bytes = new Uint8Array([header.length + 2, 0, 0, 0, ...header, 3, 4]);
    assert.throws(() => restoreDisk(fs, bytes.subarray(0, -1)), /Incomplete/);
    assert.deepEqual(restoreDisk(fs, bytes), rows);
    assert.deepEqual([...await fs.storage.read("abc", 4, 2, 8)], [3, 4]);
    for (const [name, offset, count] of [["def", 4, 2], ["abc", 3, 2], ["abc", 4, 3]] as const) {
        assert.deepEqual([...await fs.storage.read(name, offset, count, 8)], [7]);
    }
});
