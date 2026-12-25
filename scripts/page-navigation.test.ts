import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readScript } from './read-script.ts';

const source = readScript('page-navigation');
const flush = () => new Promise(resolve => setImmediate(resolve));

// A small DOM fixture exercises the real navigation controller, not a second router.
type Handlers = Record<string, (event: object) => void>;
interface ClickEvent { target: object; button: number; detail: number; defaultPrevented?: boolean; preventDefault(): void }
interface Entry { state: object; url: string }

function app(reduced = false) {
  const events: Handlers = {}, browserEvents: Handlers = {}, assigned: string[] = [];
  const requests: { url: string; resolve(response: object): void; reject(error: Error): void }[] = [];
  const animations: { finish(): void }[] = [];
  let counter = 0, mounts = 0, disposals = 0;
  class Element {
    tag: string; children: Element[]; dataset: Record<string, string>; attrs: Record<string, string>;
    parent?: Element | null; links?: Element[]; path?: string;
    href = ''; target = ''; closest: (selector: string) => Element | null = () => null;
    constructor(tag: string) { this.tag = tag; this.children = []; this.dataset = {}; this.attrs = {}; }
    append(el: Element) { el.remove(); this.children.push(el); el.parent = this; }
    before(el: Element) { const siblings = this.parent!.children; siblings.splice(siblings.indexOf(this), 0, el); el.parent = this.parent; }
    remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
    getAttribute(k: string) { return this.attrs[k]; }
    removeAttribute(k: string) { delete this.attrs[k]; }
    hasAttribute(k: string) { return Object.hasOwn(this.attrs, k); }
    focus() { document.focused = this; }
    querySelectorAll(selector: string): Element[] { return selector === 'a' ? this.links || [] : []; }
    querySelector(_selector: string): Element | null { return null; }
    animate() {
      let resolve: (value?: unknown) => void, reject: (error: Error) => void;
      const animation = { finished: new Promise((yes, no) => { resolve = yes; reject = no; }), cancel() { reject(new Error('cancelled')); }, finish: () => resolve() };
      animations.push(animation);
      return animation;
    }
  }
  const body = new Element('body'), head = new Element('head'), header = new Element('header'), initialMain = new Element('main');
  header.links = ['/', '/writing', '/projects', '/contact'].map(path => {
    const link = new Element('a'); link.href = 'https://example.test' + path; link.target = ''; link.closest = () => link; return link;
  });
  // Page.astro renders <main> inside .page-shell, so the script never moves it
  const shell = new Element('div');
  shell.querySelector = (selector: string) => selector === ':scope > main' ? shell.children.find(el => el.tag === 'main') || null : null;
  body.append(header); body.append(shell); shell.append(initialMain);
  const initialStyle = new Element('style');
  head.append(initialStyle);
  const mains = () => body.children.flatMap(el => el.tag === 'main' ? [el] : el.children.filter(child => child.tag === 'main'));
  const pageStyles = () => head.children.filter(el => el.tag === 'style' && Object.hasOwn(el.dataset, 'pageStyle'));
  const document = {
    body, head, title: 'Main',
    focused: undefined as Element | undefined, lastEvent: '', transitionAtNavigated: undefined as Promise<unknown> | undefined,
    querySelector(selector: string): Element | null { if (selector === '.site-header') return header; if (selector === '.page-shell') return shell; if (selector === 'main') return mains()[0]; return null; },
    querySelectorAll(selector: string) { if (selector === 'head > style') return [initialStyle]; return pageStyles(); },
    createElement: (tag: string) => new Element(tag),
    importNode(el: Element) { const copy = new Element(el.tag); copy.path = el.path; copy.dataset = { ...el.dataset }; return copy; },
    addEventListener: (name: string, fn: Handlers[string]) => { events[name] = fn; },
    dispatchEvent: (event: Event) => { document.lastEvent = event.type; document.transitionAtNavigated = context.window.__pageTransitionFinished; },
  };
  const location = Object.assign(new URL('https://example.test/'), {
    assign: (url: string) => { assigned.push(url); },
    reload: () => { assigned.push(location.href); },
  });
  const history = { state: { unrelated: 'preserved' } as Record<string, unknown>, entries: [] as Entry[], replaceState(state: Record<string, unknown>) { this.state = state; }, pushState(state: Record<string, unknown>, _: string, url: string) { this.state = state; this.entries.push({ state, url }); location.href = url; } };
  const context = vm.createContext({
    document, location, history, URL, Event, AbortController,
    crypto: { randomUUID: () => String(++counter) }, scrollX: 0, scrollY: 0,
    scrollTo: (pos: { left: number; top: number }) => { context.scrollX = pos.left; context.scrollY = pos.top; },
    matchMedia: () => ({ matches: reduced }), setTimeout: () => 1, clearTimeout() {},
    addEventListener: (name: string, fn: Handlers[string]) => { browserEvents[name] = fn; },
    window: { xyzMountProjects() { mounts++; context.window.xyzDisposeProjects = () => { disposals++; }; }, xyzPauseProjects() {} },
    fetch: (url: string) => new Promise((resolve, reject) => requests.push({ url, resolve, reject })),
    DOMParser: class {
      parseFromString(path: string) {
        const main = new Element('main'); main.path = path;
        const style = new Element('style');
        return { title: path, head: { querySelectorAll: () => [] }, querySelector: (selector: string) => selector === 'main' ? main : header, querySelectorAll: () => [style] };
      }
    },
  });
  head.querySelectorAll = () => [];
  vm.runInContext(source, context);
  return {
    header, initialMain, body, head, document, history, location, requests, assigned, mains, pageStyles,
    get position() { return [context.scrollX, context.scrollY]; },
    get mounts() { return mounts; }, get disposals() { return disposals; },
    click(path: string, extra = {}) {
      const link = header.links!.find(link => new URL(link.href).pathname === path) || { href: 'https://elsewhere.test/', hasAttribute: () => false, closest() { return this; } };
      const event: ClickEvent = { target: link, button: 0, detail: 1, preventDefault() { this.defaultPrevented = true; }, ...extra };
      events.click(event); return event;
    },
    fire(type: string, path: string) {
      const link = header.links!.find(link => new URL(link.href).pathname === path);
      events[type]({ target: link });
    },
    respond(path: string, ok = true) { requests.find(r => new URL(r.url).pathname === path)!.resolve({ ok, url: 'https://example.test' + path, headers: { get: () => 'text/html' }, text: async () => path }); },
    async settle() { animations.splice(0).forEach(a => a.finish()); await flush(); },
    async back(path: string, state: object) { location.href = 'https://example.test' + path; browserEvents.popstate({ state }); await flush(); },
    scroll(x: number, y: number) { context.scrollX = x; context.scrollY = y; },
  };
}

test('header and controls remain the same nodes while content, title, and URL change', async () => {
  const a = app(); const links = a.header.links;
  assert.equal(a.click('/writing').defaultPrevented, true);
  a.respond('/writing'); await flush();
  assert.equal(a.body.children[0], a.header);
  assert.equal(a.header.links, links);
  assert.equal(a.document.title, '/writing');
  assert.equal(a.location.pathname, '/writing');
  assert.equal(a.header.links![1].attrs['aria-current'], 'page');
  assert.equal(a.history.state.unrelated, 'preserved');
  assert.equal(a.document.lastEvent, 'xyz:navigated');
  await a.settle();
  assert.equal(a.mains().length, 1);
  assert.equal(a.pageStyles().length, 1);
});

test('a slower earlier response cannot replace the last clicked page', async () => {
  const a = app(); a.click('/writing'); a.click('/contact');
  a.respond('/contact'); await flush(); a.respond('/writing'); await flush();
  assert.equal(a.location.pathname, '/contact');
  assert.equal(a.document.title, '/contact');
  assert.equal(a.history.entries.length, 1);
});

test('failed requests fall back to the original link without losing visible content', async () => {
  const a = app(); a.click('/writing'); a.respond('/writing', false); await flush();
  assert.deepEqual(a.assigned, ['https://example.test/writing']);
  assert.equal(a.mains()[0], a.initialMain);
});

test('modified, prevented, and external clicks retain ordinary browser behavior', () => {
  const a = app();
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) a.click('/projects', extra);
  a.click('/outside');
  assert.equal(a.requests.length, 0);
});

test('Back restores content and scroll without pushing another history entry', async () => {
  const a = app(); const initialState = a.history.state;
  a.scroll(0, 250); a.click('/writing'); a.respond('/writing'); await flush(); await a.settle();
  a.click('/contact'); a.respond('/contact'); await flush(); await a.settle();
  const writingState = a.history.entries[0].state;
  await a.back('/writing', writingState); await a.settle();
  assert.equal(a.document.title, '/writing');
  assert.equal(a.history.entries.length, 2);
  assert.equal(a.document.focused, a.mains()[0]);
  await a.back('/', initialState); a.respond('/'); await flush(); await a.settle();
  assert.equal(a.location.pathname, '/');
  assert.deepEqual(a.position, [0, 250]);
});

test('clicking Projects twice still mounts its renderer, and leaving disposes it once', async () => {
  const a = app(); a.click('/projects'); a.respond('/projects'); await flush();
  a.click('/projects'); await flush();
  assert.equal(a.mounts, 1);
  a.click('/contact'); a.respond('/contact'); await flush(); await a.settle();
  assert.equal(a.disposals, 1);
  assert.equal(a.mains().length, 1);
});

test('reduced motion swaps content immediately without leaving an outgoing page', async () => {
  const a = app(true); a.click('/projects'); a.respond('/projects'); await flush();
  assert.equal(a.mains().length, 1);
  assert.equal(a.pageStyles().length, 1);
  assert.equal(a.mounts, 1);
});

test('pointerdown and focusin prefetch a route once before click', () => {
  const a = app();
  a.fire('pointerdown', '/writing');
  a.fire('focusin', '/writing');
  a.fire('focusin', '/projects');
  assert.deepEqual(a.requests.map(r => new URL(r.url).pathname), ['/writing', '/projects']);
});

test('window.__pageTransitionFinished is set before xyz:navigated fires', async () => {
  const a = app();
  a.click('/projects');
  a.respond('/projects');
  await flush();
  assert.equal(typeof a.document.transitionAtNavigated?.then, 'function');
  let settled = false;
  a.document.transitionAtNavigated!.then(() => { settled = true; });
  await flush();
  assert.equal(settled, false);
  await a.settle();
  assert.equal(settled, true);
});
