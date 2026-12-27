import assert from "node:assert/strict";
import { test } from "node:test";

test("the explorer works offline, confines writes and preserves the current directory", async (t) => {
    const results: { cwd: string; text: string; code?: number }[] = [];
    const worker = {
        postMessage(value: typeof results[number]) { results.push(value); },
        async onmessage(_event: { data: object }) {},
    };
    Object.defineProperty(globalThis, "self", { value: worker, configurable: true });
    t.after(() => { Reflect.deleteProperty(globalThis, "self"); });
    await import("../site/scripts/explore.worker.ts");
    async function send(data: object) {
        await worker.onmessage({ data });
        return results.pop()!;
    }
    const files = { "nvim/init.lua": "local value = 42", "shared.sh": "alias foo=bar" };
    assert.match((await send({ files })).text, /shared.sh/);
    assert.equal((await send({ line: "cd nvim" })).cwd, "/home/visitor/dotfiles/nvim");
    assert.equal((await send({ line: "cat init.lua | cut -d= -f2" })).text.trim(), "42");
    assert.equal((await send({ line: "printf ok > local.txt && cat local.txt" })).text, "ok");
    for (const cmd of ["curl", "wget", "python3", "js-exec", "node", "nvim"]) {
        assert.equal((await send({ line: cmd })).code, 127);
    }
    await send({ files });
    assert.notEqual((await send({ line: "cat nvim/local.txt" })).code, 0);
});
