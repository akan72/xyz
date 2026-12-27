import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readScript } from "./read-script.ts";

const source = readScript("post-share");
const url = "https://alexkan.xyz/writing/example";
const markdownPath = "/writing/example.md";
const markdown = "# Example\n";

type TestClipboard = {
    writeText: (text: string) => Promise<unknown>;
    write?: (items: TestClipboardItem[]) => Promise<unknown>;
};
type TestFetch = (path: string, options: { headers: { Accept: string } }) =>
    Promise<{ ok: boolean; text?: () => Promise<string> }>;

class TestClipboardItem {
    readonly data: Record<string, Promise<Blob>>;

    constructor(data: Record<string, Promise<Blob>>) {
        this.data = data;
    }
}

function setup(clipboard?: TestClipboard, fetch: TestFetch = async () => ({ ok: true, text: async () => markdown })) {
    const button = {
        hidden: true,
        async click() {},
        addEventListener(_type: string, listener: () => Promise<void>) { this.click = listener; },
    };
    const summary = { focused: false, focus() { this.focused = true; } };
    const link = { ...button, dataset: { copyLink: url } };
    const md = { ...button, dataset: { copyMarkdown: markdownPath } };
    const status = { textContent: "" };
    const nodes: Record<string, unknown> = { summary, "[data-copy-link]": link, "[data-copy-markdown]": md, '[role="status"]': status };
    const share = {
        open: true,
        querySelector: (selector: string) => nodes[selector],
        keydown(_event: { key: string }) {},
        addEventListener(_type: string, listener: (event: { key: string }) => void) { this.keydown = listener; },
    };
    const document = { querySelectorAll: () => [share] };
    runInNewContext(source, { document, navigator: { clipboard }, fetch, ClipboardItem: TestClipboardItem, Blob });
    return { share, summary, link, md, status };
}

test("copies the canonical post URL and Markdown contents and reports success", async () => {
    const copied: string[] = [];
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
