const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "../site/scripts/post-share.js"), "utf8");
const url = "https://alexkan.xyz/writing/example";
const markdownPath = "/writing/example.md";
const markdown = "# Example\n";

function setup(clipboard, fetch = async () => ({ ok: true, text: async () => markdown })) {
    const listen = { addEventListener(type, listener) { this[type] = listener; } };
    const summary = { focus() { this.focused = true; } };
    const link = { ...listen, hidden: true, dataset: { copyLink: url } };
    const md = { ...listen, hidden: true, dataset: { copyMarkdown: markdownPath } };
    const status = { textContent: "" };
    const nodes = { summary, "[data-copy-link]": link, "[data-copy-markdown]": md, '[role="status"]': status };
    const share = { ...listen, open: true, querySelector: (selector) => nodes[selector] };
    const document = { querySelectorAll: () => [share] };
    class ClipboardItem {
        constructor(data) { this.data = data; }
    }
    runInNewContext(source, { document, navigator: { clipboard }, fetch, ClipboardItem, Blob });
    return { share, summary, link, md, status };
}

test("copies the canonical post URL and Markdown contents and reports success", async () => {
    const copied = [];
    const { link, md, status } = setup({
        writeText: async (text) => copied.push(text),
        write: async ([item]) => copied.push(await (await item.data["text/plain"]).text()),
    }, async (path, { headers }) => {
        assert.equal(path, markdownPath);
        assert.equal(headers.Accept, "text/markdown");
        return { ok: true, text: async () => markdown };
    });
    assert.equal(link.hidden, false);
    assert.equal(md.hidden, false);
    await link.click();
    assert.equal(status.textContent, "Link copied.");
    await md.click();
    assert.equal(status.textContent, "Markdown copied.");
    assert.deepEqual(copied, [url, markdown]);
});

test("reports clipboard or fetch errors without claiming a copy succeeded", async () => {
    const { link, md, status } = setup({
        writeText: async () => { throw new Error("Clipboard denied"); },
    }, async () => ({ ok: false }));
    await link.click();
    assert.match(status.textContent, /Couldn’t copy the link/);
    await md.click();
    assert.match(status.textContent, /Couldn’t copy the Markdown/);
});

test("without clipboard support copy buttons stay hidden, and Escape still closes Share", () => {
    const { share, summary, link, md } = setup(undefined);
    assert.equal(link.hidden, true);
    assert.equal(md.hidden, true);
    share.keydown({ key: "Escape" });
    assert.equal(share.open, false);
    assert.equal(summary.focused, true);
});
