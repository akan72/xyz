import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Keep hot launch paths together. Put every other file in small on-demand
// chunks; a single larger file can occupy a chunk of its own.
export function packFiles(flat, destination, groups, fsroot) {
    const index = Object.create(null);
    const write = (group, files, limit) => {
        let parts = [], offset = 0, part = 0;
        const name = () => group + "-" + part + ".bin";
        const flush = () => {
            if (!parts.length) return;
            writeFileSync(join(destination, name()), Buffer.concat(parts, offset));
            parts = [];
            offset = 0;
            part++;
        };
        for (const file of files) {
            if (file in index) continue;
            const path = join(flat, file);
            if (offset + statSync(path).size > limit) flush();
            const data = readFileSync(path);
            index[file] = [name(), offset, data.length];
            parts.push(data);
            offset += data.length;
        }
        flush();
    };
    for (const { name, files } of groups) write(name, files, 16 * 1024 ** 2);
    // Keep nearby paths together, so e.g. Git can scan one directory with few reads.
    const remaining = new Set(readdirSync(flat));
    function* inTreeOrder(entries) {
        for (const [, , , , , , value] of entries) {
            if (Array.isArray(value)) yield* inTreeOrder(value);
            else if (remaining.delete(value)) yield value;
        }
    }
    write("fs", [...inTreeOrder(fsroot), ...remaining], 2 * 1024 ** 2);
    writeFileSync(join(destination, "index.json"), JSON.stringify(index));
}
