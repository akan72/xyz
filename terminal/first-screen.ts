// Turn a redraw from the saved VM into inert text for the loading view.
// Use the same VT engine as the browser so cursor motion and erases work.
import { readFileSync } from "node:fs";
import { CellFlags, Ghostty } from "ghostty-web";

type Run = { color: string; background: string; bold: boolean; text: string };
export type FirstScreen = Run[][];

export function firstScreen(dir: string, redraw: string, cols: number, rows: number): FirstScreen {
    const module = new WebAssembly.Module(readFileSync(dir + "ghostty-vt.wasm"));
    const ghostty = new Ghostty(new WebAssembly.Instance(module, { env: { log() {} } }));
    const vt = ghostty.createTerminal(cols, rows, { fgColor: 0xebdbb2, bgColor: 0x282828 });
    try {
        vt.write(redraw);
        vt.update();
        // Leave out the clock. The icon font loads with the live session.
        return Array.from({ length: rows - 1 }, (_, y) => {
            const runs: Run[] = [];
            for (const cell of vt.getLine(y)!) {
                const { fg_r, fg_g, fg_b, bg_r, bg_g, bg_b, flags, codepoint } = cell;
                let color = `rgb(${fg_r},${fg_g},${fg_b})`;
                let background = `rgb(${bg_r},${bg_g},${bg_b})`;
                if (flags & CellFlags.INVERSE) [color, background] = [background, color];
                const bold = Boolean(flags & CellFlags.BOLD);
                const last = runs.at(-1);
                if (!last || last.color !== color || last.background !== background || last.bold !== bold) {
                    runs.push({ color, background, bold, text: "" });
                }
                runs.at(-1)!.text += String.fromCodePoint(codepoint || 32).replace(/\p{Co}/u, " ");
            }
            return runs;
        });
    } finally {
        vt.free();
    }
}
