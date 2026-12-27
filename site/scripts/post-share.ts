async function readMarkdown(path: string) {
    const response = await fetch(path, { headers: { Accept: "text/markdown" } });
    if (!response.ok) throw new Error("Markdown unavailable");
    return response.text();
}

for (const share of document.querySelectorAll<HTMLDetailsElement>("[data-post-share]")) {
    const summary = share.querySelector("summary");
    const link = share.querySelector<HTMLButtonElement>("[data-copy-link]");
    const markdown = share.querySelector<HTMLButtonElement>("[data-copy-markdown]");
    const status = share.querySelector('[role="status"]');
    const postUrl = link?.dataset.copyLink;
    const markdownPath = markdown?.dataset.copyMarkdown;
    if (!summary || !link || !markdown || !status || !postUrl || !markdownPath) continue;

    share.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || !share.open) return;
        share.open = false;
        summary.focus();
    });

    if (!navigator.clipboard?.writeText) continue;

    const enableCopy = (button: HTMLButtonElement, copy: () => Promise<void>, success: string, failure: string) => {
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
    };

    enableCopy(link, () => navigator.clipboard.writeText(postUrl), "Link copied.", "Couldn’t copy the link.");
    enableCopy(markdown, async () => {
        if (typeof ClipboardItem === "function" && navigator.clipboard.write) {
            const blob = readMarkdown(markdownPath).then((text) => new Blob([text], { type: "text/plain" }));
            await Promise.all([
                blob,
                navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]),
            ]);
        } else {
            await navigator.clipboard.writeText(await readMarkdown(markdownPath));
        }
    }, "Markdown copied.", "Couldn’t copy the Markdown.");
}
