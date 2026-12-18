async function readMarkdown(path) {
    const response = await fetch(path, { headers: { Accept: "text/markdown" } });
    if (!response.ok) throw new Error("Markdown unavailable");
    return response.text();
}

for (const share of document.querySelectorAll("[data-post-share]")) {
    const summary = share.querySelector("summary");
    const link = share.querySelector("[data-copy-link]");
    const markdown = share.querySelector("[data-copy-markdown]");
    const status = share.querySelector('[role="status"]');

    share.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || !share.open) return;
        share.open = false;
        summary.focus();
    });

    if (!navigator.clipboard?.writeText) continue;

    function enableCopy(button, copy, success, failure) {
        button.hidden = false;
        button.addEventListener("click", async () => {
            status.textContent = "";
            try {
                await copy();
                status.textContent = success;
            } catch {
                status.textContent = failure;
            }
        });
    }

    enableCopy(link, () => navigator.clipboard.writeText(link.dataset.copyLink), "Link copied.", "Couldn’t copy the link.");
    enableCopy(markdown, async () => {
        if (typeof ClipboardItem === "function" && navigator.clipboard.write) {
            const blob = readMarkdown(markdown.dataset.copyMarkdown).then((text) => new Blob([text], { type: "text/plain" }));
            await Promise.all([
                blob,
                navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]),
            ]);
        } else {
            await navigator.clipboard.writeText(await readMarkdown(markdown.dataset.copyMarkdown));
        }
    }, "Markdown copied.", "Couldn’t copy the Markdown.");
}
