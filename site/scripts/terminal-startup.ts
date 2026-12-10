const guestOutputTimeoutMs = 45_000;

export async function loadTerminalIcons(url: string) {
    try {
        const symbols = new FontFace("Symbols Nerd Font Mono", `url(${url})`, {
            unicodeRange: "U+E000-F8FF, U+F0000-FFFFD",
        });
        const font = await symbols.load();
        document.fonts.add(font);
    } catch {
        // The terminal can render with the system monospace font.
    }
}

export function waitForGuestOutput(ready: () => void, timedOut: () => void) {
    let pending = true;
    const timeout = setTimeout(timedOut, guestOutputTimeoutMs);
    const cancel = () => {
        pending = false;
        clearTimeout(timeout);
    };
    return {
        output(bytes: Uint8Array) {
            if (!pending || !bytes.length) return;
            cancel();
            ready();
        },
        cancel,
    };
}
