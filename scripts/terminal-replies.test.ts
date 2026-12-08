import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalReplies, terminalResponseQueue } from "../site/scripts/terminal-replies.ts";

test("terminal replies are sent in a burst ahead of buffered keys", () => {
    const writes: string[] = [];
    const scheduled: (() => void)[] = [];
    const queue = terminalResponseQueue(text => writes.push(text), flush => scheduled.push(flush));
    queue.reply("\x1b[?1;2c");
    queue.key("x");
    queue.reply("\x1b[0n");
    assert.equal(scheduled.length, 1);
    assert.deepEqual(writes, []);
    scheduled.shift()!();
    queue.key("y");
    assert.deepEqual(writes, ["\x1b[?1;2c\x1b[0nx", "y"]);
});

test("terminal startup queries get serial replies even across output chunks", () => {
    const replies: string[] = [];
    const onOutput = terminalReplies(
        { foreground: "#ebdbb2", background: "#282828" },
        value => replies.push(value),
    );
    const encoder = new TextEncoder();
    for (const chunk of ["output\x1b[?2026$", "p\x1b[c\x1b]11;", "?\x1b", "\\\x1bP+q5463;524742;7878\x1b\\",
        "\x1b[0m\x1b[48;2;4;5;6m\x1bP$qm\x1b\\\x1b]10;?\x07\x1b[>0q\x1b[6n", "more output"]) {
        onOutput(encoder.encode(chunk));
    }
    assert.deepEqual(replies, [
        "\x1b[?2026;0$y", "\x1b[?1;2c", "\x1b]11;rgb:2828/2828/2828\x1b\\",
        "\x1bP1+r5463\x1b\\", "\x1bP1+r524742\x1b\\", "\x1bP0+r7878\x1b\\", "\x1bP1$r0;48:2:4:5:6m\x1b\\",
        "\x1b]10;rgb:ebeb/dbdb/b2b2\x07", "\x1bP>|ghostty-web\x1b\\",
    ]);
});
