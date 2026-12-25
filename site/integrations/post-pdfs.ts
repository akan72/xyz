// After `astro build`, writes each post's PDF beside it (/writing/my-post.pdf),
// which the post's "Export as PDF" link downloads. tools/post-pdfs does the
// work, in Rust. It fails the build if a post can't be typeset.

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";

export default function postPdfs(): AstroIntegration {
    let root: string;
    let site: string;
    return {
        name: "post-pdfs",
        hooks: {
            "astro:config:done": ({ config }) => {
                root = fileURLToPath(config.root);
                site = config.site!;
            },
            "astro:build:done": ({ dir }) => {
                // CI compiles it once and points here (.github/workflows/deploy.yml)
                const program = process.env.POST_PDFS_BIN;
                const [command, ...args] = program
                    ? [resolve(root, program)]
                    : ["cargo", "run", "--release", "--locked", "--manifest-path", "tools/post-pdfs/Cargo.toml", "--"];
                execFileSync(command, [...args, fileURLToPath(dir), site], { cwd: root, stdio: "inherit" });
            },
        },
    };
}
