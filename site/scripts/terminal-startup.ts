const guestOutputTimeoutMs = 45_000;

// Lockdown Mode on iOS and macOS turns off WebAssembly, which v86 needs.
export const missingWebAssemblyMessage =
    "The terminal needs WebAssembly, which Lockdown Mode turns off. To run it, turn off Lockdown Mode for this site in Safari's Website Settings.";

export function hasWebAssembly(global: object = globalThis) {
    return typeof (global as { WebAssembly?: unknown }).WebAssembly === "object";
}

export function startupFailureMessage(error: unknown) {
    const detail = error instanceof Error ? ` (${error.name}: ${error.message})` : "";
    return `The terminal couldn't start${detail}. Stop it and try again.`;
}

export async function loadTerminalIcons(url: string) {
    try {
        const symbols = new FontFace("Symbols Nerd Font Mono", `url(${url})`, {
            unicodeRange: "U+E000-F8FF, U+F0000-FFFFD",
        });
        const font = await symbols.load();
        document.fonts.add(font);
        return true;
    } catch {
        // The terminal can render with the system monospace font.
        return false;
    }
}

export function waitForGuestOutput(ready: () => void, timedOut: () => void) {
    let pending = true;
    const hasPrintableOutput = printableGuestOutput();
    const timeout = setTimeout(timedOut, guestOutputTimeoutMs);
    const cancel = () => {
        pending = false;
        clearTimeout(timeout);
    };
    return {
        output(bytes: Uint8Array) {
            if (!pending || !hasPrintableOutput(bytes)) return;
            cancel();
            ready();
        },
        cancel,
    };
}

function printableGuestOutput() {
    const decoder = new TextDecoder();
    let state: "text" | "escape" | "intermediate" | "csi" | "osc" | "string" = "text";
    let stringEscape = false;
    return (bytes: Uint8Array) => {
        for (const char of decoder.decode(bytes, { stream: true })) {
            if (char === "\x18" || char === "\x1a") {
                state = "text";
                stringEscape = false;
                continue;
            }
            if (state === "osc" || state === "string") {
                if (char === "\x9c" || (stringEscape && char === "\\") || (state === "osc" && char === "\x07")) {
                    state = "text";
                }
                stringEscape = char === "\x1b";
                continue;
            }
            if (char === "\x1b") state = "escape";
            else if (char === "\x9b" || (state === "escape" && char === "[")) state = "csi";
            else if (char === "\x9d" || (state === "escape" && char === "]")) state = "osc";
            else if ("\x90\x98\x9e\x9f".includes(char) || (state === "escape" && "PX^_".includes(char))) state = "string";
            else if (state === "csi") {
                if (char >= "@" && char <= "~") state = "text";
            } else if (state === "escape" || state === "intermediate") {
                if (char >= " " && char <= "/") state = "intermediate";
                else if (char >= "0" && char <= "~") state = "text";
            } else if (!/[\p{Cc}\p{Cf}\s]/u.test(char)) {
                return true;
            }
        }
        return false;
    };
}

// The saved tmux session has zsh selected. At fewer than 80 columns its
// resize hook zooms the tutorial. Wait for #F's Z flag in the initial
// #I:#W#F status or the matching tmux title before sending keys to Vim.
export function waitForTutorFocus(send: (text: string) => void) {
    const zoomed = "0:dotfiles*Z";
    const decoder = new TextDecoder();
    let tail = "";
    let held: string | undefined = "";
    return {
        key(text: string) {
            if (held === undefined) send(text);
            else held += text;
        },
        output(bytes: Uint8Array) {
            if (held === undefined) return true;
            tail += decoder.decode(bytes, { stream: true });
            if (!tail.includes(zoomed)) {
                tail = tail.slice(-zoomed.length);
                return false;
            }
            const keys = held;
            held = undefined;
            tail = "";
            if (keys) send(keys);
            return true;
        },
        discard() {
            // A rotation or an unexpected status must never replay Vim keys into zsh.
            const hadInput = Boolean(held);
            held = undefined;
            return hadInput;
        },
    };
}
