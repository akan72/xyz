"""Time a real explorer command in Chromium against a local Worker or a preview."""
import argparse
import json
from statistics import median
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

PROBE = """
window.samples = {};
new MutationObserver(() => {
    const now = performance.timeOrigin + performance.now();
    if (document.querySelector('[data-started-ms]')) window.samples.ready ??= now;
    if (document.querySelector('[role=log]')?.innerText.includes('demo-8493')) {
        window.samples.command ??= now;
    }
}).observe(document, {childList:true, attributes:true, subtree:true});
"""


def sample(browser, url):
    page = browser.new_page(viewport={"width": 1152, "height": 864})
    requests = []
    page.on("request", lambda req: requests.append(req.url))
    page.add_init_script(PROBE)
    page.goto(url, wait_until="domcontentloaded")
    start = page.evaluate("performance.timeOrigin")
    embed = page.locator(".terminal-figure iframe")
    embed.wait_for()
    frame = embed.element_handle().content_frame()
    assert urlsplit(frame.url).path == "/terminal-explore"
    assert frame.evaluate("self.origin") == "null"
    assert embed.get_attribute("sandbox") == "allow-scripts"
    line = frame.get_by_role("textbox")
    line.wait_for()
    frame.locator("input:enabled:focus").wait_for(timeout=10000)
    page.keyboard.type("printf 'demo-%s\\n' 8493", delay=12)
    page.keyboard.press("Enter")
    frame.get_by_role("log").filter(has_text="demo-8493").wait_for(timeout=5000)
    times = {key: round(val - start, 1) for key, val in frame.evaluate("window.samples").items()}
    assert times["ready"] <= times["command"]
    assert not any("/terminal-assets/" in path for path in requests)
    page.locator("button.start").click()
    embed.wait_for(state="detached")
    page.context.close()
    return times


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="e.g. http://127.0.0.1:8787")
    parser.add_argument("--chromium", help="path to an installed Chromium binary")
    parser.add_argument("--runs", type=int, default=5)
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.chromium)
        results = []
        for _ in range(args.runs):
            result = sample(browser, args.origin.rstrip("/") + "/terminal?mode=explore")
            print(json.dumps(result), flush=True)
            results.append(result)
        browser.close()
        print("Median milliseconds", {key: median(r[key] for r in results) for key in ("ready", "command")})
