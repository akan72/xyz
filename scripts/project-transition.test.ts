import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readScript } from './read-script.ts';

// The inline <head> script the projects page renders before subway-vis.ts
const head = readScript('subway-transition');
const renderer = readScript('subway-vis');

interface Reveal { viewTransition: { finished: Promise<unknown> } | null }

function page(supported = true, near = true) {
  let reveal: (event: Reveal) => void, intersect: ((value: boolean) => void) | undefined;
  const scripts: { src: string; onerror(): void }[] = [];
  const context = vm.createContext({
    window: { ...(supported ? { onpagereveal: null } : {}), addEventListener: (_: string, fn: typeof reveal) => { reveal = fn; } },
    document: {
      getElementById: (id: string) => id === 'subway-vis' ? { parentElement: { closest: () => ({ dataset: {} }) } } : id === 'subway-vis-caption' ? { parentElement: {} } : null,
      createElement: (kind: string) => kind === 'canvas' ? { getContext: () => ({}) } : {},
      head: { appendChild: (script: typeof scripts[number]) => scripts.push(script) },
      addEventListener() {}, removeEventListener() {}, hidden: false,
    },
    WebSocket: class { constructor() { throw new Error('No feed in lifecycle test'); } },
    IntersectionObserver: class {
      constructor(fn: (entries: object[]) => void, options: IntersectionObserverInit) { if (options.rootMargin) intersect = value => fn([{ isIntersecting: value }]); }
      observe() { if (near) intersect?.(true); }
      disconnect() {}
    },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    matchMedia: () => ({ matches: false }), location: { search: '' },
    setTimeout: () => 0, clearTimeout() {}, cancelAnimationFrame() {}, console,
  });
  vm.runInContext(head, context);
  vm.runInContext(renderer, context);
  return { scripts, reveal: (event: Reveal) => reveal(event), pause: () => context.window.xyzPauseProjects(), intersect: (value: boolean) => intersect!(value) };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('Hydra is not evaluated while the incoming page is fading', async () => {
  const p = page();
  await flush();
  assert.equal(p.scripts.length, 0);
  let finish!: (value?: unknown) => void;
  p.reveal({ viewTransition: { finished: new Promise(resolve => { finish = resolve; }) } });
  await flush();
  assert.equal(p.scripts.length, 0);
  finish();
  await flush();
  assert.equal(p.scripts.length, 1);
  assert.match(p.scripts[0].src, /cdn\.jsdelivr\.net/);
});

test('leaving before reveal prevents late renderer startup during the outgoing fade', async () => {
  const p = page();
  p.pause();
  p.reveal({ viewTransition: null });
  await flush();
  assert.equal(p.scripts.length, 0);
});

test('a skipped transition still starts the live preview', async () => {
  const p = page();
  p.reveal({ viewTransition: { finished: Promise.reject(new Error('Skipped')) } });
  await flush();
  assert.equal(p.scripts.length, 1);
});

test('direct loads and reduced-motion navigation do not wait for a transition', async () => {
  const p = page();
  p.reveal({ viewTransition: null });
  await flush();
  assert.equal(p.scripts.length, 1);
});

test('browsers without pagereveal keep the live preview', async () => {
  const p = page(false);
  await flush();
  assert.equal(p.scripts.length, 1);
});

test('a failed CDN starts the fallback loader after the transition', async () => {
  const p = page(false);
  await flush();
  p.scripts[0].onerror();
  await flush();
  assert.equal(p.scripts.length, 2);
  assert.match(p.scripts[1].src, /unpkg\.com/);
});

test('the preview does not load Hydra until it nears the viewport', async () => {
  const p = page(false, false);
  p.intersect(false);
  await flush();
  assert.equal(p.scripts.length, 0);
  p.intersect(true);
  await flush();
  assert.equal(p.scripts.length, 1);
});

// Exercise the real frame scheduler without WebGL or a live network feed.
function scheduler(reduced = false) {
  const callbacks = new Map<number, (time: number) => void>();
  let next = 1, ticks = 0, shown = 0, destroyed = 0, intersect: (entries: object[]) => void, visibility: () => void;
  const context = vm.createContext({
    hydra: { tick() { ticks++; }, regl: { destroy() { destroyed++; } } },
    window: {}, disposed: false, suspended: false, activeSocket: null, socketTimer: null, retryTimer: null, clearTimeout() {},
    document: { hidden: false, addEventListener: (_: string, fn: () => void) => { visibility = fn; }, removeEventListener() {} },
    matchMedia: () => ({ matches: reduced }), performance: { now: () => 0 },
    requestAnimationFrame: (fn: (time: number) => void) => { const id = next++; callbacks.set(id, fn); return id; },
    cancelAnimationFrame: (id: number) => callbacks.delete(id),
    IntersectionObserver: class { constructor(fn: typeof intersect) { intersect = fn; } observe() {} disconnect() {} },
    box: {}, show() { shown++; }, drawInputs() {},
  });
  const loop = renderer.slice(renderer.indexOf('  // --- frame loop:'), renderer.indexOf('  // --- data:'));
  vm.runInContext(loop + '\nthis.begin = () => { scene = {}; settle(); }; this.start = start;', context);
  return {
    begin: () => context.begin(), start: () => context.start(),
    step(t = 16) { const [id, fn] = callbacks.entries().next().value!; callbacks.delete(id); fn(t); },
    visible(value: boolean) { intersect([{ isIntersecting: value }]); },
    hidden(value: boolean) { context.document.hidden = value; visibility(); },
    pause: () => context.window.xyzPauseProjects(), dispose: () => context.window.xyzDisposeProjects(),
    get destroyed() { return destroyed; }, get ticks() { return ticks; }, get shown() { return shown; }, get pending() { return callbacks.size; },
  };
}

test('the preview settles across frames and reveals only when the feedback is ready', () => {
  const s = scheduler();
  s.start();
  assert.equal(s.pending, 0, 'no animation before the first snapshot');
  s.begin();
  assert.equal(s.ticks, 0, 'startup must yield before rendering');
  for (let i = 1; i <= 24; i++) {
    s.step(i * 16);
    assert.equal(s.ticks, i, 'one warmup tick per animation frame');
    assert.equal(s.shown, i === 24 ? 1 : 0);
    assert.equal(s.pending, 1, 'one loop, including after reveal');
  }
  s.step(400);
  assert.equal(s.ticks, 25, 'normal animation continues');
  assert.equal(s.shown, 1, 'no repeated reveal');
});

test('reduced motion settles a static preview and leaves no ongoing frame loop', () => {
  const s = scheduler(true);
  s.begin();
  for (let i = 0; i < 24; i++) s.step();
  assert.equal(s.ticks, 24);
  assert.equal(s.shown, 1);
  assert.equal(s.pending, 0);
  s.hidden(true); s.hidden(false); s.visible(false); s.visible(true);
  assert.equal(s.pending, 0);
});

test('warmup finishes offscreen so the figure is ready when it scrolls in, then the loop stops', () => {
  const s = scheduler();
  s.visible(false);
  s.begin();
  assert.equal(s.pending, 1, 'warmup starts while offscreen');
  s.step(); s.visible(false);
  assert.equal(s.pending, 1, 'scrolling away does not interrupt warmup');
  for (let i = 1; i < 24; i++) s.step();
  assert.equal(s.ticks, 24);
  assert.equal(s.shown, 1);
  assert.equal(s.pending, 1);
  s.step();
  assert.equal(s.ticks, 24, 'no animation offscreen once warm');
  assert.equal(s.pending, 0);
  s.visible(true);
  assert.equal(s.pending, 1);
});

test('warmup pauses on hidden tabs, then resumes without a second loop', () => {
  const s = scheduler();
  s.begin(); s.step();
  s.hidden(true);
  assert.equal(s.pending, 0);
  assert.equal(s.ticks, 1);
  s.hidden(false); s.start();
  assert.equal(s.pending, 1);
  for (let i = 1; i < 24; i++) s.step();
  assert.equal(s.ticks, 24);
  assert.equal(s.shown, 1);
});

test('leaving Projects cancels rendering permanently and returning creates a fresh scheduler', () => {
  const first = scheduler();
  first.begin(); first.step(); first.pause();
  assert.equal(first.pending, 0);
  first.visible(true); first.hidden(false);
  assert.equal(first.pending, 0);
  first.dispose(); first.dispose();
  assert.equal(first.destroyed, 1, "paused renderer releases WebGL resources exactly once");
  first.start();
  assert.equal(first.pending, 0);
  const second = scheduler(); second.begin(); second.step();
  assert.equal(second.ticks, 1);
  assert.equal(second.pending, 1);
});
