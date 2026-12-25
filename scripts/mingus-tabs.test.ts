import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readScript } from './read-script.ts';

const script = readScript('mingus-tabs');
const SRC = 'https://alexkan.xyz/mingus/sql?embed';

// The figure in site/components/MingusEmbed.astro, with just what mingus-tabs.ts reads
interface Panel {
  dataset: { src?: string }; hidden: boolean; frames: { src?: string }[];
  querySelector(selector: string): object | null; append(child: { src?: string }): void;
}
interface Target { closest(selector: string): object | null }
type Listener = { fn(event: object): void; capture: boolean };

function page(observed = false, wide = false) {
  const listeners: Record<string, Listener> = {};
  const panel = (src: string, hidden: boolean): Panel => ({
    dataset: src ? { src } : {}, hidden, frames: [],
    querySelector(selector) { return selector === 'iframe' ? this.frames[0] ?? null : null; },
    append(child) { this.frames.push(child); },
  });
  const panels: Record<string, Panel> = { 'mingus-panel-map': panel('https://alexkan.xyz/mingus/?embed', false), 'mingus-panel-sql': panel(SRC, true) };
  const figure = { querySelector: (selector: string) => panels[selector.slice(1)], querySelectorAll: (): object[] => tabs };
  const tablist = { querySelectorAll: (): object[] => tabs };
  const tab = (controls: string, selected: boolean) => ({
    attrs: { 'aria-controls': controls, 'aria-selected': String(selected) } as Record<string, string>, tabIndex: selected ? 0 : -1, parentElement: tablist,
    getAttribute(name: string) { return this.attrs[name]; }, setAttribute(name: string, value: string) { this.attrs[name] = value; }, focus() {},
    closest(selector: string): object | null { return selector === '.mingus-embed' ? figure : selector === '.mingus-embed [role="tab"]' ? this : null; },
  });
  const tabs = [tab('mingus-panel-map', true), tab('mingus-panel-sql', false)];
  let intersection: (value: boolean) => void;
  let disconnected = 0;
  let mediaListener: (() => void) | undefined;
  const media = {
    matches: wide,
    addEventListener(type: string, fn: () => void) { if (type === 'change') mediaListener = fn; },
  };
  const stage = {
    isConnected: true,
    closest: (selector: string) => selector === '.mingus-embed' ? figure : null,
    querySelector: figure.querySelector,
  };
  vm.runInContext(script, vm.createContext({
    matchMedia: () => media,
    IntersectionObserver: class {
      constructor(fn: (entries: object[], observer: object) => void) { intersection = value => fn([{ intersectionRatio: value ? 1 : 0 }], this); }
      observe(target: object) { assert.equal(target, stage); }
      disconnect() { disconnected++; }
    },
    document: {
      querySelector: () => observed ? stage : null,
      addEventListener: (type: string, fn: Listener['fn'], capture = false) => { listeners[type] = { fn, capture }; },
      createElement: () => ({}),
    },
  }));
  const fire = (type: string, target?: Target, extra = {}) => listeners[type].fn({ target, preventDefault() {}, ...extra });
  const resize = (nextWide: boolean) => { media.matches = nextWide; mediaListener?.(); };
  return { listeners, fire, resize, intersect: (value: boolean) => intersection(value), get disconnected() { return disconnected; }, map: { tab: tabs[0], panel: panels['mingus-panel-map'] }, sql: { tab: tabs[1], panel: panels['mingus-panel-sql'] } };
}

test('the default map starts near the viewport and observes incoming pages', () => {
  const p = page(true);
  p.intersect(false);
  assert.equal(p.map.panel.frames.length, 0);
  p.fire('xyz:navigated');
  assert.equal(p.disconnected, 1);
  p.intersect(true);
  assert.equal(p.map.panel.frames.length, 1);
  assert.equal(p.map.panel.frames[0].src, 'https://alexkan.xyz/mingus/?embed');
  assert.equal(p.sql.panel.frames.length, 0);
});

test('hovering the SQL tab starts its frame behind the map, and nothing loads before that', () => {
  const p = page();
  assert.equal(p.sql.panel.frames.length, 0);
  p.fire('pointerenter', { closest: () => null });
  p.fire('pointerenter', p.map.tab);
  assert.equal(p.sql.panel.frames.length, 0);
  p.fire('pointerenter', p.sql.tab);
  assert.equal(p.sql.panel.frames.length, 1);
  assert.equal(p.sql.panel.frames[0].src, SRC);
  assert.equal(p.sql.panel.hidden, true);
  assert.equal(p.map.panel.hidden, false);
  assert.equal(p.sql.tab.attrs['aria-selected'], 'false');
  // pointerenter and focus don't bubble, so the document only sees them while capturing
  assert.equal(p.listeners.pointerenter.capture, true);
  assert.equal(p.listeners.focus.capture, true);
});

test('focusing the SQL tab also starts the frame, and selecting it shows that same frame', () => {
  const p = page();
  p.fire('focus', p.sql.tab);
  const frame = p.sql.panel.frames[0];
  assert.ok(frame);
  p.fire('pointerenter', p.sql.tab);
  p.fire('click', p.sql.tab);
  assert.deepEqual(p.sql.panel.frames, [frame]);
  assert.equal(p.sql.panel.hidden, false);
  assert.equal(p.map.panel.hidden, true);
  assert.equal(p.sql.tab.attrs['aria-selected'], 'true');
  assert.equal(p.sql.tab.tabIndex, 0);
});

test('a click or arrow key with no hover first still creates the frame', () => {
  const clicked = page();
  clicked.fire('click', clicked.sql.tab);
  assert.equal(clicked.sql.panel.frames.length, 1);
  assert.equal(clicked.sql.panel.hidden, false);
  const keyed = page();
  keyed.fire('keydown', keyed.map.tab, { key: 'ArrowRight' });
  assert.equal(keyed.sql.panel.frames.length, 1);
  assert.equal(keyed.sql.tab.attrs['aria-selected'], 'true');
});

test('wide viewports show both panels side by side and load both near the viewport', () => {
  const p = page(true, true);
  assert.equal(p.map.panel.hidden, false);
  assert.equal(p.sql.panel.hidden, false);
  assert.equal(p.map.panel.frames.length, 0);
  assert.equal(p.sql.panel.frames.length, 0);
  p.intersect(true);
  assert.equal(p.map.panel.frames.length, 1);
  assert.equal(p.sql.panel.frames.length, 1);
  assert.equal(p.sql.panel.frames[0].src, SRC);
});

test('widening into side-by-side mode reveals and loads the SQL panel, and narrowing restores tabs', () => {
  const p = page(true, false);
  p.intersect(true);
  assert.equal(p.map.panel.frames.length, 1);
  assert.equal(p.sql.panel.frames.length, 0);
  assert.equal(p.sql.panel.hidden, true);
  p.resize(true);
  assert.equal(p.sql.panel.hidden, false);
  assert.equal(p.sql.panel.frames.length, 1);
  p.resize(false);
  assert.equal(p.map.panel.hidden, false);
  assert.equal(p.sql.panel.hidden, true);
});
