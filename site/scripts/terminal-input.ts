import { startupKeys } from "../../terminal/tutorial.ts";

// Only the initial desktop prompt is known to be zsh with the builtin paste
// widget. Deliver ordinary typing immediately. Very fast streams can outrun
// the emulated tty, so let ZLE insert a short burst in one redraw. Never
// keep batching once the receiver might have changed (e.g. Ctrl+A h).
export function initialPrompt(send: (text: string) => void, queued: string) {
    let plain = !/[\p{Cc}]/u.test(queued);
    let last = -Infinity;
    let buffer = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (queued) send(startupKeys(queued));
    function flush() {
        clearTimeout(timer);
        timer = undefined;
        if (buffer) send(startupKeys(buffer));
        buffer = "";
    }
    function stop() {
        plain = false;
        flush();
    }
    function key(text: string, now = performance.now()) {
        if (!plain) return send(text);
        if (!/^[ -~]$/.test(text)) {
            stop();
            return send(text);
        }
        const fast = now - last < 32;
        last = now;
        if (!fast) {
            flush();
            return send(text);
        }
        buffer += text;
        // Fixed deadline from the start of the burst. Continuous input
        // must not postpone delivery. Enter flushes immediately.
        timer ??= setTimeout(flush, 64);
    }
    return { key, stop };
}
