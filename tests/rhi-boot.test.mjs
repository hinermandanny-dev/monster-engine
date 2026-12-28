// Which backend the game takes, and the self-check behind the choice (rhi/boot.js, rhi/probe.js), over the fakes. They draw
// no pixels, so here the check runs to its reads and refuses what comes back; that it passes on a driver that draws is
// boot.test.mjs's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootRhi } from '../src/rhi/boot.js';
import { ANSWER_MS } from '../src/rhi/deadline.js';
import { fakeGpu } from './fake/gpu.mjs';
import { fakeGl } from './fake/gl.mjs';

// Both fakes behind one set of options, and what was done with the canvas. The canvases that replace a spent one are the
// WebGL2 fake's.
function machine({ webgpu = true, gpu, gl } = {}) {
  const a = fakeGpu(gpu), b = fakeGl(gl);
  const replaced = [], written = [];
  const options = { gpu: webgpu ? a.gpu : undefined, canvas: webgpu ? a.canvas : b.canvas,
    replaceCanvas: (old) => { replaced.push(old); return b.canvas; },
    log: { write: (level, system, code, message) => written.push({ level, code, message }) } };
  return { a, b, options, replaced, written };
}
const refused = (promise) => promise.then(() => assert.fail('a backend that draws nothing was taken'), (e) => e);
const STEPS = ['clear', 'textured triangle, uniform at a dynamic offset', 'depth test', 'on the canvas: clear',
  'on the canvas: textured triangle, uniform at a dynamic offset', 'on the canvas: depth test', 'no error from the driver'];

test('the self-check keeps every portable rule on both, reads its pictures, and each step says what it expected and got', async () => {
  const m = machine();
  const error = await refused(bootRhi({ ...m.options, validate: true }));
  assert.equal(error.code, 'no-graphics');
  assert.deepEqual(error.boot.tried.map((t) => [t.backend, t.code]), [['webgpu', 'probe'], ['webgl2', 'probe']]);
  for (const tried of error.boot.tried) {
    assert.deepEqual(tried.steps.map((s) => s.name), STEPS, `${tried.backend}: ${tried.error}`);
    assert.deepEqual(tried.steps.at(-1), { name: 'no error from the driver', expected: [0], got: [0], ok: true }, `${tried.backend}: ${JSON.stringify(tried.log)}`);
    assert.match(tried.error, /failed at "clear": expected 0,0,255,255, got /);
  }
  assert.match(error.message, /^WebGPU: .*self-check.*; WebGL2: .*self-check/);
});

test('a backend that is given up leaves the canvas, and the next one gets a fresh one', async () => {
  const m = machine();
  await refused(bootRhi(m.options));
  assert.equal(m.replaced.length, 1);
  assert.equal(m.replaced[0], m.a.canvas);
  assert.equal(m.a.live(), 0, 'the WebGPU that was given up holds something');
  assert.equal(m.b.live(), 0, 'the WebGL2 that was given up holds something');
});

test('a backend asked for by name is the only one tried, and an unknown name is refused', async () => {
  const m = machine({ webgpu: false });
  const error = await refused(bootRhi({ ...m.options, backend: 'webgl2' }));
  assert.deepEqual(error.boot.tried.map((t) => t.backend), ['webgl2']);
  assert.equal(error.boot.asked, 'webgl2');
  assert.equal(m.replaced.length, 0);
  await assert.rejects(bootRhi({ ...m.options, backend: 'metal' }), { code: 'backend' });
});

test('a browser without WebGPU is noted quietly, a backend that fails its check is warned of', async () => {
  const m = machine({ webgpu: false });
  const error = await refused(bootRhi(m.options));
  assert.equal(error.boot.tried[0].code, 'no-webgpu');
  assert.deepEqual(m.written.filter((w) => w.code === 'backend-refused').map((w) => [w.level, w.message.split(':')[0]]), [['info', 'webgpu'], ['warn', 'webgl2']]);
});

test('an error the driver raises fails its step, also when nothing else asks for it', async () => {
  const m = machine({ webgpu: false });
  m.b.fail('drawElementsInstanced', m.b.gl.INVALID_ENUM);
  m.b.fail('drawElements', m.b.gl.INVALID_ENUM);
  const error = await refused(bootRhi(m.options));
  const tried = error.boot.tried[1], step = tried.steps.at(-1);
  assert.equal(step.name, 'no error from the driver');
  assert.ok(step.got[0] > 0 && !step.ok, JSON.stringify(step));
  assert.ok(tried.log.some((e) => e.code === 'driver' && /0x500/.test(e.message)), JSON.stringify(tried.log));
});

test('a driver that never answers is given up', async () => {
  const m = machine({ webgpu: false });
  // The rhi's own timers run; only the check's long one comes at once.
  const timers = { setTimeout: (fn, ms) => setTimeout(fn, ms === 12_345 ? 0 : ms), clearTimeout };
  const error = await refused(bootRhi({ ...m.options, backend: 'webgl2', timers, probeTimeout: 12_345 }));
  assert.match(error.message, /no answer in 12.345 s/);
});

// A browser that never answers one of its calls: the deadline is brought forward, everything else runs as it does.
const never = () => new Promise(() => {});
const soon = { setTimeout: (fn, ms) => setTimeout(fn, ms === ANSWER_MS ? 5 : ms), clearTimeout };
const hang = (gpu, call) => {
  if (call === 'requestAdapter') return { ...gpu, requestAdapter: never };
  return { ...gpu, requestAdapter: async () => Object.assign(await gpu.requestAdapter(), { requestDevice: never }) };
};

for (const call of ['requestAdapter', 'requestDevice']) {
  test(`a ${call} that never answers is given up at boot for WebGL2, and the call is named`, async () => {
    const m = machine(), progress = {}, seen = [];
    const timers = { ...soon, setTimeout: (fn, ms) => soon.setTimeout(() => { if (ms === ANSWER_MS) seen.push(progress.doing); fn(); }, ms) };
    const error = await refused(bootRhi({ ...m.options, gpu: hang(m.a.gpu, call), timers, progress }));
    // While it waited, a report would have said for what.
    assert.deepEqual(seen, [`webgpu: ${call}`]);
    assert.deepEqual(error.boot.tried.map((t) => [t.backend, t.code]), [['webgpu', 'no-answer'], ['webgl2', 'probe']]);
    assert.equal(error.boot.tried[0].error, `${call} gave no answer in 10 s`);
    assert.equal(error.boot.doing, null);
    assert.ok(m.written.some((w) => w.level === 'warn' && w.message.includes(call)), JSON.stringify(m.written));
  });
}

test('a device that arrives after its deadline is destroyed', async () => {
  const m = machine();
  let arrive;
  const gpu = { ...m.a.gpu, requestAdapter: async () => {
    const adapter = await m.a.gpu.requestAdapter();
    return { ...adapter, requestDevice: (desc) => new Promise((done) => { arrive = () => done(adapter.requestDevice(desc)); }) };
  } };
  await refused(bootRhi({ ...m.options, gpu, backend: 'webgpu', timers: soon }));
  assert.equal(m.a.named('destroyDevice').length, 0);
  arrive();
  await new Promise((done) => setTimeout(done, 5));
  assert.equal(m.a.named('destroyDevice').length, 1);
});

// What a saved report has to say of the hardware (plan.md section 10), for every backend that was tried.
const named = (tried) => {
  if (tried.backend === 'webgpu') assert.equal(tried.info.vendor, 'fake');
  else assert.equal(tried.info.renderer, 'fake renderer');
  assert.ok(tried.supported.features.length > 0 && Object.keys(tried.supported.limits).length > 0, JSON.stringify(tried));
  assert.ok(tried.format, JSON.stringify(tried));
};
const opened = (tried) => {
  named(tried);
  assert.ok(tried.features.length > 0 && tried.limits.textureSize2d > 0 && typeof tried.caps.compute === 'boolean', JSON.stringify(tried));
};

test('each backend given up keeps what it said of the hardware', async () => {
  const m = machine();
  const error = await refused(bootRhi(m.options));
  assert.deepEqual(error.boot.tried.map((t) => t.backend), ['webgpu', 'webgl2']);
  error.boot.tried.forEach(opened);
  assert.equal(error.boot.trying, undefined);
});

test('a backend that fails while it is opened has said what it could by then', async () => {
  // requestDevice never answers: the adapter has already spoken, also to a report made while the device is awaited.
  const m = machine(), progress = {}, seen = [];
  const timers = { ...soon, setTimeout: (fn, ms) => soon.setTimeout(() => { if (ms === ANSWER_MS) seen.push(structuredClone(progress.trying)); fn(); }, ms) };
  const error = await refused(bootRhi({ ...m.options, gpu: hang(m.a.gpu, 'requestDevice'), timers, progress }));
  named(seen[0]);
  named(error.boot.tried[0]);
  // A limit too small on either, and a WebGL2 with too few samples: all of it was known.
  const small = machine({ gpu: { limits: { maxColorAttachments: 1 } }, gl: { parameters: { MAX_DRAW_BUFFERS: 1 } } });
  const both = await refused(bootRhi(small.options));
  assert.deepEqual(both.boot.tried.map((t) => [t.code, t.limits.colorTargets]), [['limit', 1], ['limit', 1]]);
  both.boot.tried.forEach(opened);
  const few = machine({ webgpu: false, gl: { parameters: { MAX_SAMPLES: 1 } } });
  const last = (await refused(bootRhi(few.options))).boot.tried[1];
  assert.equal(last.code, 'limit');
  opened(last);
});
