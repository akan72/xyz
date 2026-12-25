import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readScript } from './read-script.ts';

const source = readScript('screensaver');
const flush = () => new Promise(resolve => setImmediate(resolve));

async function saver() {
  const events: Record<string, () => void> = {}, timers = new Map<number, { fn(): void; ms: number }>();
  const overlays: { hidden: boolean; style: Record<string, string> }[] = [];
  const browserEvents: Record<string, ((event: object) => void)[]> = {};
  let terminalRunning = false;
  let next = 0;
  const context = vm.createContext({
    URL, import: undefined, console,
    fetch: async () => ({ ok: true, text: async () => '<svg />' }),
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    MutationObserver: class { observe() {} },
    document: {
      hidden: false, documentElement: { dataset: { theme: 'light' } },
      querySelector: (selector: string) => terminalRunning && selector === '.terminal-figure iframe' ? {} : null,
      body: { append: (el: typeof overlays[number]) => overlays.push(el) },
      addEventListener: (type: string, fn: () => void) => { events[type] = fn; },
      createElement: () => ({
        style: {}, firstElementChild: { style: {} }, clientWidth: 390, clientHeight: 844, offsetWidth: 100, offsetHeight: 50,
        setAttribute() {}, append() {}, addEventListener() {}, animate: () => ({ cancel() {} }),
      }),
    },
    setTimeout: (fn: () => void, ms = 0) => { timers.set(++next, { fn, ms }); return next; },
    clearTimeout: (id: number) => timers.delete(id), setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    addEventListener: (type: string, fn: (event: object) => void) => { (browserEvents[type] ||= []).push(fn); },
  });
  // Only substitute the module's static URL resolution; run its real idle/dismiss logic.
  vm.runInContext(source, context);
  await flush();
  return { events, timers, overlays, browserEvents,
    setTerminalRunning(running: boolean) { terminalRunning = running; },
    idle() { const [id, timer] = [...timers].find(([, timer]) => timer.ms === 5000)!; timers.delete(id); timer.fn(); },
  };
}

test('the screensaver stays off while the terminal iframe exists', async () => {
  const s = await saver();
  s.setTerminalRunning(true);
  s.idle();
  assert.equal(s.overlays[0].hidden, true);
  s.setTerminalRunning(false);
  s.idle();
  assert.equal(s.overlays[0].hidden, false);
});

test('content navigation starts the same five-second idle period without another overlay', async () => {
  const s = await saver(); const originalTimer = [...s.timers.keys()][0];
  s.events['xyz:navigated'](); s.events['xyz:navigated']();
  assert.equal(s.timers.has(originalTimer), false);
  assert.equal(s.timers.size, 1);
  assert.equal([...s.timers.values()][0].ms, 5000);
  assert.equal(s.overlays.length, 1);
});

test('Back/Forward navigation dismisses an active saver as a new document would', async () => {
  const s = await saver(); s.idle();
  assert.equal(s.overlays[0].hidden, false);
  s.events['xyz:navigated']();
  assert.equal(s.overlays[0].hidden, true);
  assert.equal([...s.timers.values()][0].ms, 5000);
});

test('the first pointer press still dismisses the saver and consumes the rest of that click', async () => {
  const s = await saver(); s.idle();
  s.browserEvents.mousedown[0]({ type: 'mousedown' });
  assert.equal(s.overlays[0].style.opacity, '0');
  assert.equal(s.overlays[0].hidden, false, 'overlay stays through mouse release');
  s.browserEvents.mouseup[0]({});
  [...s.timers.values()].find(timer => timer.ms === 0)!.fn();
  assert.equal(s.overlays[0].hidden, true);
});

test('input inside the mingus frame restarts the idle period; other messages do not', async () => {
  const s = await saver(); const originalTimer = [...s.timers.keys()][0];
  const message = s.browserEvents.message[0];
  message({ origin: 'https://evil.example', data: { type: 'mingus:activity' } });
  message({ origin: 'https://alexkan.xyz', data: { type: 'something-else' } });
  assert.equal(s.timers.has(originalTimer), true);
  message({ origin: 'https://alexkan.xyz', data: { type: 'mingus:activity' } });
  assert.equal(s.timers.has(originalTimer), false);
  assert.equal([...s.timers.values()][0].ms, 5000);
});

test('a frame message arriving after the saver starts leaves it up', async () => {
  const s = await saver(); s.idle();
  s.browserEvents.message[0]({ origin: 'https://alexkan.xyz', data: { type: 'mingus:activity' } });
  assert.equal(s.overlays[0].hidden, false);
});
