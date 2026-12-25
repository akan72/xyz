import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readScript } from "./read-script.ts";

const source = readScript("post-contents");

interface Menu {
    [attribute: string]: unknown;
    open?: boolean;
    links: { hash: string; [attribute: string]: unknown }[];
    click(event: { target?: object }): void;
}

function contents() {
    const events: Record<string, (() => void)[]> = {};
    const frames: (() => void)[] = [];
    const positions: Record<string, number> = { verification: 2600, takeaways: 3100, appendix: 3712 };
    const headings: Record<string, object> = Object.fromEntries(Object.entries(positions).map(([id, y]) => [
        id, { getBoundingClientRect: () => ({ top: y - context.scrollY }) },
    ]));
    class Anchor {
        hash: string;
        [attribute: string]: unknown;
        constructor(id: string) { this.hash = `#${id}`; }
        setAttribute(name: string, value: unknown) { this[name] = value; }
        removeAttribute(name: string) { delete this[name]; }
    }
    class Details {
        [attribute: string]: unknown;
        open = true;
        setAttribute(name: string, value: unknown) { this[name] = value; }
    }
    const menus = ([new Details(), {}] as Menu[]).map(menu => Object.assign(menu, {
        links: Object.keys(positions).map(id => new Anchor(id)),
        querySelectorAll(this: Menu) { return this.links; },
        addEventListener(this: Menu, type: string, listener: unknown) { this[type] = listener; },
    }));
    let target: string;
    const context = {
        document: {
            documentElement: { scrollHeight: 4000 },
            querySelectorAll: () => menus,
            querySelector: () => headings[target],
            getElementById: (id: string) => headings[id],
        },
        window: { addEventListener: (name: string, fn: () => void) => (events[name] ??= []).push(fn) },
        requestAnimationFrame: (fn: () => void) => frames.push(fn),
        HTMLAnchorElement: Anchor,
        HTMLDetailsElement: Details,
        innerHeight: 1000,
        scrollY: 0,
    };
    runInNewContext(source, context);
    assert.equal(menus[0]["data-sticky"], "");
    assert.equal(menus[1]["data-sticky"], undefined);
    const emit = (name: string) => events[name].forEach(fn => fn());
    function flush() { frames.splice(0).forEach(fn => fn()); }
    flush();
    return {
        active: () => menus.map(menu => menu.links.find(link => link["aria-current"] === "location")?.hash),
        scroll(y: number) { context.scrollY = y; emit("scroll"); flush(); },
        jump(id: string, y: number) { target = id; this.scroll(y); emit("hashchange"); flush(); },
        click(id: string, y: number) {
            menus[0].click({ target: menus[0].links.find(link => link.hash === `#${id}`) });
            target = id;
            this.scroll(y);
            assert.equal(menus[0].open, false);
        },
    };
}

test("scrolling to the bottom highlights the last heading below the reading line", () => {
    const menu = contents();
    menu.scroll(2990);
    assert.deepEqual(menu.active(), ["#takeaways", "#takeaways"]);
    menu.scroll(3000);
    assert.deepEqual(menu.active(), ["#appendix", "#appendix"]);
});

test("a click or hash jump selects its target until scrolling resumes", () => {
    const menu = contents();
    menu.click("appendix", 3000);
    assert.deepEqual(menu.active(), ["#appendix", "#appendix"]);
    menu.jump("verification", 3000);
    assert.deepEqual(menu.active(), ["#verification", "#verification"]);
    menu.scroll(2990);
    assert.deepEqual(menu.active(), ["#takeaways", "#takeaways"]);
});
