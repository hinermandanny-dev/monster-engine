// How many device pixels the canvas covers (platform/surface.js), over a stand-in window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSurfaceSize } from '../src/platform/surface.js';

// ratio: devicePixelRatio. device: whether the observer can be asked for device pixels.
function fakeWindow({ ratio = 2, device = true } = {}) {
  const observers = [];
  class ResizeObserver {
    constructor(tell) { Object.assign(this, { tell, watched: null, options: null, gone: false }); observers.push(this); }
    observe(element, options) {
      if (options && !device) throw new TypeError('unsupported box');
      this.watched = element;
      this.options = options ?? null;
    }
    disconnect() { this.gone = true; }
  }
  return { devicePixelRatio: ratio, ResizeObserver, observers, get observer() { return observers.at(-1); } };
}
const canvas = (width, height) => ({ box: { width, height }, getBoundingClientRect() { return this.box; } });
const entry = (width, height, device) => [{ contentRect: { width, height }, ...(device && { devicePixelContentBoxSize: [{ inlineSize: device[0], blockSize: device[1] }] }) }];
const taken = (size) => { const got = size.take(); return got && [got.width, got.height]; };

test('a canvas has its size at once, and a change is given once', () => {
  const win = fakeWindow(), size = createSurfaceSize({ max: 4096, win });
  size.watch(canvas(300, 200));
  assert.deepEqual(taken(size), [600, 400]);
  assert.equal(size.take(), null);
  win.observer.tell(entry(300, 200, [600, 400]));
  assert.equal(size.take(), null, 'the same size is no change');
  win.observer.tell(entry(300, 200, [601, 401]));
  assert.deepEqual(taken(size), [601, 401]);
  assert.equal(size.take(), null);
});

test('device pixels are taken where the browser says them, else css pixels times the ratio', () => {
  const win = fakeWindow({ ratio: 1.5 }), size = createSurfaceSize({ max: 4096, win });
  size.watch(canvas(10, 10));
  assert.deepEqual(win.observer.options, { box: 'device-pixel-content-box' });
  // Device pixels need not be the css size times the ratio to the pixel.
  win.observer.tell(entry(101, 51, [150, 75]));
  assert.deepEqual(taken(size), [150, 75]);
  win.observer.tell(entry(103, 53));
  assert.deepEqual(taken(size), [155, 80]);   // 154.5 and 79.5, rounded
  win.observer.tell(entry(200, 100));
  assert.deepEqual(taken(size), [300, 150]);

  const old = fakeWindow({ device: false }), plain = createSurfaceSize({ max: 4096, win: old });
  plain.watch(canvas(10, 10));
  assert.equal(old.observer.options, null);
  assert.ok(old.observer.watched);
});

test('a canvas without pixels is hidden, and one beyond the largest picture keeps its shape', () => {
  const win = fakeWindow({ ratio: 1 }), size = createSurfaceSize({ max: 4096, win });
  size.watch(canvas(0, 0));
  assert.equal(size.hidden, true);
  assert.equal(size.take(), null);
  win.observer.tell(entry(0, 0, [8192, 2048]));
  assert.equal(size.hidden, false);
  assert.deepEqual(taken(size), [4096, 1024]);
  win.observer.tell(entry(0, 0, [8192, 0]));
  assert.equal(size.hidden, true);
  assert.equal(size.take(), null);
});

test('another canvas is watched in its place and given the size, the same one is not watched again', () => {
  const win = fakeWindow({ ratio: 1 }), size = createSurfaceSize({ max: 4096, win });
  const first = canvas(64, 32);
  size.watch(first);
  size.watch(first);
  assert.equal(win.observers.length, 1);
  assert.deepEqual(taken(size), [64, 32]);
  const second = canvas(64, 32);
  size.watch(second);
  assert.equal(win.observers[0].gone, true);
  assert.equal(win.observer.watched, second);
  assert.deepEqual(taken(size), [64, 32], 'a new canvas has no size of its own yet');
  size.dispose();
  assert.equal(win.observer.gone, true);
});
