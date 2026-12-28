// Loss and restore (plan.md section 12) on the fakes: what is gone, what is made again and in which order, what waits and what
// is dropped, and where recovery ends. That real drivers lose and come back is shown by conformance.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createKit, clearPass, floats, quad } from '../src/app/conformance/kit.js';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../src/rhi/types.js';
import { createRhi } from '../src/rhi/rhi.js';
import { fakeRhi, KINDS } from './fake/rhi.mjs';
import { fakeGpu } from './fake/gpu.mjs';
import { ALL_EXTENSIONS } from './fake/gl.mjs';

// Timers in time order, stepped by hand. A lost event of the fakes is delivered by setImmediate, as a task is.
function manualClock() {
  const clock = { now: 0, timers: [], waited: [] };
  clock.setTimeout = (fn, ms = 0) => {
    const timer = { at: clock.now + ms, ms, fn };
    clock.timers.push(timer);
    return timer;
  };
  clock.clearTimeout = (timer) => { clock.timers = clock.timers.filter((t) => t !== timer); };
  const tasks = async () => { for (let i = 0; i < 4; i++) await new Promise((done) => setImmediate(done)); };
  // Runs everything due within `ms` from now.
  clock.run = async (ms = 100) => {
    const end = clock.now + ms;
    for (;;) {
      await tasks();
      clock.timers.sort((a, b) => a.at - b.at);
      if (!clock.timers.length || clock.timers[0].at > end) break;
      const next = clock.timers.shift();
      clock.now = next.at;
      clock.waited.push(next.ms);
      next.fn();
    }
    clock.now = end;
  };
  return clock;
}

async function setup(kind, options = {}) {
  const clock = manualClock();
  const got = await fakeRhi(kind, { timers: clock, now: () => clock.now, ...options });
  const events = [];
  got.rhi.onLost(({ reason }) => events.push(`lost ${reason}`));
  got.rhi.onRestore(() => events.push('restored'));
  got.rhi.onDead((why) => events.push(`dead ${why}`));
  // Loses the device as a driver would and lets the telling arrive, but none of the timers.
  const lose = async (how) => {
    got.rhi.debug.lose(how);
    for (let i = 0; i < 4; i++) await new Promise((done) => setImmediate(done));
  };
  // The pipelines, with the timers that the WebGL2 twin builds them from stepped.
  const ready = async () => {
    const all = got.rhi.pipelinesReady();
    await clock.run();
    return all;
  };
  return { ...got, clock, events, lose, ready, kit: createKit(got.rhi) };
}

const BODY = { wgsl: 'w', vertex: 'void main() {}', fragment: 'void main() {}' };
// A textured, uniformed draw into a target: one of every kind of object.
function scene({ kit }) {
  const layout = kit.layout('material', [{ binding: 0, visibility: S.FRAGMENT, texture: {} },
    { binding: 1, visibility: S.FRAGMENT, sampler: {} }]);
  const image = kit.image('image', 2, 2, new Array(16).fill(7));
  const sampler = kit.keep(kit.rhi.createSampler({ label: 'sampler' }));
  const view = image.createView();
  const group = kit.group('material', layout, [view, sampler]);
  const module = kit.shader('flat', { ...BODY, textures: { s: { texture: [0, 0], sampler: [0, 1] } } });
  const pipeline = kit.pipeline('flat', module, { groups: [layout], buffers: floats(2) });
  const vertices = kit.vertices('quad', quad(-1, -1, 1, 1));
  const out = kit.target('out', 4, 4);
  const render = () => {
    const encoder = kit.rhi.createCommandEncoder('scene');
    const pass = encoder.beginRenderPass(clearPass('draw', out.view));
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.setVertexBuffer(0, vertices);
    pass.draw(6);
    pass.end();
    kit.rhi.queue.submit([encoder.finish()]);
  };
  return { layout, image, sampler, view, group, module, pipeline, vertices, out, render };
}
const drawsOf = (kind, fake) => (kind === 'webgpu' ? fake.named('draw').length : fake.model.draws.length);

for (const kind of KINDS) {
  test(`a lost device is replaced, and everything is made again with the same objects, in ${kind}`, async () => {
    const s = await setup(kind);
    const made = scene(s);
    await s.ready();
    made.render();
    const live = s.fake.live(), before = s.rhi.report(), device = s.fake.device;
    await s.lose();
    assert.equal(s.rhi.state, 'lost');
    assert.deepEqual([made.pipeline.state, s.events.length], ['pending', 1]);
    assert.equal(s.rhi.beginFrame(), false, 'nothing is drawn without a device');
    made.render();
    await s.clock.run();
    assert.equal(s.rhi.state, 'ready');
    assert.deepEqual(s.events, [`lost ${kind === 'webgpu' ? 'destroyed' : 'forced'}`, 'restored']);
    if (kind === 'webgpu') assert.notEqual(s.fake.device, device);
    assert.equal(made.pipeline.state, 'ready');
    const draws = drawsOf(kind, s.fake);
    made.render();
    assert.equal(drawsOf(kind, s.fake), draws + 1);
    assert.deepEqual(s.rhi.report(), before, 'no record more or less');
    assert.equal(s.rhi.diag.errors, 0, 'nothing of the old device was given to the new one');
    assert.equal(s.fake.live(), live, 'as many natives as before');
    assert.equal(s.rhi.describe().losses.length, 1);
    s.kit.destroy();
  });

  test(`records are made again in creation order, pipelines are built, then contents written in the same order, in ${kind}`, async () => {
    const s = await setup(kind);
    const order = [];
    let pipelineAtRestore = null, pipeline = null;
    const buffer = (label) => s.rhi.createBuffer({ label, size: 16, usage: B.VERTEX | B.COPY_DST,
      restore: (self, rhi) => {
        order.push(self.label);
        pipelineAtRestore = pipeline.state;
        rhi.queue.writeBuffer(self, 0, new Float32Array(4).fill(1));
        assert.equal(rhi.state, 'restoring');
      } });
    buffer('first');
    const module = s.kit.shader('flat', BODY);
    pipeline = s.kit.pipeline('flat', module, { buffers: floats(2) });
    buffer('second');
    buffer('third');
    await s.ready();
    await s.lose();
    if (kind === 'webgpu') s.fake.calls.length = 0;
    else s.fake.clear();
    await s.clock.run();
    assert.deepEqual(order, ['first', 'second', 'third']);
    assert.equal(pipelineAtRestore, 'ready');
    const names = s.fake.calls.map((c) => c[0]);
    const writes = kind === 'webgpu' ? 'writeBuffer' : 'bufferSubData';
    const creates = kind === 'webgpu' ? 'createBuffer' : 'bufferData';
    assert.ok(names.lastIndexOf(creates) < names.indexOf(writes) || kind === 'webgl2', 'every buffer is made before any is written');
    assert.equal(names.filter((n) => n === writes).length, 3);
    assert.equal(s.rhi.diag.errors, 0);
    s.rhi.dispose();
  });

  test(`what is created and destroyed while there is no device is right afterwards, in ${kind}`, async () => {
    const s = await setup(kind);
    const made = scene(s);
    await s.ready();
    const live = s.fake.live();
    await s.lose();
    let restored = 0;
    const late = s.rhi.createBuffer({ label: 'late', size: 16, usage: B.COPY_DST | B.VERTEX, restore: () => { restored++; } });
    const texture = s.rhi.createTexture({ label: 'late texture', size: [2, 2], format: 'rgba8unorm', usage: T.TEXTURE_BINDING });
    const view = texture.createView();
    const module = s.kit.shader('late', BODY);
    const pipeline = s.kit.pipeline('late', module, { buffers: floats(2) });
    const gone = s.rhi.createBuffer({ label: 'gone', size: 16, usage: B.COPY_DST, restore: () => { restored += 100; } });
    gone.destroy();
    assert.equal(pipeline.state, 'pending');
    await s.clock.run();
    await s.ready();
    assert.equal(restored, 1);
    assert.equal(pipeline.state, 'ready');
    assert.equal(s.rhi.diag.errors, 0);
    late.destroy();
    texture.destroy();
    assert.ok(view.native !== undefined);
    s.kit.destroy();
    assert.equal(s.rhi.report().count, 0);
    assert.ok(s.fake.live() < live, 'nothing of it stays');
  });

  test(`a command buffer from before a loss is dropped, also with a pass open across it, in ${kind}`, async () => {
    const s = await setup(kind);
    const made = scene(s);
    await s.ready();
    const open = s.rhi.createCommandEncoder('open');
    const pass = open.beginRenderPass(clearPass('draw', made.out.view));
    pass.setPipeline(made.pipeline);
    const finished = s.rhi.createCommandEncoder('finished');
    finished.beginRenderPass(clearPass('clear', made.out.view)).end();
    finished.finish();
    await s.lose();
    // The pass goes on taking calls, which go nowhere.
    pass.setBindGroup(0, made.group);
    pass.setVertexBuffer(0, made.vertices);
    pass.draw(6);
    pass.end();
    const during = s.rhi.createCommandEncoder('during');
    during.beginRenderPass(clearPass('clear', made.out.view)).end();
    during.finish();
    await s.clock.run();
    const draws = drawsOf(kind, s.fake);
    s.rhi.queue.submit([open.finish(), finished, during]);
    assert.equal(s.rhi.stats.droppedSubmits, 3);
    assert.equal(drawsOf(kind, s.fake), draws);
    // What the pool holds now is of the new device.
    made.render();
    made.render();
    assert.equal(drawsOf(kind, s.fake), draws + 2);
    assert.equal(s.rhi.stats.droppedSubmits, 3);
    assert.equal(s.rhi.diag.errors, 0);
  });

  test(`an upload under way starts again from its first slice, in ${kind}`, async () => {
    const s = await setup(kind);
    const writes = () => s.fake.named(kind === 'webgpu' ? 'writeBuffer' : 'bufferSubData').length;
    const buffer = s.rhi.createBuffer({ label: 'big', size: 64, usage: B.COPY_DST | B.VERTEX });
    s.rhi.uploads.budget = 16;
    let done = false;
    s.rhi.uploads.buffer(buffer, 0, new Uint8Array(64)).promise.then(() => { done = true; });
    s.rhi.beginFrame();
    s.rhi.endFrame();
    assert.equal(writes(), 1);
    await s.lose();
    assert.equal(s.rhi.beginFrame(), false);
    assert.equal(writes(), 1, 'nothing is written while lost');
    await s.clock.run();
    for (let i = 0; i < 3; i++) {
      s.rhi.beginFrame();
      s.rhi.endFrame();
    }
    await new Promise(setImmediate);
    assert.equal(done, false, 'the slice written before the loss was lost with the rest');
    s.rhi.beginFrame();
    s.rhi.endFrame();
    await new Promise(setImmediate);
    assert.equal(done, true);
    assert.equal(writes(), 5);
  });

  test(`a restore callback may wait for the upload queue, which frames move meanwhile, in ${kind}`, async () => {
    const s = await setup(kind);
    s.rhi.createBuffer({ label: 'streamed', size: 64, usage: B.COPY_DST | B.VERTEX,
      restore: (self, rhi) => rhi.uploads.buffer(self, 0, new Uint8Array(64)).promise });
    s.rhi.uploads.budget = 32;
    await s.lose();
    await s.clock.run();
    assert.equal(s.rhi.state, 'restoring');
    assert.equal(s.rhi.beginFrame(), false, 'and draws nothing yet');
    assert.equal(s.rhi.uploads.pending, 1);
    assert.equal(s.rhi.beginFrame(), false);
    await s.clock.run();
    assert.equal(s.rhi.state, 'ready');
  });

  test(`a read across a loss, and one made while lost, reject with the code lost, in ${kind}`, async () => {
    const s = await setup(kind);
    const made = scene(s);
    const source = s.rhi.createBuffer({ label: 'source', size: 16, usage: B.COPY_SRC });
    await s.ready();
    // Lost after the read was asked for, and lost just before it was asked for.
    const across = assert.rejects(s.rhi.readTexture(made.out.texture), { code: 'lost' });
    await s.lose();
    await across;
    const during = assert.rejects(s.rhi.readBuffer(source), { code: 'lost' });
    await s.clock.run(2000);
    await during;
    s.rhi.debug.lose();
    const unaware = assert.rejects(s.rhi.readTexture(made.out.texture), { code: 'lost' });
    await s.clock.run(2000);
    await unaware;
    assert.equal(s.rhi.state, 'ready');
    assert.equal(s.rhi.diag.errors, 0, 'a loss is no error of the caller’s');
  });

  test(`a ring and the groups it made work after a loss as they did before, in ${kind}`, async () => {
    const s = await setup(kind);
    const layout = s.kit.layout('object', [{ binding: 0, visibility: S.VERTEX, buffer: { minBindingSize: 16, hasDynamicOffset: true } }]);
    const module = s.kit.shader('object', { ...BODY, blocks: {} });
    const pipeline = s.kit.pipeline('object', module, { groups: [layout] });
    const out = s.kit.target('out', 4, 4);
    await s.ready();
    const offsets = new Uint32Array(1), groups = [];
    const frame = () => {
      assert.equal(s.rhi.beginFrame(), true);
      offsets[0] = s.rhi.uniforms.alloc(16);
      groups.push(s.rhi.uniforms.bindGroup(layout));
      const encoder = s.rhi.createCommandEncoder('frame');
      const pass = encoder.beginRenderPass(clearPass('frame', out.view));
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, groups.at(-1), offsets);
      pass.draw(3);
      pass.end();
      s.rhi.queue.submit([encoder.finish()]);
      s.rhi.endFrame();
    };
    for (let i = 0; i < 3; i++) frame();
    await s.lose();
    await s.clock.run();
    const draws = drawsOf(kind, s.fake);
    for (let i = 0; i < 3; i++) frame();
    assert.equal(drawsOf(kind, s.fake), draws + 3);
    assert.deepEqual(groups.slice(3), groups.slice(0, 3), 'the same groups');
    assert.equal(s.rhi.diag.errors, 0);
  });

  test(`a device lost again while it is being restored is restored again, in ${kind}`, async () => {
    const s = await setup(kind);
    let calls = 0, hold = true, release = null;
    s.rhi.createBuffer({ label: 'slow', size: 16, usage: B.COPY_DST | B.VERTEX,
      restore: () => { calls++; return hold ? new Promise((done) => { release = done; }) : undefined; } });
    await s.lose();
    await s.clock.run();
    assert.equal(s.rhi.state, 'restoring');
    hold = false;
    await s.lose();
    // The first recovery ends late, and must change nothing.
    release();
    await new Promise(setImmediate);
    assert.equal(s.rhi.state, 'lost');
    await s.clock.run();
    assert.equal(s.rhi.state, 'ready');
    assert.equal(calls, 2);
    assert.deepEqual(s.events.map((e) => e.split(' ')[0]), ['lost', 'lost', 'restored']);
  });

  test(`more than three losses in a minute end in dead, spread out they do not, in ${kind}`, async () => {
    const s = await setup(kind);
    for (let i = 0; i < 8; i++) {
      await s.lose();
      await s.clock.run();
      assert.equal(s.rhi.state, 'ready', `loss ${i + 1}`);
      s.clock.now += 20_000;
    }
    s.clock.now += 60_000;
    for (let i = 0; i < 3; i++) {
      await s.lose();
      await s.clock.run();
    }
    assert.equal(s.rhi.state, 'ready');
    await s.lose();
    assert.equal(s.rhi.state, 'dead');
    await assert.rejects(s.rhi.whenReady(), { code: 'dead' });
    assert.match(s.events.at(-1), /^dead lost 4 times in 60 s/);
    assert.equal(s.rhi.beginFrame(), false);
    await assert.rejects(s.rhi.pipelinesReady(), { code: 'dead' });
    assert.equal(s.rhi.describe().state, 'dead');
    assert.equal(s.rhi.diag.errors, 1, 'and it is said in the report');
  });

  test(`a disposed rhi is not restored and nothing of it goes on, in ${kind}`, async () => {
    const s = await setup(kind);
    scene(s);
    await s.ready();
    await s.lose();
    const waiting = assert.rejects(s.rhi.whenReady(), { code: 'disposed' }, 'what waits is let go');
    s.rhi.dispose();
    await waiting;
    await s.clock.run(10_000);
    assert.deepEqual(s.events.length, 1);
    assert.equal(s.fake.live(), 0);
  });

  test(`a listener that throws stops neither the loss nor the restore, and one taken away is not told, in ${kind}`, async () => {
    const s = await setup(kind);
    let told = 0;
    const off = s.rhi.onLost(() => { told++; });
    off();
    s.rhi.onLost(() => { throw new Error('listener'); });
    s.rhi.onRestore(() => { throw new Error('listener'); });
    await s.lose();
    await s.clock.run();
    assert.equal(s.rhi.state, 'ready');
    assert.equal(told, 0);
    assert.equal(s.rhi.diag.errors, 2);
  });
}

test('webgpu asks for an adapter again, waits longer each time, and gives up after the last', async () => {
  const s = await setup('webgpu');
  s.fake.refuse(2);
  await s.lose();
  await s.clock.run(10_000);
  assert.equal(s.rhi.state, 'ready');
  assert.deepEqual(s.clock.waited.filter((ms) => ms !== 50), [0, 250, 1000]);
  s.fake.refuse(99);
  s.clock.waited.length = 0;
  await s.lose();
  const waiting = assert.rejects(s.rhi.whenReady(), { code: 'dead' });
  await s.clock.run(10_000);
  await waiting;
  assert.equal(s.rhi.state, 'dead');
  assert.deepEqual(s.clock.waited, [0, 250, 1000, 4000]);
  assert.match(s.events.at(-1), /no device after 4 tries/);
});

test('a device lost before createRhi has returned is recovered as any other', async () => {
  const fake = fakeGpu(), clock = manualClock(), ask = fake.gpu.requestAdapter;
  let first = true;
  fake.gpu.requestAdapter = async (options) => {
    const adapter = await ask(options), request = adapter.requestDevice;
    adapter.requestDevice = async (desc) => {
      const device = await request(desc);
      if (first) device.destroy();
      first = false;
      return device;
    };
    return adapter;
  };
  const rhi = await createRhi({ backend: 'webgpu', gpu: fake.gpu, canvas: fake.canvas, timers: clock });
  assert.equal(rhi.state, 'lost');
  await clock.run(1000);
  assert.equal(rhi.state, 'ready');
  assert.equal(fake.devices.length, 2);
});

test('a webgl2 context that does not come back gets a new canvas', async () => {
  let made = 0, fake = null;
  const s = await setup('webgl2', { replaceCanvas: () => { made++; return fake.freshCanvas(); }, restoreWait: 3000 });
  fake = s.fake;
  const old = s.rhi.canvas;
  scene(s);
  await s.ready();
  await s.lose({ restore: false });
  await s.clock.run(2999);
  assert.deepEqual([made, s.rhi.state], [0, 'lost']);
  await s.clock.run(100);
  assert.deepEqual([made, s.rhi.state], [1, 'ready']);
  assert.notEqual(s.rhi.canvas, old);
  assert.equal(s.rhi.diag.errors, 0);
});

test('a webgl2 context that does not come back with no canvas to replace ends in dead', async () => {
  const s = await setup('webgl2');
  await s.lose({ restore: false });
  await s.clock.run(10_000);
  assert.equal(s.rhi.state, 'dead');
  assert.match(s.events.at(-1), /cannot be replaced/);
});

test('webgl2 listens to the canvas once however often it is restored, and not at all when disposed', async () => {
  const s = await setup('webgl2');
  assert.equal(s.fake.listeners(), 2);
  for (let i = 0; i < 3; i++) {
    await s.lose();
    await s.clock.run();
  }
  assert.equal(s.fake.listeners(), 2);
  s.rhi.dispose();
  assert.equal(s.fake.listeners(), 0);
});

test('timed passes go on being timed after a loss, with none of the old queries', async () => {
  for (const kind of KINDS) {
    const s = await setup(kind);
    const out = s.kit.target('out', 4, 4);
    const frame = () => {
      const encoder = s.rhi.createCommandEncoder('timed');
      encoder.beginRenderPass({ ...clearPass('timed', out.view), timer: 'clear' }).end();
      return encoder.finish();
    };
    // Eight command buffers that are never submitted hold every batch there is.
    for (let i = 0; i < 9; i++) frame();
    if (kind === 'webgpu') assert.equal(s.rhi.stats.untimedPasses, 1);
    await s.lose();
    await s.clock.run();
    const untimed = s.rhi.stats.untimedPasses;
    for (let i = 0; i < 3; i++) s.rhi.queue.submit([frame()]);
    await s.clock.run();
    assert.equal(s.rhi.stats.untimedPasses, untimed);
    assert.ok(s.rhi.timings.clear > 0, kind);
    assert.equal(s.rhi.diag.errors, 0);
  }
});

// Another adapter after a loss may offer less than what rhi.caps and rhi.formats have told everyone.
const OFFERS = {
  webgpu: () => { const features = ['texture-compression-bc', 'float32-filterable', 'timestamp-query']; return { features, options: { gpu: { features } } }; },
  webgl2: () => {
    const features = ['EXT_color_buffer_float', 'OES_texture_float_linear', 'EXT_disjoint_timer_query_webgl2', 'WEBGL_compressed_texture_s3tc'];
    return { features, options: { gl: { extensions: features } } };
  },
};
for (const kind of KINDS) {
  test(`a new device that offers less than the first is not taken, and the graphics are given up saying why, in ${kind}`, async () => {
    for (const [at, lost] of [[2, /caps\.timestamps/], [kind === 'webgpu' ? 0 : 3, /bc1-rgba-unorm/]]) {
      const { features, options } = OFFERS[kind]();
      // The waits are cut short, but not to nothing: a WebGL2 context takes a moment to come back.
      const { rhi } = await fakeRhi(kind, { ...options, timers: { setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 20)), clearTimeout } });
      const why = new Promise((done) => rhi.onDead(done));
      features.splice(at, 1);
      rhi.debug.lose();
      assert.match(await why, lost);
      assert.match(await why, /the new device lacks/);
      assert.equal(rhi.state, 'dead');
      assert.equal(rhi.describe().losses.length, 1, 'giving a device back counted as a loss');
      rhi.dispose();
    }
  });
}

const never = () => new Promise(() => {});
// The device is lost in play, and from then on the browser leaves one call unanswered.
for (const call of ['requestAdapter', 'requestDevice', 'createRenderPipelineAsync', 'popErrorScope']) {
  test(`a ${call} that never answers in a recovery counts as a failed try, and ends dead`, async () => {
    const s = await setup('webgpu');
    const world = scene(s);
    await s.ready();
    const adapter = s.fake.gpu.requestAdapter;
    const deaf = (device) => {
      if (call === 'createRenderPipelineAsync') device.createRenderPipelineAsync = never;
      if (call === 'popErrorScope') device.popErrorScope = never;
      return device;
    };
    s.fake.gpu.requestAdapter = call === 'requestAdapter' ? never : async () => {
      const got = await adapter(), request = got.requestDevice;
      got.requestDevice = call === 'requestDevice' ? never : async (desc) => deaf(await request(desc));
      return got;
    };
    await s.lose();
    await s.clock.run(1000);
    assert.equal(s.rhi.state, 'restoring');
    const waiting = { requestAdapter: 'webgpu: requestAdapter', requestDevice: 'webgpu: requestDevice',
      createRenderPipelineAsync: 'a pipeline of the new device', popErrorScope: 'the checks of the new device' }[call];
    assert.equal(s.rhi.describe().doing, waiting);
    await s.clock.run(200_000);
    assert.equal(s.rhi.state, 'dead');
    assert.equal(s.events.length, 2, s.events.join('; '));
    assert.match(s.events[1], new RegExp(`^dead no device after 4 tries: .*${call.startsWith('request') ? call : waiting} gave no answer`));
    // Nothing of the devices that were given up is left.
    assert.equal(s.fake.live(), 0);
    assert.ok(world.pipeline);
  });
}

// A WebGL2 that stops saying its programs are linked: what was made on the context for that try is given back.
test('a link that never ends in a recovery is given up too, and leaves nothing on the context, in webgl2', async () => {
  const s = await setup('webgl2', { gl: { extensions: ALL_EXTENSIONS } });
  scene(s);
  await s.ready();
  const real = s.fake.gl.getProgramParameter.bind(s.fake.gl);
  s.fake.gl.getProgramParameter = (program, name) => (name === 0x91b1 ? false : real(program, name));
  await s.lose();
  // The compiler polls at once, for as long as it is deaf: a poll every second is enough here.
  const soon = s.clock.setTimeout;
  s.clock.setTimeout = (fn, ms = 0) => soon(fn, Math.max(ms, 1000));
  for (let i = 0; i < 300 && s.rhi.state !== 'dead'; i++) await s.clock.run(1000);
  assert.equal(s.rhi.state, 'dead');
  assert.match(s.events.at(-1), /a pipeline of the new device gave no answer/);
  assert.equal(s.fake.live(), 0);
});

for (const kind of KINDS) {
  test(`a sampler destroyed under a group lives on in it, and is made again before it, in ${kind}`, async () => {
    const s = await setup(kind);
    const world = scene(s);
    await s.ready();
    world.sampler.destroy();
    assert.equal(s.rhi.report().byKind.sampler.count, 1, 'the group holds it');
    await s.lose();
    await s.clock.run(1000);
    await s.ready();
    const before = drawsOf(kind, s.fake);
    world.render();
    assert.equal(s.rhi.diag.errors, 0, JSON.stringify(s.rhi.diag.entries()));
    assert.equal(drawsOf(kind, s.fake), before + 1);
    // The group goes, and with it what only it held.
    world.group.destroy();
    assert.equal(s.rhi.report().byKind.sampler, undefined);
  });

  // It can never be drawn with again, so nothing is said of it.
  test(`a group whose buffer or texture was destroyed is not made again, and is no error, in ${kind}`, async () => {
    const s = await setup(kind);
    const world = scene(s);
    await s.ready();
    world.image.destroy();
    await s.lose();
    await s.clock.run(1000);
    await s.ready();
    assert.equal(s.rhi.state, 'ready');
    assert.equal(s.rhi.diag.errors, 0, JSON.stringify(s.rhi.diag.entries()));
  });
}

test('the wait for a mipmap pipeline lasts over a loss, and ends when there is nothing to wait for any more', async () => {
  const s = await setup('webgpu');
  const made = () => s.kit.keep(s.rhi.createTexture({ label: 'mips', size: [4, 4], format: 'rgba8unorm', mipLevelCount: 3, mipmaps: true,
    usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT }));
  let ready = false;
  // Built in its own time: the wait ends then.
  await s.rhi.mipmapsReady(s.kit.keep(s.rhi.createTexture({ label: 'first', size: [4, 4], format: 'rgba16float', mipLevelCount: 3, mipmaps: true,
    usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT })));
  const texture = made();
  const waited = s.rhi.mipmapsReady(texture).then(() => { ready = true; });
  // Lost before it was built: it is built again, on the new device.
  await s.lose();
  assert.equal(ready, false);
  await s.clock.run(1000);
  await waited;
  assert.equal(s.rhi.state, 'ready');
  // Never built, and then no rhi, or no graphics.
  for (const [code, end] of [['disposed', ({ rhi }) => rhi.dispose()], ['dead', async ({ lose, clock }) => { await lose(); await clock.run(10_000); }]]) {
    const other = await setup('webgpu');
    other.fake.device.createRenderPipelineAsync = () => new Promise(() => {});
    const refused = assert.rejects(other.rhi.mipmapsReady(other.rhi.createTexture({ label: 'mips', size: [4, 4], format: 'rgba8unorm',
      mipLevelCount: 3, mipmaps: true, usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT })), { code });
    if (code === 'dead') other.fake.gpu.requestAdapter = async () => null;
    await end(other);
    await refused;
  }
});

// A restore is the caller's code and may never settle: the game then stays paused, and one report has to say on what.
for (const kind of KINDS) {
  test(`a restore that does not come back is named in the report, and after a while in the log, in ${kind}`, async () => {
    const s = await setup(kind);
    const releases = new Map();
    const made = ['bones', 'terrain'].map((label) => s.rhi.createBuffer({ label, size: 16, usage: B.COPY_DST | B.VERTEX,
      restore: () => new Promise((done) => releases.set(label, done)) }));
    const warned = () => s.rhi.diag.entries().filter((e) => e.code === 'restore').map((e) => [e.level, e.message]);
    await s.lose();
    await s.clock.run(5000);
    assert.equal(s.rhi.describe().doing, 'the restore of bones, terrain');
    assert.deepEqual(warned(), []);
    await s.clock.run(30_000);
    assert.deepEqual(warned(), [['warn', 'after 30 s still waiting for the restore of bones, terrain']]);
    releases.get('bones')();
    await s.clock.run();
    assert.equal(s.rhi.describe().doing, 'the restore of terrain');
    releases.get('terrain')();
    await s.clock.run();
    assert.deepEqual([s.rhi.state, s.rhi.describe().doing], ['ready', null]);
    // Lost while waiting: the old wait says nothing more.
    await s.lose();
    await s.clock.run(5000);
    await s.lose();
    assert.equal(s.rhi.describe().doing, null);
    assert.equal(made.length, 2);
  });
}
