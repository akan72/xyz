"""Measure first Linux output and a real zsh command from a cold navigation."""
import argparse
import json
from statistics import median
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

# The terminal is a canvas. Observe the existing streaming decoder in the
# sandbox rather than injecting commands into v86 or adding a production API.
# Only the guest can assemble the marker. Neither typed input nor echo has it.
PROBE = """
window.samples = {};
const now = () => performance.timeOrigin + performance.now();
new MutationObserver(() => {
    if (document.querySelector('[data-started-ms]')) window.samples.ready ??= now();
}).observe(document, {attributes: true, subtree: true, attributeFilter: ['data-started-ms']});
const decode = TextDecoder.prototype.decode;
const tails = new WeakMap();
let resultDecoder;
TextDecoder.prototype.decode = function(...args) {
    const text = decode.apply(this, args);
    if (args[1]?.stream && !window.samples.prompt) {
        const tail = (tails.get(this) || '') + text;
        const marker = 'demo-8493';
        const index = tail.indexOf(marker);
        if (index >= 0) {
            window.samples.command ??= now();
            resultDecoder = this;
        }
        // Only a prompt following the result counts, even in the same chunk.
        if (resultDecoder === this && (index < 0 ? text : tail.slice(index + marker.length)).includes('➜')) {
            window.samples.prompt = now();
        }
        tails.set(this, tail.slice(-16));
    }
    return text;
};
"""


def sample(browser, args):
    context = browser.new_context(viewport={"width": args.width, "height": 864})
    try:
        page = context.new_page()
        session = context.new_cdp_session(page)
        session.send("Network.enable")
        session.send("Network.emulateNetworkConditions", {
            "offline": False, "latency": args.latency,
            "downloadThroughput": args.mbps * 125000, "uploadThroughput": args.mbps * 125000,
        })
        paths = []
        page.on("request", lambda req: paths.append(urlsplit(req.url).path))
        # A listing exercises an external binary, its loader and the pack service.
        page.add_init_script(PROBE.replace("demo-8493", "zshrc") if args.listing else PROBE)
        path = "/" + args.demo if args.demo else "/terminal?mode=shell"
        page.goto(args.origin.rstrip("/") + path, wait_until="domcontentloaded")
        start = page.evaluate("performance.timeOrigin")
        embed = page.locator(".terminal-figure iframe")
        embed.wait_for()
        frame = embed.element_handle().content_frame()
        if args.demo:
            # The demo must accept input during restore, even in runs where
            # we wait until the guest is live before pressing the first key.
            frame.get_by_text("Keystrokes are queued.", exact=False).wait_for(timeout=10000)
            assert frame.locator(".restore .wide").is_visible()
            assert not frame.locator("[data-started-ms]").count()
            if args.demo == "projects":
                assert not embed.evaluate("e => document.activeElement === e")
                embed.focus()
            if args.after_ready:
                frame.wait_for_function("() => window.samples?.ready", timeout=60000)
            input_ms = frame.evaluate("performance.timeOrigin + performance.now()") - start
        else:
            frame.wait_for_function("() => window.samples?.ready", timeout=60000)
        assert urlsplit(frame.url).path == "/terminal-embed"
        assert frame.evaluate("self.origin") == "null"
        assert embed.get_attribute("sandbox") == "allow-scripts"
        expected, other = ("state", "shell") if args.demo else ("shell", "state")
        assert paths.count(f"/terminal-assets/{expected}/part-000") == 1
        assert not any(path.endswith(("seabios.bin", "vgabios.bin")) for path in paths)
        assert not any(f"/terminal-assets/{other}/" in path for path in paths)
        page.keyboard.type("ls -1" if args.listing else "printf 'demo-%s\\n' 8493", delay=12)
        page.keyboard.press("Enter")
        frame.wait_for_function("() => window.samples.command", timeout=30000)
        if args.demo:
            frame.wait_for_function("() => window.samples.prompt", timeout=30000)
        times = {key: round(value - start, 1) for key, value in frame.evaluate("window.samples").items()}
        assert 0 < times["ready"] < times["command"]
        if args.demo:
            assert not frame.locator(".restore").count()
            times["input"] = round(input_ms, 1)
            assert times["command"] <= times["prompt"]
            if args.after_ready:
                assert times["ready"] <= times["input"] < times["command"]
            else:
                assert 0 < times["input"] < times["ready"]
        print(json.dumps({
            **times,
            "disk": sum(p.endswith("-disk.bin") for p in paths),
            "memory": [p for p in paths if "/pages/" in p and p.endswith(".bin")],
            "packs": [p for p in paths if "/packs/" in p and p.endswith(".bin")],
        }), flush=True)
        return times
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="e.g. http://127.0.0.1:8787")
    parser.add_argument("--chromium", help="path to an installed Chromium binary")
    parser.add_argument("--runs", type=int, default=5)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--demo", choices=("projects", "terminal"), help="type during tmux restore on the selected desktop page")
    mode.add_argument("--listing", action="store_true", help="time ls -1 through the final zshrc entry")
    parser.add_argument("--after-ready", action="store_true", help="with --demo, wait for live guest output before typing")
    parser.add_argument("--width", type=int, default=1152)
    parser.add_argument("--mbps", type=float, default=20)
    parser.add_argument("--latency", type=int, default=65, help="milliseconds")
    args = parser.parse_args()
    if args.after_ready and not args.demo:
        parser.error("--after-ready requires --demo")
    if args.demo and args.width < 1000:
        parser.error("Use a desktop viewport for --demo so the shell pane has focus")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.chromium)
        results = [sample(browser, args) for _ in range(args.runs)]
        browser.close()
    print("Median milliseconds", {key: median(r[key] for r in results) for key in results[0]})
