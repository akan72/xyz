"""Check the default desktop Linux demo with the system browser against a local Worker."""
import re
import sys

from playwright.sync_api import sync_playwright

# Listen to the terminal's actual worker. Neither a saved DOM preview nor
# echoed keypresses can provide the expanded OS, pane id or Vim file type.
OBSERVE = """
window.guest = '';
window.inputCount = 0;
addEventListener('keydown', () => inputCount++, true);
window.Worker = class extends Worker {
    constructor(...args) {
        super(...args);
        const decoder = new TextDecoder();
        this.addEventListener('message', ({data}) => {
            if (data.bytes) window.guest += decoder.decode(data.bytes, {stream: true});
        });
    }
};
"""


def check(page, origin):
    page.on("pageerror", lambda error: print("Page error", str(error)[:250]))
    page.on("console", lambda msg: print("Console error", msg.text[:250]) if msg.type == "error" else None)
    page.add_init_script(OBSERVE)
    cdp = page.context.new_cdp_session(page)
    cdp.send("Network.enable")
    cdp.send("Network.emulateNetworkConditions", {
        "offline": False, "latency": 65, "downloadThroughput": 2500000, "uploadThroughput": 2500000,
    })
    page.goto(origin + "/terminal", wait_until="domcontentloaded")
    embed = page.locator(".terminal-figure iframe")
    frame = embed.element_handle().content_frame()
    frame.get_by_text("Keystrokes are queued.", exact=False).wait_for(timeout=10000)
    assert frame.evaluate("self.origin") == "null"
    try:
        page.keyboard.type("print $OSTYPE $TMUX_PANE", delay=12)
        page.keyboard.press("Enter")
        frame.wait_for_function(r"() => /linux[-\w]* %\d+/.test(guest)", timeout=20000)
        assert frame.evaluate("guest.includes('Welcome to the Neovim Tutorial') && guest.includes('Try the dotfiles')")
        assert not frame.locator(".restore").count()
        print("Live Linux shell replied inside tmux with both editor panes visible")
        page.keyboard.press("Control+a")
        page.keyboard.press("h")
        page.keyboard.type(":echo 'vim-' . &ft", delay=12)
        page.keyboard.press("Enter")
        frame.wait_for_function("() => guest.includes('vim-tutor')", timeout=30000)
        print("Interactive Vim Tutor replied after switching panes")
    except Exception:
        print("Terminal status", frame.locator(".status").text_content())
        print("Focused", frame.evaluate("document.hasFocus()"), "key events", frame.evaluate("inputCount"))
        tail = frame.evaluate("guest.slice(-1500)")
        print("Guest output", repr(re.sub(r"\x1b\[[0-9;?<>=]*[a-zA-Z]", "", tail)[-480:]))
        raise


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=sys.argv[2])
        try:
            check(browser.new_page(viewport={"width": 1152, "height": 864}), sys.argv[1])
        finally:
            browser.close()
