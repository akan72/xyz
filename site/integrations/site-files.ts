// After `astro build`, runs tools/site-files, in Rust, which writes the files
// made from the built pages: a Markdown copy of each one (/projects.md),
// llms.txt, llms-full.txt, sitemap.xml, their headers, and a PDF of each post.

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";

export default function siteFiles(): AstroIntegration {
    let root: string;
    let site: string;
    return {
        name: "site-files",
        hooks: {
            "astro:config:done": ({ config }) => {
                root = fileURLToPath(config.root);
                site = config.site!;
            },
            "astro:build:done": ({ dir }) => {
                // CI compiles it once and points here (.github/workflows/deploy.yml)
                const program = process.env.SITE_FILES_BIN;
                const [command, ...args] = program
                    ? [resolve(root, program)]
                    : ["cargo", "run", "--release", "--locked", "--manifest-path", "tools/site-files/Cargo.toml", "--bin", "site-files", "--"];
                execFileSync(command, [...args, fileURLToPath(dir), site], { cwd: root, stdio: "inherit" });
            },
        },
    };
}
