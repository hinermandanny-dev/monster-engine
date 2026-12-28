// Compute, storage, indirect draws and pass times (plan.md section 9): what WebGL2 refuses by name, what is refused on
// WebGPU, what reaches the driver, and when a time is believed. What the drivers compute is in the conformance suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../src/rhi/types.js';
import { createTimings, TIMED_BATCHES, TIMED_PASSES } from '../src/rhi/timing.js';
import { fakeRhi, shader } from './fake/rhi.mjs';

const tick = () => new Promise((done) => setImmediate(done));

function refused(rhi, code, what, message = /./) {
  const before = rhi.diag.errors;
  assert.throws(what, (e) => e.name === 'RhiError' && e.code === code && message.test(e.message), `${code}: ${what}`);
  assert.equal(rhi.diag.errors, before + 1, `${code} was not kept`);
}

const storage = (binding, more = {}) => ({ binding, visibility: S.COMPUTE, buffer: { type: 'storage', ...more } });

// A compute pipeline over one storage buffer at a dynamic offset, and a render pipeline that takes no bindings.
async function scene(options) {
  const { rhi, fake } = await fakeRhi('webgpu', options);
  const data = rhi.createBuffer({ label: 'data', size: 1024, usage: B.STORAGE | B.VERTEX });
  const args = rhi.createBuffer({ label: 'args', size: 64, usage: B.INDIRECT | B.STORAGE });
  const indices = rhi.createBuffer({ label: 'indices', size: 24, usage: B.INDEX, indexFormat: 'uint16' });
  const layout = rhi.createBindGroupLayout({ label: 'work', entries: [storage(0, { hasDynamicOffset: true })] });
  const group = rhi.createBindGroup({ label: 'work group', layout, entries: [{ binding: 0, resource: { buffer: data, size: 256 } }] });
  const module = rhi.createShaderModule(shader({ glsl: null }));
  const compute = rhi.createComputePipeline({ label: 'fill', layout: rhi.createPipelineLayout({ label: 'fill layout', bindGroupLayouts: [layout] }), compute: { module } });
  const render = rhi.createRenderPipeline({ label: 'draw', layout: rhi.createPipelineLayout({ label: 'empty', bindGroupLayouts: [] }),
    vertex: { module, buffers: [{ arrayStride: 16, attributes: [{ format: 'float32x4', offset: 0, shaderLocation: 0 }] }] },
    fragment: { module, targets: [{ format: 'rgba8unorm' }] } });
  await rhi.pipelinesReady();
  const view = rhi.createTexture({ label: 'out', size: [4, 4], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT }).createView();
  const pass = (more = {}) => ({ label: 'main', colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }], ...more });
  const offsets = new Uint32Array([0, 256]);
  const submit = (encoder) => rhi.queue.submit([encoder.finish()]);
  return { rhi, fake, data, args, indices, layout, group, module, compute, render, view, pass, offsets, submit };
}

test('webgl2 refuses compute, storage and indirect draws by the name of the flag', async () => {
  const { rhi } = await fakeRhi('webgl2');
  for (const flag of ['compute', 'storageBuffers', 'storageTextures', 'indirect', 'indirectFirstInstance']) assert.equal(rhi.caps[flag], false, flag);
  refused(rhi, 'unsupported', () => rhi.createBuffer({ label: 's', size: 16, usage: B.STORAGE }), /caps\.storageBuffers/);
  refused(rhi, 'unsupported', () => rhi.createBuffer({ label: 'i', size: 16, usage: B.INDIRECT }), /caps\.indirect/);
  refused(rhi, 'unsupported', () => rhi.createTexture({ label: 't', size: [4, 4], format: 'rgba8unorm', usage: T.STORAGE_BINDING }), /caps\.storageTextures/);
  refused(rhi, 'unsupported', () => rhi.createBindGroupLayout({ label: 'l', entries: [{ binding: 0, visibility: S.COMPUTE, buffer: {} }] }), /caps\.compute/);
  refused(rhi, 'unsupported', () => rhi.createComputePipeline({ label: 'c' }), /caps\.compute/);
  const encoder = rhi.createCommandEncoder('frame');
  refused(rhi, 'unsupported', () => encoder.beginComputePass({ label: 'work' }), /work: beginComputePass needs caps\.compute, which webgl2/);
  const view = rhi.createTexture({ label: 'out', size: [4, 4], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT }).createView();
  const pass = encoder.beginRenderPass({ label: 'main', colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
  refused(rhi, 'unsupported', () => pass.drawIndirect(null, 0), /drawIndirect needs caps\.indirect/);
  refused(rhi, 'unsupported', () => pass.drawIndexedIndirect(null, 0), /drawIndexedIndirect needs caps\.indirect/);
});

test('compute and indirect draws reach WebGPU with their arguments', async () => {
  const s = await scene();
  const { rhi, fake } = s;
  const encoder = rhi.createCommandEncoder('frame');
  const work = encoder.beginComputePass({ label: 'work' });
  work.setPipeline(s.compute);
  work.setBindGroup(0, s.group, s.offsets, 1, 1);
  work.dispatchWorkgroups(3);
  work.dispatchWorkgroups(4, 5, 6);
  work.dispatchWorkgroupsIndirect(s.args, 8);
  work.end();
  const pass = encoder.beginRenderPass(s.pass());
  pass.setPipeline(s.render);
  pass.setVertexBuffer(0, s.data);
  pass.setIndexBuffer(s.indices, 'uint16');
  pass.drawIndirect(s.args, 16);
  pass.drawIndexedIndirect(s.args, 32);
  pass.end();
  s.submit(encoder);
  assert.deepEqual(fake.named('beginComputePass').map((c) => c[1]), [{ label: 'work', timestampWrites: undefined }]);
  assert.deepEqual(fake.named('setBindGroup')[0].slice(3), [s.offsets, 1, 1]);
  assert.deepEqual(fake.named('dispatchWorkgroups').map((c) => c.slice(1)), [[3, 1, 1], [4, 5, 6]]);
  const args = s.args.record.native;
  assert.deepEqual(fake.named('dispatchWorkgroupsIndirect')[0].slice(1), [args, 8]);
  assert.deepEqual(fake.named('drawIndirect')[0].slice(1), [args, 16]);
  assert.deepEqual(fake.named('drawIndexedIndirect')[0].slice(1), [args, 32]);
  assert.equal(rhi.diag.errors, 0);
});

test('a compute pass with a mistake in it is refused by name', async () => {
  const s = await scene();
  const { rhi } = s;
  const encoder = rhi.createCommandEncoder('frame');
  refused(rhi, 'label', () => encoder.beginComputePass({}));
  refused(rhi, 'unknown-field', () => encoder.beginComputePass({ label: 'w', timestamps: 1 }));
  refused(rhi, 'timer', () => encoder.beginComputePass({ label: 'w', timer: '' }));
  refused(rhi, 'timer', () => encoder.beginRenderPass(s.pass({ timer: 3 })));
  const work = encoder.beginComputePass({ label: 'work' });
  refused(rhi, 'encoder-state', () => encoder.beginComputePass({ label: 'second' }));
  refused(rhi, 'no-pipeline', () => work.dispatchWorkgroups(1));
  refused(rhi, 'destroyed', () => work.setPipeline(s.render));
  work.setPipeline(s.compute);
  refused(rhi, 'no-bind-group', () => work.dispatchWorkgroups(1));
  work.setBindGroup(0, s.group, s.offsets, 0, 1);
  refused(rhi, 'dispatch', () => work.dispatchWorkgroups(65536));
  refused(rhi, 'dispatch', () => work.dispatchWorkgroups(1, -1));
  refused(rhi, 'dispatch', () => work.dispatchWorkgroups(1, 1, 0.5));
  refused(rhi, 'usage', () => work.dispatchWorkgroupsIndirect(s.data, 0));
  refused(rhi, 'range', () => work.dispatchWorkgroupsIndirect(s.args, 56));
  refused(rhi, 'range', () => work.dispatchWorkgroupsIndirect(s.args, 2));
  const other = rhi.createBindGroupLayout({ label: 'other', entries: [storage(0)] });
  work.setBindGroup(0, rhi.createBindGroup({ label: 'wrong', layout: other, entries: [{ binding: 0, resource: { buffer: s.data, size: 256 } }] }));
  refused(rhi, 'layout-mismatch', () => work.dispatchWorkgroups(1));
  work.end();
  refused(rhi, 'pass-ended', () => work.dispatchWorkgroups(1));
  // A compute pass that has ended is not the render pass that is now open.
  const pass = encoder.beginRenderPass(s.pass());
  refused(rhi, 'pass-ended', () => work.dispatchWorkgroups(1));
  pass.end();
});

test('an indirect draw with something missing or wrong is refused by name', async () => {
  const s = await scene();
  const { rhi } = s;
  const pass = rhi.createCommandEncoder('frame').beginRenderPass(s.pass());
  refused(rhi, 'no-pipeline', () => pass.drawIndirect(s.args, 0));
  pass.setPipeline(s.render);
  refused(rhi, 'no-vertex-buffer', () => pass.drawIndirect(s.args, 0));
  pass.setVertexBuffer(0, s.data);
  refused(rhi, 'no-index-buffer', () => pass.drawIndexedIndirect(s.args, 0));
  pass.setIndexBuffer(s.indices, 'uint16');
  refused(rhi, 'usage', () => pass.drawIndirect(s.data, 0));
  // Four words for a draw, five for an indexed one.
  pass.drawIndirect(s.args, 48);
  pass.drawIndexedIndirect(s.args, 44);
  refused(rhi, 'range', () => pass.drawIndirect(s.args, 52));
  refused(rhi, 'range', () => pass.drawIndexedIndirect(s.args, 48));
  s.args.destroy();
  refused(rhi, 'destroyed', () => pass.drawIndirect(s.args, 0));
});

test('what a command buffer dispatches and reads from may not be destroyed before it is submitted', async () => {
  for (const destroy of ['args', 'compute']) {
    const s = await scene(), { rhi } = s;
    const encoder = rhi.createCommandEncoder('frame');
    const work = encoder.beginComputePass({ label: 'work' });
    work.setPipeline(s.compute);
    work.setBindGroup(0, s.group, s.offsets, 0, 1);
    work.dispatchWorkgroupsIndirect(s.args, 0);
    work.end();
    encoder.finish();
    s[destroy].destroy();
    refused(rhi, 'destroyed', () => rhi.queue.submit([encoder]));
  }
});

test('a storage binding is what a shader of its stage may have', async () => {
  const { rhi } = await fakeRhi('webgpu');
  const make = (entries) => () => rhi.createBindGroupLayout({ label: 'l', entries });
  refused(rhi, 'storage-in-vertex', make([{ binding: 0, visibility: S.VERTEX, buffer: { type: 'storage' } }]));
  refused(rhi, 'storage-in-vertex', make([{ binding: 0, visibility: S.VERTEX, storageTexture: { format: 'rgba8unorm' } }]));
  refused(rhi, 'storage-size', make([storage(0, { minBindingSize: 6 })]));
  rhi.createBindGroupLayout({ label: 'read', entries: [{ binding: 0, visibility: S.VERTEX, buffer: { type: 'read-only-storage' } }] });
  const big = rhi.createBindGroupLayout({ label: 'nine', entries: Array.from({ length: 9 }, (_, i) => storage(i)) });
  refused(rhi, 'storage-buffers', () => rhi.createPipelineLayout({ label: 'p', bindGroupLayouts: [big] }));
  const textures = rhi.createBindGroupLayout({ label: 'five', entries: Array.from({ length: 5 }, (_, i) => ({ binding: i, visibility: S.COMPUTE, storageTexture: { format: 'r32float' } })) });
  refused(rhi, 'storage-textures', () => rhi.createPipelineLayout({ label: 'p', bindGroupLayouts: [textures] }));
  const layout = rhi.createBindGroupLayout({ label: 'one', entries: [storage(0)] });
  const buffer = rhi.createBuffer({ label: 'b', size: 512, usage: B.STORAGE });
  refused(rhi, 'storage-size', () => rhi.createBindGroup({ label: 'g', layout, entries: [{ binding: 0, resource: { buffer, size: 6 } }] }));
});

test('a dispatch with a pipeline that is not ready is skipped and counted', async () => {
  const s = await scene();
  const { rhi, fake } = s;
  const pipeline = rhi.createComputePipeline({ label: 'late', layout: s.compute.record.desc.layout, compute: { module: rhi.createShaderModule(shader({ label: 'other', wgsl: 'x', glsl: null })) } });
  const encoder = rhi.createCommandEncoder('frame');
  const work = encoder.beginComputePass({ label: 'work' });
  work.setPipeline(pipeline);
  work.setBindGroup(0, s.group, s.offsets, 0, 1);
  work.dispatchWorkgroups(1);
  work.dispatchWorkgroupsIndirect(s.args);
  work.end();
  s.submit(encoder);
  assert.equal(rhi.stats.skippedDispatches, 2);
  assert.equal(fake.named('setPipeline').length + fake.named('dispatchWorkgroups').length + fake.named('dispatchWorkgroupsIndirect').length, 0);
  await rhi.pipelinesReady();
});

test('a dispatch that lacks something, or uses what was destroyed, is dropped, counted and said once', async () => {
  const cases = [
    ['no pipeline is set', (s, work) => work.dispatchWorkgroups(1), 'work'],
    ['bind group 0 is not set', (s, work) => { work.setPipeline(s.compute); work.dispatchWorkgroups(1); }],
    ['bind group 0 (work group) holds data, which was destroyed', (s, work) => { s.data.destroy(); work.setPipeline(s.compute); work.setBindGroup(0, s.group, s.offsets, 0, 1); work.dispatchWorkgroups(1); }],
    ['the indirect buffer (args) was destroyed', (s, work) => { s.args.destroy(); work.setPipeline(s.compute); work.setBindGroup(0, s.group, s.offsets, 0, 1); work.dispatchWorkgroupsIndirect(s.args); }],
    ['the pipeline was destroyed', (s, work) => { s.compute.destroy(); work.setPipeline(s.compute); work.dispatchWorkgroups(1); }],
  ];
  for (const [what, run, label = 'fill'] of cases) {
    const s = await scene({ validate: false });
    const encoder = s.rhi.createCommandEncoder('frame');
    const work = encoder.beginComputePass({ label: 'work' });
    run(s, work);
    work.end();
    s.submit(encoder);
    assert.deepEqual([s.rhi.stats.droppedDispatches, s.fake.named('dispatchWorkgroups').length + s.fake.named('dispatchWorkgroupsIndirect').length], [1, 0], what);
    assert.deepEqual(s.rhi.diag.entries().map((e) => [e.label, e.message]), [[label, `dispatch dropped: ${what}`]]);
  }
});

// Encodes one command buffer of timed passes by name: 'c:' for a compute pass, any other for a render pass.
function timed(s, ...names) {
  const encoder = s.rhi.createCommandEncoder('frame');
  for (const name of names) {
    const compute = name?.startsWith('c:');
    const pass = compute ? encoder.beginComputePass({ label: 'work', timer: name }) : encoder.beginRenderPass(s.pass(name ? { timer: name } : {}));
    pass.end();
  }
  return encoder;
}

test('on webgpu a timed pass gives its milliseconds frames later, and passes of one name their sum', async () => {
  const s = await scene();
  const { rhi, fake } = s;
  s.submit(timed(s, 'shadow', 'c:cull', null, 'shadow'));
  // Never read in the frame it was drawn in.
  assert.deepEqual(rhi.timings, {});
  await tick();
  assert.deepEqual(rhi.timings, { shadow: 4, 'c:cull': 2 });
  assert.equal(fake.named('beginRenderPass')[1][1].timestampWrites, undefined, 'a pass without a timer is not timed');
  assert.deepEqual(fake.named('resolveQuerySet')[0].slice(2, 4), [0, 6]);
  assert.deepEqual(rhi.describe().timings, rhi.timings);
  // The latest, not a total over frames. The times are beyond 32 bits, and one pair straddles a carry.
  fake.clock.now = 3 * 2 ** 32 - 1000;
  fake.clock.passTime = 3_000_000;
  s.submit(timed(s, 'shadow'));
  await tick();
  assert.deepEqual(rhi.timings, { shadow: 3, 'c:cull': 2 });
  // A counter that went backwards is no time: what was there stays.
  fake.clock.passTime = -1_000_000;
  s.submit(timed(s, 'shadow'));
  await tick();
  assert.equal(rhi.timings.shadow, 3);
});

test('queries are reused and bounded: what does not fit is counted, not timed', async () => {
  const s = await scene();
  const { rhi, fake } = s;
  for (let i = 0; i < 20; i++) {
    s.submit(timed(s, 'a'));
    await tick();
  }
  assert.equal(fake.named('createQuerySet').length, 1);
  // More passes than a batch holds, and more command buffers in flight than there are batches.
  s.submit(timed(s, ...Array.from({ length: TIMED_PASSES + 3 }, (_, i) => `p${i}`)));
  assert.equal(rhi.stats.untimedPasses, 3);
  await tick();
  assert.equal(Object.keys(rhi.timings).length, 1 + TIMED_PASSES);
  for (let i = 0; i < TIMED_BATCHES + 2; i++) s.submit(timed(s, 'b'));
  assert.equal(rhi.stats.untimedPasses, 5);
  await tick();
  assert.equal(fake.named('createQuerySet').length, TIMED_BATCHES);
  // A command buffer finished and never submitted is not handed out again, and its batch stays with it: the rest still time.
  timed(s, 'c').finish();
  s.submit(timed(s, 'd'));
  await tick();
  assert.equal(rhi.timings.d, 2);
});

test('an adapter without timestamps gives no times, never zero', async () => {
  const s = await scene({ gpu: { features: [] } });
  assert.equal(s.rhi.caps.timestamps, false);
  s.submit(timed(s, 'shadow'));
  await tick();
  assert.deepEqual(s.rhi.timings, {});
  assert.equal(s.fake.named('createQuerySet').length + s.fake.named('resolveQuerySet').length, 0);
});

async function gl(options) {
  const waiting = [];
  const { rhi, fake } = await fakeRhi('webgl2', { timers: { setTimeout: (fn) => waiting.push(fn) }, ...options });
  const view = rhi.createTexture({ label: 'out', size: [4, 4], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT }).createView();
  const s = { rhi, fake, pass: (more) => ({ label: 'main', colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }], ...more }) };
  s.submit = (encoder) => rhi.queue.submit([encoder.finish()]);
  // Runs the timers that are waiting, as the next task would.
  s.later = () => { for (const fn of waiting.splice(0)) fn(); };
  s.waiting = waiting;
  return s;
}

test('on webgl2 a timed pass is one query around it, asked after until the driver answers', async () => {
  const s = await gl();
  const { rhi, fake } = s;
  assert.equal(rhi.caps.timestamps, true);
  fake.timing.answered = false;
  fake.clear();
  s.submit(timed(s, 'shadow', null, 'shadow', 'sky'));
  const order = fake.calls.map((c) => c[0]).filter((n) => /Query|clearBuffer/.test(n));
  assert.deepEqual(order, ['createQuery', 'beginQuery', 'clearBufferfv', 'endQuery', 'clearBufferfv',
    'createQuery', 'beginQuery', 'clearBufferfv', 'endQuery', 'createQuery', 'beginQuery', 'clearBufferfv', 'endQuery']);
  s.later();
  s.later();
  assert.deepEqual(rhi.timings, {});
  assert.equal(s.waiting.length, 1, 'it asks again');
  fake.timing.answered = true;
  s.later();
  assert.deepEqual(rhi.timings, { shadow: 4, sky: 2 });
  assert.equal(s.waiting.length, 0, 'nothing is left to ask after');
  s.submit(timed(s, 'sky'));
  s.later();
  assert.equal(fake.named('createQuery').length, 3, 'queries are kept');
  assert.equal(rhi.diag.errors, 0);
  rhi.dispose();
  assert.equal(fake.named('deleteQuery').length, 3);
});

test('on webgl2 what a disjoint GPU spoiled is thrown away', async () => {
  const s = await gl();
  s.submit(timed(s, 'shadow'));
  s.later();
  s.fake.timing.passTime = 9_000_000;
  s.fake.timing.disjoint = true;
  s.submit(timed(s, 'shadow'));
  s.later();
  assert.equal(s.rhi.timings.shadow, 2);
  assert.equal(s.waiting.length, 0);
  // The batch came back: the next is timed.
  for (let i = 0; i < TIMED_BATCHES; i++) s.submit(timed(s, 'shadow'));
  assert.equal(s.rhi.stats.untimedPasses, 0);
  s.later();
  assert.equal(s.rhi.timings.shadow, 9);
});

test('on webgl2 a lost context ends the asking', async () => {
  const s = await gl();
  s.submit(timed(s, 'shadow'));
  s.fake.timing.answered = false;
  s.fake.lose();
  s.later();
  assert.equal(s.waiting.length, 0);
  assert.deepEqual(s.rhi.timings, {});
});

test('webgl2 without the timer extension gives no times and makes no query', async () => {
  const { ALL_EXTENSIONS } = await import('./fake/gl.mjs');
  const s = await gl({ gl: { extensions: ALL_EXTENSIONS.filter((e) => e !== 'EXT_disjoint_timer_query_webgl2') } });
  assert.equal(s.rhi.caps.timestamps, false);
  s.submit(timed(s, 'shadow'));
  s.later();
  assert.deepEqual(s.rhi.timings, {});
  assert.equal(s.fake.named('createQuery').length + s.fake.named('beginQuery').length, 0);
});

test('a storage view of another level is no second level range: the rule is for what WebGL2 can bind', async () => {
  const s = await scene();
  const { rhi } = s;
  const chain = rhi.createTexture({ label: 'chain', size: [4, 4], format: 'r32float', mipLevelCount: 2, usage: T.TEXTURE_BINDING | T.STORAGE_BINDING });
  const read = rhi.createBindGroupLayout({ label: 'read', entries: [{ binding: 0, visibility: S.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }] });
  const write = rhi.createBindGroupLayout({ label: 'write', entries: [{ binding: 0, visibility: S.FRAGMENT, storageTexture: { format: 'r32float' } }] });
  const view = (baseMipLevel) => chain.createView({ baseMipLevel, mipLevelCount: 1 });
  const module = rhi.createShaderModule(shader({ label: 'both', wgsl: 'y', glsl: null }));
  const pipeline = rhi.createRenderPipeline({ label: 'both', layout: rhi.createPipelineLayout({ label: 'both layout', bindGroupLayouts: [read, write] }),
    vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } });
  await rhi.pipelinesReady();
  const pass = rhi.createCommandEncoder('frame').beginRenderPass(s.pass());
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, rhi.createBindGroup({ label: 'level 0', layout: read, entries: [{ binding: 0, resource: view(0) }] }));
  pass.setBindGroup(1, rhi.createBindGroup({ label: 'level 1', layout: write, entries: [{ binding: 0, resource: view(1) }] }));
  pass.draw(3);
  // The same the other way round, the storage binding first.
  const swapped = rhi.createRenderPipeline({ label: 'swapped', layout: rhi.createPipelineLayout({ label: 'swapped layout', bindGroupLayouts: [write, read] }),
    vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } });
  await rhi.pipelinesReady();
  pass.setPipeline(swapped);
  pass.setBindGroup(0, rhi.createBindGroup({ label: 'level 1 first', layout: write, entries: [{ binding: 0, resource: view(1) }] }));
  pass.setBindGroup(1, rhi.createBindGroup({ label: 'level 0 second', layout: read, entries: [{ binding: 0, resource: view(0) }] }));
  pass.draw(3);
  assert.equal(rhi.diag.errors, 0);
});

// Its queries died with the device it was taken on.
test('a batch of timed passes from before a loss is not handed out again, though it is given back after', () => {
  const timings = createTimings({ untimedPasses: 0 });
  const old = timings.take();
  timings.reset();
  timings.give(old);
  assert.notEqual(timings.take(), old);
});
