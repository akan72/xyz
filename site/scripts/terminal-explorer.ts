import ExploreWorker from "./explore.worker.ts?worker&inline";

function explore(figure: HTMLElement) {
    const status = figure.querySelector<HTMLElement>(".status")!;
    const screen = figure.querySelector<HTMLElement>(".screen")!;
    const prompt = document.createElement("span");
    const input = document.createElement("input");
    const history = document.createElement("div");
    const row = document.createElement("label");
    history.setAttribute("role", "log");
    history.setAttribute("aria-label", "Shell output");
    input.setAttribute("aria-label", "Shell command");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.autocapitalize = "off";
    input.disabled = true;
    row.append(prompt, input);
    screen.append(history, row);

    screen.hidden = false;
    let initialized = false;
    let timeout = 0;
    const commands: string[] = [];
    let cursor = 0;
    const started = performance.now();
    const shell = new ExploreWorker();
    const stop = () => {
        clearTimeout(timeout);
        shell.terminate();
        input.disabled = true;
        status.textContent = "Explorer stopped. Use Stop, then Start to open a fresh session.";
    };
    window.addEventListener("pagehide", stop, { once: true });
    shell.onerror = stop;
    shell.onmessageerror = stop;
    const print = (text: string) => {
        // Render untrusted output literally. Do not interpret control sequences or HTML.
        history.textContent = ((history.textContent ?? "") + text).slice(-100000);
        screen.scrollTop = screen.scrollHeight;
    };
    const help = "Dotfiles explorer · Bash commands in memory\nTry cat zshrc, grep alias shared.sh or tree nvim. Use Linux for tmux and Neovim.\n\n";
    shell.onmessage = ({ data }) => {
        clearTimeout(timeout);
        if (!initialized) {
            status.textContent = "Offline · changes disappear when you leave";
            print(help);
        }
        prompt.textContent = data.cwd.replace(/^\/home\/visitor(?=\/|$)/, "~") + " $ ";
        print(data.text && !data.text.endsWith("\n") ? data.text + "\n" : data.text);
        input.readOnly = input.disabled = false;
        if (!initialized) {
            initialized = true;
            figure.dataset.startedMs = String(Math.round(performance.now() - started));
            window.parent.postMessage("terminal:ready", "*");
        }
    };
    window.addEventListener("message", event => {
        if (event.source === window.parent && event.data === "terminal:focus") input.focus();
    });
    screen.addEventListener("click", () => { if (!window.getSelection()?.toString()) input.focus(); });
    input.maxLength = 4096;
    input.onkeydown = event => {
        if (event.isComposing) return;
        if (event.key === "Escape") {
            window.parent.postMessage("terminal:release-focus", "*");
            return;
        }
        if (input.readOnly) return;
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            cursor = Math.max(0, Math.min(commands.length, cursor + (event.key === "ArrowUp" ? -1 : 1)));
            input.value = commands[cursor] ?? "";
            return;
        }
        if (event.key !== "Enter") return;
        event.preventDefault();
        const line = input.value;
        input.value = "";
        print(prompt.textContent + line + "\n");
        if (!line.trim()) return;
        commands.push(line);
        if (commands.length > 100) commands.shift();
        cursor = commands.length;
        if (line === "clear") { history.textContent = ""; return; }
        if (line === "help") { print(help); return; }
        input.readOnly = true;
        timeout = window.setTimeout(stop, 5000);
        shell.postMessage({ line });
    };
    timeout = window.setTimeout(stop, 15000);
    shell.postMessage({ files: JSON.parse(figure.dataset.files!) });
}

const figure = document.querySelector<HTMLElement>(".terminal-figure")!;
try {
    if (!figure.dataset.files) throw new Error("No file bundle");
    explore(figure);
} catch {
    figure.querySelector<HTMLElement>(".status")!.textContent = "Explorer unavailable. Open the Linux shell instead.";
}
