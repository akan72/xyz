const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../site/scripts/lazy-video.js'), 'utf8');

function makeVideo(poster = '/assets/vesta-board.jpg') {
  const events = [];
  let posterValue = '';
  return {
    dataset: poster ? { poster } : {},
    controls: false,
    events,
    play() {
      events.push('play');
      return Promise.resolve();
    },
    pause() {
      events.push('pause');
    },
    get poster() {
      return posterValue;
    },
    set poster(value) {
      posterValue = value;
      events.push('poster');
    },
  };
}

function load(videos, { hasIntersectionObserver = true, reducedMotion = false } = {}) {
  const listeners = new Map();
  const observers = [];
  class FakeObserver {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.targets = [];
      observers.push(this);
    }
    observe(video) {
      this.targets.push(video);
    }
    unobserve(video) {
      this.targets = this.targets.filter(target => target !== video);
    }
    trigger(video, isIntersecting = true) {
      this.callback([{ target: video, isIntersecting }]);
    }
  }
  const context = vm.createContext({
    document: {
      querySelectorAll: () => videos.filter(video => !video.dataset.videoObserved),
      addEventListener: (type, callback) => listeners.set(type, callback),
    },
    matchMedia: () => ({ matches: reducedMotion }),
    window: hasIntersectionObserver ? { IntersectionObserver: FakeObserver } : {},
    IntersectionObserver: FakeObserver,
  });
  vm.runInContext(source, context);
  return {
    listeners,
    observers,
    navigate(video) {
      videos.push(video);
      listeners.get('xyz:navigated')();
    },
  };
}

test('defers the same poster until near the viewport, ahead of playback', () => {
  const video = makeVideo();
  const state = load([video]);
  const [posterObserver, playObserver] = state.observers;

  assert.equal(posterObserver.options.rootMargin, '800px 0px');
  assert.equal(playObserver.options.rootMargin, '200px 0px');
  assert.deepEqual(posterObserver.targets, [video]);
  assert.deepEqual(playObserver.targets, [video]);
  assert.equal(video.poster, '');
  assert.deepEqual(video.events, []);

  posterObserver.trigger(video, false);
  assert.equal(video.poster, '');
  posterObserver.trigger(video);
  assert.equal(video.poster, '/assets/vesta-board.jpg');
  assert.equal(video.dataset.poster, undefined);
  assert.deepEqual(video.events, ['poster']);

  playObserver.trigger(video);
  assert.deepEqual(video.events, ['poster', 'play']);
});

test('observes videos added by in-site navigation', () => {
  const initial = makeVideo();
  const later = makeVideo();
  const state = load([initial]);
  state.navigate(later);

  assert.equal(state.observers[0].targets.includes(later), true);
  assert.equal(state.observers[1].targets.includes(later), true);
  state.observers[0].trigger(later);
  assert.equal(later.poster, '/assets/vesta-board.jpg');
});

test('loads the poster for reduced-motion users without autoplay', () => {
  const video = makeVideo();
  const state = load([video], { reducedMotion: true });

  assert.equal(video.controls, true);
  assert.deepEqual(state.observers[0].targets, [video]);
  assert.deepEqual(state.observers[1].targets, []);
  state.observers[0].trigger(video);

  assert.equal(video.poster, '/assets/vesta-board.jpg');
  assert.deepEqual(video.events, ['poster']);
});

test('sets the poster before the existing autoplay fallback without IntersectionObserver', () => {
  const video = makeVideo();
  load([video], { hasIntersectionObserver: false });

  assert.equal(video.poster, '/assets/vesta-board.jpg');
  assert.equal(video.dataset.poster, undefined);
  assert.deepEqual(video.events, ['poster', 'play']);
});

test('keeps the poster and controls available for reduced motion without IntersectionObserver', () => {
  const video = makeVideo();
  load([video], { hasIntersectionObserver: false, reducedMotion: true });

  assert.equal(video.poster, '/assets/vesta-board.jpg');
  assert.equal(video.controls, true);
  assert.deepEqual(video.events, ['poster']);
});
