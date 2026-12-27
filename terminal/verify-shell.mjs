// Test the compressed shell through v86. No browser or deployment needed.
import { resolve } from "node:path";
import { V86 } from "v86";
import { buildConsole } from "./build-console.mjs";
import { vmOptions } from "./vm-options.ts";

const dir = resolve(process.argv[2]) + "/";
const vm = new V86({ ...vmOptions(dir), initial_state: { url: dir + "shell.bin.zst" } });
const tty = buildConsole(vm);
const decoder = new TextDecoder();
let output = "";
const started = performance.now();
const timer = setTimeout(() => {
    console.error("Shell replay timed out", output.slice(-400));
    process.exit(1);
}, 120_000);
vm.add_listener("emulator-loaded", () => {
    const { net, virtio_net } = vm.v86.cpu.devices;
    if (net || virtio_net || vm.network_adapter) throw new Error("Unexpected network device");
    tty.resize(120, 32);
    tty.key("\x01r");
    tty.key(" [[ $PWD = $HOME/dotfiles && $USER = visitor && -n $TMUX && -n $ZSH_VERSION && -f /run/trimmed ]] && [[ $(ls /sys/class/net) = lo ]] && command -v nvim && printf 'offline-%s\\n' verified\r");
});
vm.add_listener("virtio-console0-output-bytes", async bytes => {
    output += decoder.decode(bytes, { stream: true });
    const text = output.replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b[()][0-9A-Z]|\x1b[=>]/g, "");
    if (!text.includes("offline-verified")) return;
    clearTimeout(timer);
    console.log("Verified offline tmux shell in", Math.round(performance.now() - started), "ms");
    await vm.stop();
    vm.destroy();
});
