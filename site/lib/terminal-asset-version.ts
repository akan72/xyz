import { existsSync, readFileSync } from "node:fs";

export const hasExplorer = existsSync("public/terminal-assets/explore.json");
const manifest = "public/terminal-assets/version.txt";
export const terminalAssetVersion = existsSync(manifest) ? readFileSync(manifest, "utf8").trim() : "";

function parts(mode: "state" | "shell") {
    const file = `public/terminal-assets/${mode}/count.json`;
    const count = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : 0;
    return Number.isSafeInteger(count) && count > 0 && count <= 256 ? count : undefined;
}
export const terminalStatePartCount = parts("state");
export const terminalShellPartCount = parts("shell");
