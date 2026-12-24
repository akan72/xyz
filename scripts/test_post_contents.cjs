const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "../site/scripts/post-contents.js"), "utf8");

function contents() {
    const events = {};
    const frames = [];
    const positions = { verification: 2600, takeaways: 3100, appendix: 3712 };
    const headings = Object.fromEntries(Object.entries(positions).map(([id, y]) => [
        id, { getBoundingClientRect: () => ({ top: y - context.scrollY }) },
    ]));
    class Anchor {
        constructor(id) { this.hash = `#${id}`; }
        setAttribute(name, value) { this[name] = value; }
        removeAttribute(name) { delete this[name]; }
    }
    class Details {
        open = true;
        setAttribute(name, value) { this[name] = value; }
    }
    const menus = [new Details(), {}].map(menu => Object.assign(menu, {
        links: Object.keys(positions).map(id => new Anchor(id)),
        querySelectorAll() { return this.links; },
        addEventListener(type, listener) { this[type] = listener; },
    }));
    let target;
    const context = {
        document: {
            documentElement: { scrollHeight: 4000 },
            querySelectorAll: () => menus,
            querySelector: () => headings[target],
            getElementById: id => headings[id],
        },
        window: { addEventListener: (name, fn) => (events[name] ??= []).push(fn) },
        requestAnimationFrame: fn => frames.push(fn),
        HTMLAnchorElement: Anchor,
        HTMLDetailsElement: Details,
        innerHeight: 1000,
        scrollY: 0,
    };
    runInNewContext(source, context);
    assert.equal(menus[0]["data-sticky"], "");
    assert.equal(menus[1]["data-sticky"], undefined);
    const emit = name => events[name].forEach(fn => fn());
    function flush() { frames.splice(0).forEach(fn => fn()); }
    flush();
    return {
        active: () => menus.map(menu => menu.links.find(link => link["aria-current"] === "location")?.hash),
        scroll(y) { context.scrollY = y; emit("scroll"); flush(); },
        jump(id, y) { target = id; this.scroll(y); emit("hashchange"); flush(); },
        click(id, y) {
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
