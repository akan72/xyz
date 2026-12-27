// Runs only inside the sandboxed dotfiles explorer. No host filesystem,
// command execution bridge, JS/Python interpreter or network commands.
import { Bash } from "just-bash/browser";

const home = "/home/visitor";
let cwd: string;
let env: Record<string, string>;
let bash: Bash;

self.onmessage = async ({ data }) => {
    if (data.files) {
        cwd = home + "/dotfiles";
        env = { HOME: home, USER: "visitor", PWD: cwd };
        const files = Object.fromEntries(Object.entries(data.files as Record<string, string>)
            .map(([path, body]) => [cwd + "/" + path, body]));
        bash = new Bash({
            files, cwd, env, python: false, javascript: false,
            commands: ["ls", "cat", "head", "tail", "pwd", "grep", "find", "sort", "uniq", "cut", "wc",
                "tr", "echo", "printf", "sed", "awk", "diff", "cp", "mv", "mkdir", "rm", "touch", "basename",
                "dirname", "seq", "which", "date", "env", "tree", "tee", "true", "false"],
            executionLimits: {
                maxSourceBytes: 8192, maxCommandCount: 500, maxLoopIterations: 2000, maxOutputSize: 65536,
                maxFileSystemBytes: 2 ** 20, maxLiveBytes: 8 * 2 ** 20, maxExecutionTimeMs: 2500,
            },
        });
        // Report readiness only once the shell can execute a real command.
        const result = await bash.exec("ls -1");
        if (result.exitCode !== 0) throw new Error("Unable to list dotfiles");
        self.postMessage({ cwd, text: result.stdout });
        return;
    }
    const result = await bash.exec(data.line, { env, cwd });
    env = result.env;
    cwd = env.PWD || cwd;
    self.postMessage({ cwd, text: (result.stdout + result.stderr).slice(0, 65536), code: result.exitCode });
};
