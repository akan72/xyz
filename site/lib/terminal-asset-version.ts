import { existsSync, readFileSync } from "node:fs";

const manifest = "public/terminal-assets/version.txt";
export const terminalAssetVersion = existsSync(manifest) ? readFileSync(manifest, "utf8").trim() : "";
