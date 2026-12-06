const queries = /\x1b(?:\[(?:0?c|>0?q|\?\d{1,8}\$p)|\](?:10|11);\?(?:\x07|\x1b\\)|P(?:\+q[\dA-Fa-f;]{1,128}|\$qm)\x1b\\)/g;
const capabilities = new Map([
    ["Tc", ""], ["RGB", ""],
    ["setrgbf", "\x1b[38;2;%p1%d;%p2%d;%p3%dm"],
    ["setrgbb", "\x1b[48;2;%p1%d;%p2%d;%p3%dm"],
].map(([name, value]) => [hex(name), value ? "=" + hex(value) : ""]));

function hex(text: string) {
    return Array.from(text, char => char.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

export function terminalResponseQueue(send: (text: string) => void, schedule: (flush: () => void) => void) {
    let responses = "";
    let keys = "";
    return {
        reply(text: string) {
            const pending = responses.length > 0;
            responses += text;
            if (!pending) schedule(() => {
                const batch = responses + keys;
                responses = keys = "";
                send(batch);
            });
        },
        key(text: string) {
            if (responses) keys += text;
            else send(text);
        },
    };
}

export function terminalReplies(
    colors: { foreground: string; background: string },
    send: (reply: string) => void,
) {
    const decoder = new TextDecoder();
    const rgb = (color: string) => color.slice(1).match(/../g)!.map(byte => byte.repeat(2)).join("/");
    let tail = "";
    return (bytes: Uint8Array) => {
        const text = tail + decoder.decode(bytes, { stream: true });
        for (const match of text.matchAll(queries)) {
            const query = match[0];
            if (match.index + query.length <= tail.length) continue;
            if (query === "\x1b[c" || query === "\x1b[0c") send("\x1b[?1;2c");
            else if (query.startsWith("\x1b[>")) send("\x1bP>|ghostty-web\x1b\\");
            else if (query.startsWith("\x1b[?")) send(`${query.slice(0, -2)};0$y`);
            else if (query.startsWith("\x1b]")) {
                const color = query.startsWith("\x1b]10") ? colors.foreground : colors.background;
                const terminator = query.endsWith("\x07") ? "\x07" : "\x1b\\";
                send(`${query.slice(0, 5)}rgb:${rgb(color)}${terminator}`);
            } else if (query.startsWith("\x1bP+q")) {
                for (const name of query.slice(4, -2).split(";")) {
                    const value = capabilities.get(name.toLowerCase());
                    send(value === undefined ? `\x1bP0+r${name}\x1b\\` : `\x1bP1+r${name}${value}\x1b\\`);
                }
            } else {
                const sgr = /\x1b\[0m\x1b\[(4:3|[34]8;2;\d{1,3};\d{1,3};\d{1,3})m$/.exec(text.slice(Math.max(0, match.index - 32), match.index));
                send(sgr ? `\x1bP1$r0;${sgr[1].replaceAll(";", ":")}m\x1b\\` : "\x1bP0$r\x1b\\");
            }
        }
        tail = text.slice(-136);
    };
}
