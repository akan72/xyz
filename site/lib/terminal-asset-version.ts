import { existsSync, readFileSync } from "node:fs";

const manifest = "public/terminal-assets/version.txt";
export const terminalAssetVersion = existsSync(manifest) ? readFileSync(manifest, "utf8").trim() : "";

const countFile = "public/terminal-assets/state/count.json";
const partCount = existsSync(countFile) ? Number(readFileSync(countFile, "utf8").trim()) : 0;
export const terminalStatePartCount = Number.isSafeInteger(partCount) && partCount > 0 ? partCount : undefined;
