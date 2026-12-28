// Command encoders, passes, submission, readback and the surface: what is refused, what reaches WebGPU, and how.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../src/rhi/types.js';
import { fakeRhi, shader, KINDS } from './fake/rhi.mjs';

const target = (rhi, label = 'color', more = {}) => rhi.createTexture({ label, size: [16, 16], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT | T.COPY_SRC, ...more });
const color = (view, more = {}) => ({ view, loadOp: 'clear', storeOp: 'store', ...more });
const passOf = (...views) => ({ label: 'main pass', colorAttachments: views.map((v) => color(v)) });
const depthOf = (view, more = {}) => ({ view, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store', ...more });

// A pipeline with one dynamic uniform block, a texture and sampler, a vertex and an instance buffer.
async function scene(options, backend = 'webgpu') {
  const { rhi, fake } = await fakeRhi(backend, options);
  const out = target(rhi), view = out.createView();
  const image = rhi.createTexture({ label: 'image', size: [4, 4], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT, mipLevelCount: 3 });
  const uniforms = rhi.createBuffer({ label: 'uniforms', size: 1024, usage: B.UNIFORM | B.COPY_DST });
  const vertices = rhi.createBuffer({ label: 'vertices', size: 64, usage: B.VERTEX | B.COPY_DST });
  const instances = rhi.createBuffer({ label: 'instances', size: 32, usage: B.VERTEX | B.COPY_DST });
  const indices = rhi.createBuffer({ label: 'indices', size: 24, usage: B.INDEX | B.COPY_DST, indexFormat: 'uint16' });
  const l0 = rhi.createBindGroupLayout({ label: 'frame', entries: [{ binding: 0, visibility: S.VERTEX, buffer: { minBindingSize: 64, hasDynamicOffset: true } }] });
  const l1 = rhi.createBindGroupLayout({ label: 'material', entries: [{ binding: 0, visibility: S.FRAGMENT, texture: {} }, { binding: 1, visibility: S.FRAGMENT, sampler: {} }] });
  const g0 = rhi.createBindGroup({ label: 'frame group', layout: l0, entries: [{ binding: 0, resource: { buffer: uniforms, size: 64 } }] });
  const sampler = rhi.createSampler({ label: 's' });
  const imageGroup = (label, v) => rhi.createBindGroup({ label, layout: l1, entries: [{ binding: 0, resource: v }, { binding: 1, resource: sampler }] });
  const g1 = imageGroup('material group', image.createView());
  const layout = rhi.createPipelineLayout({ label: 'pl', bindGroupLayouts: [l0, l1] });
  const module = rhi.createShaderModule(shader());
  const desc = { label: 'main', layout, vertex: { module, buffers: [
    { arrayStride: 16, attributes: [{ format: 'float32x4', offset: 0, shaderLocation: 0 }] },
    { arrayStride: 8, stepMode: 'instance', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 1 }] }] },
    fragment: { module, targets: [{ format: 'rgba8unorm' }] } };
  const pipeline = rhi.createRenderPipeline(desc);
  await rhi.pipelinesReady();
  const ready = (pass, groups = true) => {
    pass.setPipeline(pipeline);
    if (groups) { pass.setBindGroup(0, g0, new Uint32Array([256])); pass.setBindGroup(1, g1); }
    pass.setVertexBuffer(0, vertices);
    pass.setVertexBuffer(1, instances);
    pass.setIndexBuffer(indices, 'uint16');
    return pass;
  };
  const begin = (d = passOf(view), label = 'frame') => {
    const encoder = rhi.createCommandEncoder(label);
    return { encoder, pass: encoder.beginRenderPass(d) };
  };
  return { rhi, fake, out, view, image, uniforms, vertices, instances, indices, l0, l1, g0, g1, sampler, imageGroup, module, layout, desc, pipeline, ready, begin };
}

function refused(rhi, code, label, what) {
  const before = rhi.diag.errors;
  assert.throws(what, (e) => e.name === 'RhiError' && e.code === code && (label === null || e.label === label), `${code}: ${what}`);
  assert.equal(rhi.diag.errors, before + 1, `${code} was not kept`);
}

test('a pass with a mistake in its attachments is refused by name', async () => {
  const s = await scene();
  const { rhi, view } = s;
  const encoder = rhi.createCommandEncoder('frame');
  const small = target(rhi, 'small', { size: [8, 8] }).createView(), msaa = target(rhi, 'msaa', { sampleCount: 4, usage: T.RENDER_ATTACHMENT }).createView();
  const depth = target(rhi, 'depth', { format: 'depth32float' }).createView(), stencil = target(rhi, 'stencil', { format: 'depth24plus-stencil8' }).createView();
  const msaa2 = target(rhi, 'msaa 2', { sampleCount: 4, usage: T.RENDER_ATTACHMENT }).createView();
  const gone = target(rhi, 'gone');
  const goneView = gone.createView();
  gone.destroy();
  const sampledOnly = rhi.createTexture({ label: 'sampled only', size: [16, 16], format: 'rgba8unorm', usage: T.TEXTURE_BINDING }).createView();
  const layers = target(rhi, 'layers', { size: [16, 16, 2] }).createView();
  const stencilDepthOnly = target(rhi, 'stencil again', { format: 'depth24plus-stencil8' }).createView({ aspect: 'depth-only' });
  const rows = [
    ['label', '', {}],
    ['unknown-field', 'main pass', { ...passOf(view), depthAttachment: {} }],
    ['unknown-field', 'main pass', { label: 'main pass', colorAttachments: [color(view, { clearColor: [0, 0, 0, 0] })] }],
    ['no-attachments', 'main pass', { label: 'main pass', colorAttachments: [] }],
    ['color-targets', 'main pass', passOf(view, view, view, view, view)],
    ['destroyed', 'main pass', passOf(goneView)],
    ['usage', 'main pass', passOf(sampledOnly)],
    ['view-shape', 'main pass', passOf(layers)],
    ['format', 'main pass', passOf(depth)],
    ['format', 'main pass', { ...passOf(), depthStencilAttachment: depthOf(view) }],
    ['attachment-size', 'main pass', passOf(view, small)],
    ['attachment-samples', 'main pass', passOf(view, msaa)],
    ['attachment-twice', 'main pass', passOf(view, view)],
    ['enum', 'main pass', { label: 'main pass', colorAttachments: [color(view, { loadOp: 'keep' })] }],
    ['enum', 'main pass', { label: 'main pass', colorAttachments: [color(view, { storeOp: undefined })] }],
    ['color', 'main pass', { label: 'main pass', colorAttachments: [color(view, { clearValue: [0, 0, 0] })] }],
    ['depth-clear', 'main pass', { ...passOf(), depthStencilAttachment: depthOf(depth, { depthClearValue: undefined }) }],
    ['depth-clear', 'main pass', { ...passOf(), depthStencilAttachment: depthOf(depth, { depthClearValue: 2 }) }],
    ['stencil', 'main pass', { ...passOf(), depthStencilAttachment: depthOf(depth, { stencilLoadOp: 'clear' }) }],
    ['enum', 'main pass', { ...passOf(), depthStencilAttachment: depthOf(stencil) }],
    ['resolve', 'main pass', { label: 'main pass', colorAttachments: [color(view, { resolveTarget: target(rhi, 'r').createView() })] }],
    ['resolve', 'main pass', { label: 'main pass', colorAttachments: [color(msaa, { resolveTarget: small })] }],
    ['descriptor', 'main pass', { label: 'main pass', colorAttachments: [5] }],
    ['aspect', 'main pass', { ...passOf(), depthStencilAttachment: depthOf(stencilDepthOnly, { stencilLoadOp: 'clear', stencilStoreOp: 'store' }) }],
    ['color-bytes', 'main pass', passOf(...[1, 2, 3].map((i) => target(rhi, `wide ${i}`, { format: 'rgba32float' }).createView()))],
    ['resolve', 'main pass', { label: 'main pass', colorAttachments: [color(target(rhi, 'msaa r32', { format: 'r32float', sampleCount: 4, usage: T.RENDER_ATTACHMENT }).createView(),
      { resolveTarget: target(rhi, 'r32', { format: 'r32float' }).createView() })] }],
    ['stencil-clear', 'main pass', { ...passOf(), depthStencilAttachment: depthOf(stencil, { stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 256 }) }],
    ['destroyed', 'main pass', { label: 'main pass', colorAttachments: [color(msaa, { resolveTarget: goneView })] }],
    ['usage', 'main pass', { label: 'main pass', colorAttachments: [color(msaa, { resolveTarget: sampledOnly })] }],
    ['view-shape', 'main pass', { label: 'main pass', colorAttachments: [color(msaa, { resolveTarget: layers })] }],
    ['attachment-twice', 'main pass', { label: 'main pass', colorAttachments: [msaa, msaa2].map((v) => color(v, { resolveTarget: view })) }],
  ];
  for (const [code, label, desc] of rows) refused(rhi, code, label, () => encoder.beginRenderPass(desc));
  // And what is right: colour, depth with stencil, and a resolve.
  encoder.beginRenderPass({ label: 'ok', colorAttachments: [color(msaa, { resolveTarget: view, clearValue: { r: 0, g: 0, b: 0, a: 1 } })],
    depthStencilAttachment: depthOf(target(rhi, 'msaa depth', { format: 'depth24plus-stencil8', sampleCount: 4, usage: T.RENDER_ATTACHMENT }).createView(),
      { stencilLoadOp: 'clear', stencilStoreOp: 'discard' }) }).end();
});

test('a draw with something missing or wrong is refused by name', async () => {
  const s = await scene();
  const { rhi, pipeline, ready } = s;
  const { encoder, pass } = s.begin();
  refused(rhi, 'no-pipeline', 'main pass', () => pass.draw(3));
  pass.setPipeline(pipeline);
  refused(rhi, 'no-bind-group', 'main', () => pass.draw(3));
  refused(rhi, 'dynamic-offsets', 'frame group', () => pass.setBindGroup(0, s.g0));
  refused(rhi, 'dynamic-offsets', 'frame group', () => pass.setBindGroup(0, s.g0, [256]));
  refused(rhi, 'dynamic-offsets', 'frame group', () => pass.setBindGroup(0, s.g0, new Uint32Array(2)));
  refused(rhi, 'dynamic-offsets', 'frame group', () => pass.setBindGroup(0, s.g0, new Uint32Array(1), 1, 1));
  refused(rhi, 'offset-alignment', 'frame group', () => pass.setBindGroup(0, s.g0, new Uint32Array([128])));
  refused(rhi, 'range', 'frame group', () => pass.setBindGroup(0, s.g0, new Uint32Array([1024])));
  refused(rhi, 'bind-groups', 'main pass', () => pass.setBindGroup(4, s.g1));
  pass.setBindGroup(0, s.g1);
  pass.setBindGroup(1, s.g1);
  refused(rhi, 'layout-mismatch', 'main', () => pass.draw(3));
  pass.setBindGroup(0, s.g0, new Uint32Array([768]));
  refused(rhi, 'no-vertex-buffer', 'main', () => pass.draw(3));
  refused(rhi, 'usage', 'indices', () => pass.setVertexBuffer(0, s.indices));
  refused(rhi, 'range', 'vertices', () => pass.setVertexBuffer(0, s.vertices, 2));
  refused(rhi, 'range', 'vertices', () => pass.setVertexBuffer(0, s.vertices, 32, 64));
  refused(rhi, 'vertex-buffers', 'main pass', () => pass.setVertexBuffer(8, s.vertices));
  refused(rhi, 'usage', 'vertices', () => pass.setIndexBuffer(s.vertices, 'uint16'));
  refused(rhi, 'index-format', 'indices', () => pass.setIndexBuffer(s.indices, 'uint32'));
  refused(rhi, 'range', 'indices', () => pass.setIndexBuffer(s.indices, 'uint16', 1));
  pass.setVertexBuffer(0, s.vertices);
  pass.setVertexBuffer(1, s.instances);
  refused(rhi, 'no-index-buffer', 'main', () => pass.drawIndexed(3));
  pass.setIndexBuffer(s.indices, 'uint16');
  // 4 vertices of 16 bytes, 4 instances of 8, 12 indices.
  pass.draw(4, 4);
  pass.draw(1, 1, 3, 3);
  pass.drawIndexed(12, 4);
  pass.drawIndexed(6, 1, 6);
  refused(rhi, 'range', 'main', () => pass.draw(5));
  refused(rhi, 'range', 'main', () => pass.draw(1, 1, 4));
  refused(rhi, 'range', 'main', () => pass.draw(3, 5));
  refused(rhi, 'range', 'main', () => pass.draw(3, 1, 0, 4));
  refused(rhi, 'range', 'main', () => pass.drawIndexed(3, 5));
  refused(rhi, 'range', 'main', () => pass.drawIndexed(13));
  refused(rhi, 'range', 'main', () => pass.drawIndexed(7, 1, 6));
  refused(rhi, 'draw', 'main', () => pass.draw(-1));
  refused(rhi, 'draw', 'main', () => pass.drawIndexed(3, 1.5));
  refused(rhi, 'viewport', 'main pass', () => pass.setViewport(0, 0, 17, 16));
  refused(rhi, 'viewport', 'main pass', () => pass.setViewport(0, 0.5, 16, 8));
  refused(rhi, 'viewport', 'main pass', () => pass.setViewport(0, 0, 16, 16, 0.5, 0.25));
  refused(rhi, 'scissor', 'main pass', () => pass.setScissorRect(8, 8, 9, 8));
  refused(rhi, 'scissor', 'main pass', () => pass.setScissorRect(0.5, 0, 4, 4));
  refused(rhi, 'color', 'main pass', () => pass.setBlendConstant([1, 1]));
  refused(rhi, 'stencil', 'main pass', () => pass.setStencilReference(256));
  pass.end();
  refused(rhi, 'pass-ended', 'main pass', () => pass.draw(3));
  refused(rhi, 'pass-ended', 'main pass', () => pass.end());
  rhi.queue.submit([encoder.finish()]);

  const other = s.begin();
  ready(other.pass).drawIndexed(3);
  const reads = rhi.createShaderModule(shader({ label: 'reads vertex index', usesVertexIndex: true }));
  const p = rhi.createRenderPipeline({ ...s.desc, label: 'indexing', vertex: { ...s.desc.vertex, module: reads }, fragment: { ...s.desc.fragment, module: reads } });
  const strip = rhi.createRenderPipeline({ ...s.desc, label: 'strip', primitive: { topology: 'triangle-strip' } });
  await rhi.pipelinesReady();
  other.pass.setPipeline(p);
  other.pass.drawIndexed(3);
  refused(rhi, 'base-vertex', 'indexing', () => other.pass.drawIndexed(3, 1, 0, 1));
  refused(rhi, 'base-vertex', 'main', () => { other.pass.setPipeline(pipeline); other.pass.drawIndexed(3, 1, 0, -1); });
  other.pass.setPipeline(strip);
  refused(rhi, 'strip', 'strip', () => other.pass.drawIndexed(3));
});

test('a pipeline must fit the pass it draws in', async () => {
  const s = await scene();
  const { rhi } = s;
  const msaa = target(rhi, 'msaa', { sampleCount: 4, usage: T.RENDER_ATTACHMENT }).createView();
  const depth = target(rhi, 'depth', { format: 'depth32float' }).createView();
  const srgb = target(rhi, 'srgb', { format: 'rgba8unorm-srgb' }).createView();
  for (const desc of [passOf(msaa), passOf(srgb), passOf(s.view, target(rhi, 'second').createView()), { ...passOf(s.view), depthStencilAttachment: depthOf(depth) }]) {
    const { pass } = s.begin(desc);
    refused(rhi, 'pipeline-mismatch', 'main', () => pass.setPipeline(s.pipeline));
  }
  const { pass } = s.begin();
  refused(rhi, 'destroyed', 'main pass', () => pass.setPipeline(s.g0));
});

test('a buffer or group destroyed before it is set, or before it is drawn with, is refused by name', async () => {
  const s = await scene();
  const { rhi, ready } = s;
  const { pass } = s.begin();
  ready(pass);
  s.indices.destroy();
  refused(rhi, 'destroyed', 'main', () => pass.drawIndexed(3));
  refused(rhi, 'destroyed', 'main pass', () => pass.setIndexBuffer(s.indices, 'uint16'));
  s.vertices.destroy();
  refused(rhi, 'destroyed', 'main', () => pass.draw(3));
  refused(rhi, 'destroyed', 'main pass', () => pass.setVertexBuffer(0, s.vertices));
  s.g1.destroy();
  refused(rhi, 'destroyed', 'main pass', () => pass.setBindGroup(1, s.g1));
});

test('there is no canvas to read where there is none, or where its surface was not made to be read', async () => {
  const bare = await fakeRhi('webgpu', { canvas: undefined });
  await assert.rejects(bare.rhi.readCanvas(), (e) => e.code === 'usage' && /no canvas/.test(e.message));
  const s = await scene();
  await assert.rejects(s.rhi.readCanvas(), (e) => e.code === 'usage' && /not made to be read/.test(e.message));
});

test('what is sampled may not be drawn into in the same pass', async () => {
  const s = await scene();
  const { rhi, image, ready } = s;
  const level = (n) => image.createView({ baseMipLevel: n, mipLevelCount: 1 });
  const draw = (pass, group) => {
    ready(pass, false);
    pass.setBindGroup(0, s.g0, new Uint32Array(1));
    pass.setBindGroup(1, group);
    pass.draw(3);
  };
  const whole = s.imageGroup('all levels', image.createView()), one = s.imageGroup('level 0', level(0));
  const into = (n) => ({ label: 'into the image', colorAttachments: [color(level(n))] });
  refused(rhi, 'feedback', 'all levels', () => draw(s.begin(into(1)).pass, whole));
  refused(rhi, 'feedback', 'level 0', () => draw(s.begin(into(0)).pass, one));
  // WebGPU counts whatever was set: at an index the pipeline never looks at, before any draw, and also if set again after.
  refused(rhi, 'feedback', 'all levels', () => s.begin(into(1)).pass.setBindGroup(3, whole));
  // Another level of the same texture is allowed.
  draw(s.begin(into(1)).pass, one);
  // One texture through two level ranges in one draw: a WebGL2 view is the texture's own range.
  const texture = (binding) => ({ binding, visibility: S.FRAGMENT, texture: {} });
  const two = rhi.createBindGroupLayout({ label: 'two', entries: [texture(0), texture(1)] });
  const layout = rhi.createPipelineLayout({ label: 'two', bindGroupLayouts: [s.l0, two] });
  const pipeline = rhi.createRenderPipeline({ ...s.desc, label: 'two', layout });
  await rhi.pipelinesReady();
  const pair = (label, a, b) => rhi.createBindGroup({ label, layout: two, entries: [{ binding: 0, resource: a }, { binding: 1, resource: b }] });
  const drawTwo = (group) => {
    const { pass } = s.begin();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, s.g0, new Uint32Array(1));
    pass.setBindGroup(1, group);
    pass.setVertexBuffer(0, s.vertices);
    pass.setVertexBuffer(1, s.instances);
    pass.draw(3);
  };
  drawTwo(pair('same range', level(0), level(0)));
  refused(rhi, 'two-ranges', 'two ranges', () => drawTwo(pair('two ranges', level(0), level(1))));
});

test('encoders are used in order and submitted once, and nothing destroyed reaches the driver', async () => {
  const s = await scene();
  const { rhi, fake, ready } = s;
  refused(rhi, 'label', '', () => rhi.createCommandEncoder());
  const a = s.begin(passOf(s.view), 'a');
  refused(rhi, 'encoder-state', 'a', () => a.encoder.beginRenderPass(passOf(s.view)));
  refused(rhi, 'encoder-state', 'a', () => a.encoder.finish());
  refused(rhi, 'encoder-state', 'a', () => rhi.queue.submit([a.encoder]));
  a.pass.end();
  const finished = a.encoder.finish();
  refused(rhi, 'encoder-state', 'a', () => finished.finish());
  refused(rhi, 'encoder-state', 'a', () => rhi.queue.submit([finished, finished]));
  refused(rhi, 'encoder-state', '', () => rhi.queue.submit([{}]));
  const b = rhi.createCommandEncoder('b');
  rhi.queue.submit([finished, b.finish()]);
  assert.deepEqual(fake.named('submit').map((c) => c[1]), [['a', 'b']]);
  refused(rhi, 'encoder-state', 'a', () => rhi.queue.submit([finished]));
  // Pooled: the same objects come back, ready to record.
  const again = rhi.createCommandEncoder('again');
  assert.ok(again === finished || again === b);
  assert.equal(rhi.stats.submits, 1);

  // Each kind of thing that a command buffer refers to.
  for (const [name, victim] of [['pipeline', () => s.pipeline], ['bind group', () => s.g1], ['buffer', () => s.vertices], ['buffer', () => s.indices], ['texture', () => s.out]]) {
    const fresh = await scene();
    const run = fresh.begin();
    fresh.ready(run.pass).draw(3);
    run.pass.end();
    const done = run.encoder.finish();
    const object = { pipeline: fresh.pipeline, 'bind group': fresh.g1, texture: fresh.out }[name] ?? (victim() === s.vertices ? fresh.vertices : fresh.indices);
    object.destroy();
    refused(fresh.rhi, 'destroyed', object.label, () => fresh.rhi.queue.submit([done]));
    assert.equal(fresh.fake.named('submit').length, 0, `${name}: nothing was submitted`);
    assert.equal(done.state, 'finished');
  }
  // A texture or buffer inside a group, destroyed after the group was set.
  for (const name of ['image', 'uniforms']) {
    const fresh = await scene();
    const run = fresh.begin();
    fresh.ready(run.pass);
    fresh[name].destroy();
    refused(fresh.rhi, 'destroyed', name === 'image' ? 'material group' : 'frame group', () => run.pass.draw(3));
  }
  ready(s.begin().pass);
});

test('commands reach WebGPU with their arguments, and the pass descriptor is made of natives', async () => {
  const s = await scene();
  const { rhi, fake, ready, view } = s;
  const depth = target(rhi, 'depth', { format: 'depth24plus-stencil8', sampleCount: 4, usage: T.RENDER_ATTACHMENT }).createView();
  const msaa = target(rhi, 'msaa', { sampleCount: 4, usage: T.RENDER_ATTACHMENT }).createView();
  const first = s.begin({ label: 'first', colorAttachments: [color(msaa, { resolveTarget: view, clearValue: [1, 2, 3, 4], storeOp: 'discard' })],
    depthStencilAttachment: depthOf(depth, { depthClearValue: 0.5, stencilClearValue: 7, stencilLoadOp: 'clear', stencilStoreOp: 'store' }) });
  first.pass.setViewport(1, 2, 3, 4, 0.25, 0.75);
  first.pass.setScissorRect(5, 6, 7, 8);
  first.pass.setBlendConstant([0.5, 0, 0, 1]);
  first.pass.setStencilReference(3);
  first.pass.end();
  const second = first.encoder.beginRenderPass({ label: 'second', colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }] });
  ready(second, false);
  const offsets = new Uint32Array([0, 512, 0]);
  second.setBindGroup(0, s.g0, offsets, 1, 1);
  second.setBindGroup(1, s.g1);
  second.setVertexBuffer(0, s.vertices, 16, 32);
  second.draw(2, 3, 0, 1);
  second.drawIndexed(6, 2, 3, 1, 1);
  second.end();
  rhi.queue.submit([first.encoder.finish()]);

  const [a, b] = fake.named('beginRenderPass').map((c) => c[1]);
  assert.equal(a.label, 'first');
  assert.deepEqual(a.colorAttachments, [{ view: msaa.native, depthSlice: undefined, resolveTarget: view.native, clearValue: [1, 2, 3, 4], loadOp: 'clear', storeOp: 'discard' }]);
  assert.deepEqual(a.depthStencilAttachment, { view: depth.native, depthClearValue: 0.5, depthLoadOp: 'clear', depthStoreOp: 'store',
    stencilClearValue: 7, stencilLoadOp: 'clear', stencilStoreOp: 'store' });
  assert.deepEqual([b.label, b.colorAttachments.length, b.colorAttachments[0].view, b.colorAttachments[0].resolveTarget, b.colorAttachments[0].loadOp, b.depthStencilAttachment],
    ['second', 1, view.native, undefined, 'load', undefined]);
  const only = (name) => fake.named(name).map((c) => c.slice(1));
  assert.deepEqual(only('setViewport'), [[1, 2, 3, 4, 0.25, 0.75]]);
  assert.deepEqual(only('setScissorRect'), [[5, 6, 7, 8]]);
  assert.deepEqual(only('setBlendConstant'), [[[0.5, 0, 0, 1]]]);
  assert.deepEqual(only('setStencilReference'), [[3]]);
  assert.deepEqual(only('setPipeline'), [[s.pipeline.record.native]]);
  assert.deepEqual(only('setBindGroup'), [[0, s.g0.record.native, offsets, 1, 1], [1, s.g1.record.native]]);
  assert.deepEqual(only('setVertexBuffer'), [[0, s.vertices.record.native, 0, 64], [1, s.instances.record.native, 0, 32], [0, s.vertices.record.native, 16, 32]]);
  assert.deepEqual(only('setIndexBuffer'), [[s.indices.record.native, 'uint16', 0, 24]]);
  assert.deepEqual(only('draw'), [[2, 3, 0, 1]]);
  assert.deepEqual(only('drawIndexed'), [[6, 2, 3, 1, 1]]);
});

test('a draw with a pipeline that is not ready is skipped and counted, never waited for', async () => {
  const s = await scene();
  const { rhi, fake } = s;
  const pending = rhi.createRenderPipeline({ ...s.desc, label: 'not yet', primitive: { cullMode: 'back' } });
  const run = s.begin();
  s.ready(run.pass);
  run.pass.setPipeline(pending);
  run.pass.draw(3);
  run.pass.drawIndexed(3);
  assert.deepEqual([rhi.stats.skippedDraws, fake.named('draw').length, fake.named('drawIndexed').length, fake.named('setPipeline').length], [2, 0, 0, 1]);
  assert.equal(rhi.describe().stats.skippedDraws, 2);
  await rhi.pipelinesReady();
  run.pass.setPipeline(pending);
  run.pass.draw(3);
  assert.deepEqual([rhi.stats.skippedDraws, fake.named('draw').length], [2, 1]);
});

test('without validation nothing is checked per draw, and the driver still hears everything', async () => {
  const s = await scene({ validate: false });
  const run = s.begin();
  s.ready(run.pass);
  run.pass.draw(300);   // further than the vertex buffers go: for the driver to say
  run.pass.end();
  s.rhi.queue.submit([run.encoder.finish()]);
  assert.deepEqual([s.rhi.diag.errors, s.fake.named('draw').length, s.fake.named('submit').length], [0, 1, 1]);
});

test('dynamic offsets in a plain array are refused also without validation, on both backends', async () => {
  for (const backend of ['webgpu', 'webgl2']) {
    const s = await scene({ validate: false }, backend);
    const run = s.begin();
    refused(s.rhi, 'dynamic-offsets', 'frame group', () => run.pass.setBindGroup(0, s.g0, [256]));
  }
});

test('an error the driver raises at the end of a pass or at submit is kept under the encoder', async () => {
  const s = await scene();
  const { rhi, fake } = s;
  fake.fail('finish', 'bad pass');
  const a = s.begin(passOf(s.view), 'shadows');
  a.pass.end();
  a.encoder.finish();
  fake.fail('submit', 'bad submit');
  rhi.queue.submit([a.encoder]);
  await rhi.pipelinesReady();
  assert.deepEqual(rhi.diag.entries().map((e) => [e.code, e.label, e.message]).sort(), [['driver', 'shadows', 'bad pass'], ['driver', 'shadows', 'bad submit']]);
});

test('a readback gives tight rows from rows padded to 256 bytes', async () => {
  const s = await scene();
  const { rhi, fake } = s;
  const layers = target(rhi, 'layers', { size: [100, 3, 4], mipLevelCount: 2 });
  const before = fake.live();
  const got = await rhi.readTexture(layers, { mipLevel: 1, origin: [1, 0, 2], size: [30, 1, 2] });
  assert.deepEqual({ ...got, data: got.data.length }, { data: 240, width: 30, height: 1, layers: 2, bytesPerRow: 120, format: 'rgba8unorm' });
  const [, from, to, size] = fake.named('copyTextureToBuffer')[0];
  assert.deepEqual([from, to.bytesPerRow, to.rowsPerImage, size], [{ texture: layers.record.native, mipLevel: 1, origin: [1, 0, 2], aspect: 'all' }, 256, 1, [30, 1, 2]]);
  assert.deepEqual([...got.data], [...Array.from({ length: 120 }, (_, i) => fake.pattern(i)), ...Array.from({ length: 120 }, (_, i) => fake.pattern(256 + i))]);
  assert.equal(fake.live(), before, 'the staging buffer is freed');

  const all = await rhi.readTexture(layers);
  assert.deepEqual([all.width, all.height, all.layers, all.data.length], [100, 3, 4, 4800]);
  assert.equal(all.data[400], fake.pattern(512), 'the second row starts 512 bytes in');
  const depth = await rhi.readTexture(target(rhi, 'depth', { format: 'depth32float' }));
  assert.equal(depth.data.length, 16 * 16 * 4);
  assert.equal(fake.named('copyTextureToBuffer').at(-1)[1].aspect, 'depth-only');
  assert.equal((await rhi.readTexture(target(rhi, 'd16', { format: 'depth16unorm' }))).bytesPerRow, 32);

  const source = rhi.createBuffer({ label: 'source', size: 64, usage: B.COPY_SRC | B.VERTEX });
  assert.deepEqual([...await rhi.readBuffer(source, 8, 12)], Array.from({ length: 12 }, (_, i) => fake.pattern(i)));
  assert.deepEqual(fake.named('copyBufferToBuffer')[0].slice(1).filter((v) => typeof v === 'number'), [8, 0, 12]);
  assert.equal((await rhi.readBuffer(source)).length, 64);
});

test('a readback that cannot be done is refused, and one cut off by a lost device says so', async () => {
  const s = await scene();
  const { rhi, fake } = s;
  const made = (label, more) => rhi.createTexture({ label, size: [16, 16], format: 'rgba8unorm', usage: T.COPY_SRC, ...more });
  const msaa = rhi.createTexture({ label: 'm', size: [16, 16], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT, sampleCount: 4 });
  const source = rhi.createBuffer({ label: 'source', size: 64, usage: B.COPY_SRC });
  const rows = [
    ['usage', 'image', () => rhi.readTexture(s.image)],
    ['usage', 'm', () => rhi.readTexture(msaa)],
    ['compressed-read', 'bc', () => rhi.readTexture(made('bc', { format: 'bc1-rgba-unorm' }))],
    ['snorm-read', 'sn', () => rhi.readTexture(made('sn', { format: 'rgba8snorm' }))],
    ['depth-read', 'd24', () => rhi.readTexture(made('d24', { format: 'depth24plus' }))],
    ['range', 'r', () => rhi.readTexture(made('r'), { size: [17, 1] })],
    ['range', 'r2', () => rhi.readTexture(made('r2'), { mipLevel: 1 })],
    ['unknown-field', 'r3', () => rhi.readTexture(made('r3'), { level: 0 })],
    ['destroyed', '', () => rhi.readTexture(null)],
    ['destroyed', '', () => rhi.readBuffer(null)],
    ['usage', 'vertices', () => rhi.readBuffer(s.vertices)],
    ['range', 'source', () => rhi.readBuffer(source, 2, 4)],
    ['range', 'source', () => rhi.readBuffer(source, 60, 8)],
  ];
  for (const [code, label, read] of rows) {
    const before = rhi.diag.errors;
    await assert.rejects(read(), (e) => e.code === code && e.label === label, `${code} ${label}`);
    assert.equal(rhi.diag.errors, before + 1, `${code} was not kept once`);
  }
  const before = fake.live();
  fake.fail('mapAsync', 'AbortError: the device is gone');
  await assert.rejects(rhi.readTexture(s.out), (e) => e.code === 'lost' && e.label === 'color');
  fake.fail('mapAsync', 'OperationError: no memory');
  await assert.rejects(rhi.readBuffer(source), (e) => e.code === 'read');
  assert.equal(fake.live(), before, 'the staging buffers are freed');
  assert.deepEqual(rhi.diag.entries().slice(-2).map((e) => [e.code, e.label]), [['lost', 'color'], ['read', 'source']]);
});

test('the surface is configured in the preferred format, taken anew by each pass and drawn to by pipelines that name it', async () => {
  const { rhi, fake } = await fakeRhi('webgpu');
  const [, config] = fake.named('configure')[0];
  assert.deepEqual([config.format, config.usage, config.alphaMode, config.device], ['bgra8unorm', T.RENDER_ATTACHMENT, 'opaque', fake.device]);
  assert.equal(rhi.surface.format, 'bgra8unorm');
  rhi.surface.resize(32, 24);
  const screen = rhi.surface.getCurrentTexture();
  assert.deepEqual([screen.width, screen.height, fake.canvas.width, fake.canvas.height], [32, 24, 32, 24]);
  assert.deepEqual(rhi.describe().surface, { format: 'bgra8unorm', width: 32, height: 24 });
  for (const [w, h] of [[0, 4], [4, 1.5], [4097, 4]]) refused(rhi, 'size', 'surface', () => rhi.surface.resize(w, h));

  const module = rhi.createShaderModule(shader());
  const layout = rhi.createPipelineLayout({ label: 'pl', bindGroupLayouts: [] });
  const pipeline = rhi.createRenderPipeline({ label: 'to the screen', layout, vertex: { module },
    fragment: { module, targets: [{ format: rhi.surface.format, blend: { color: {}, alpha: {} } }] } });
  await rhi.pipelinesReady();
  for (let i = 0; i < 2; i++) {
    const encoder = rhi.createCommandEncoder('frame');
    const pass = encoder.beginRenderPass(passOf(screen.createView()));
    pass.setPipeline(pipeline);
    pass.draw(3);
    pass.end();
    rhi.queue.submit([encoder.finish()]);
  }
  assert.deepEqual(fake.named('beginRenderPass').map((c) => c[1].colorAttachments[0].view.label), ['canvas 1', 'canvas 2']);
  assert.deepEqual(rhi.report().byKind.texture, undefined, 'the surface is no resource of the caller');

  // It is not readable unless asked for, and never sampled.
  await assert.rejects(rhi.readTexture(screen), (e) => e.code === 'usage');
  const bgl = rhi.createBindGroupLayout({ label: 'l', entries: [{ binding: 0, visibility: S.FRAGMENT, texture: {} }] });
  refused(rhi, 'usage', 'g', () => rhi.createBindGroup({ label: 'g', layout: bgl, entries: [{ binding: 0, resource: screen.createView() }] }));
  const readable = await fakeRhi('webgpu', { readableSurface: true });
  assert.equal(readable.fake.named('configure')[0][1].usage, T.RENDER_ATTACHMENT | T.COPY_SRC);
  const picture = await readable.rhi.readTexture(readable.rhi.surface.getCurrentTexture(), { size: [2, 1] });
  assert.deepEqual([picture.format, picture.data.length], ['bgra8unorm', 8]);
  assert.match(readable.fake.named('copyTextureToBuffer')[0][1].texture.label, /canvas/);

  // bgra8unorm is named by pipelines only where it is the screen's.
  const rgba = await fakeRhi('webgpu', { gpu: { format: 'rgba8unorm' } });
  const m = rgba.rhi.createShaderModule(shader()), l = rgba.rhi.createPipelineLayout({ label: 'pl', bindGroupLayouts: [] });
  refused(rgba.rhi, 'format', 'p', () => rgba.rhi.createRenderPipeline({ label: 'p', layout: l, vertex: { module: m }, fragment: { module: m, targets: [{ format: 'bgra8unorm' }] } }));
  rgba.rhi.dispose();
  assert.throws(() => rgba.rhi.createCommandEncoder('late'), (e) => e.code === 'disposed');
  assert.throws(() => rgba.rhi.queue.submit([]), (e) => e.code === 'disposed');
});

// The screen's format is bgra8unorm on most desktops' WebGPU, as the fake's is, and rgba8unorm on WebGL2.
for (const kind of KINDS) {
  test(`samples in the surface's format are drawn and resolved into the surface in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    const { format } = rhi.surface;
    assert.equal(format, kind === 'webgpu' ? 'bgra8unorm' : 'rgba8unorm');
    const { width, height } = rhi.surface.getCurrentTexture();
    const many = rhi.createTexture({ label: 'many', size: [width, height], format, sampleCount: 4, usage: T.RENDER_ATTACHMENT });
    assert.equal(rhi.report().bytes, width * height * 4 * 4);
    const encoder = rhi.createCommandEncoder('frame');
    encoder.beginRenderPass({ label: 'resolve', colorAttachments: [{ view: many.createView(),
      resolveTarget: rhi.surface.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'discard' }] }).end();
    rhi.queue.submit([encoder.finish()]);
    assert.equal(rhi.diag.errors, 0);
    // It is the screen's: nothing else is done with it, and no other backend has it.
    const sampled = () => rhi.createTexture({ label: 't', size: [4, 4], format: 'bgra8unorm', usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT });
    assert.throws(sampled, { code: kind === 'webgpu' ? 'surface-format' : 'format' });
    assert.equal(rhi.formats.has('bgra8unorm'), false);
  });
}

// The shipped page does not validate. What a draw lacks is looked for all the same, before either backend sees the draw:
// one of them would refuse the whole command buffer, the other draw with what another material left behind.
test('a draw that lacks something, or uses what was destroyed, is dropped, counted and said once on both backends', async () => {
  for (const backend of KINDS) {
    const drawn = (s) => s.fake.named(backend === 'webgpu' ? 'drawIndexed' : 'drawElementsInstanced').length +
      s.fake.named(backend === 'webgpu' ? 'draw' : 'drawArraysInstanced').length;
    const cases = [
      ['no pipeline is set', (s, pass) => { pass.draw(3); }, 'main pass'],
      ['bind group 0 is not set', (s, pass) => { pass.setPipeline(s.pipeline); pass.draw(3); }],
      ['vertex buffer 0 is not set', (s, pass) => { pass.setPipeline(s.pipeline); pass.setBindGroup(0, s.g0, new Uint32Array(1)); pass.setBindGroup(1, s.g1); pass.draw(3); }],
      ['no index buffer is set', (s, pass) => {
        pass.setPipeline(s.pipeline); pass.setBindGroup(0, s.g0, new Uint32Array(1)); pass.setBindGroup(1, s.g1);
        pass.setVertexBuffer(0, s.vertices); pass.setVertexBuffer(1, s.instances); pass.drawIndexed(3);
      }],
      ['bind group 0 (frame group) was given 0 dynamic offsets and has 1', (s, pass) => { s.ready(pass); pass.setBindGroup(0, s.g0); pass.draw(3); }],
      ['bind group 1 (frame group) has another layout', (s, pass) => { s.ready(pass); pass.setBindGroup(1, s.g0, new Uint32Array(1)); pass.draw(3); }],
      ['bind group 1 (doomed) holds doomed image, which was destroyed', (s, pass) => {
        const image = s.rhi.createTexture({ label: 'doomed image', size: [4, 4], format: 'rgba8unorm', usage: T.TEXTURE_BINDING });
        const group = s.imageGroup('doomed', image.createView());
        image.destroy();
        s.ready(pass); pass.draw(3); pass.setBindGroup(1, group); pass.draw(3);
      }, 'main', 1],
      ['bind group 1 (material group) was destroyed', (s, pass) => { s.g1.destroy(); s.ready(pass); pass.draw(3); }],
      ['vertex buffer 1 (instances) was destroyed', (s, pass) => { s.instances.destroy(); s.ready(pass); pass.draw(3); }],
      ['the index buffer (indices) was destroyed', (s, pass) => { s.indices.destroy(); s.ready(pass); pass.drawIndexed(3); }],
      ['the pipeline was destroyed', (s, pass) => { s.pipeline.destroy(); s.ready(pass); pass.draw(3); }],
    ];
    for (const [what, run, label = 'main', before = 0] of cases) {
      const s = await scene({ validate: false }, backend);
      const start = drawn(s);   // a WebGL2 pipeline is warmed with a draw of its own
      const { encoder, pass } = s.begin();
      for (let twice = 0; twice < (what.startsWith('bind group 1 (doomed)') ? 1 : 2); twice++) run(s, pass);
      pass.end();
      s.rhi.queue.submit([encoder.finish()]);
      const dropped = what.startsWith('bind group 1 (doomed)') ? 1 : 2;
      assert.deepEqual([drawn(s) - start, s.rhi.stats.droppedDraws, s.rhi.stats.skippedDraws], [before, dropped, 0], `${backend}: ${what}`);
      assert.deepEqual(s.rhi.diag.entries().map((e) => [e.level, e.code, e.label, e.message, e.count]),
        [['error', 'dropped', label, `draw dropped: ${what}`, 1]], `${backend}: ${what}`);
      if (backend === 'webgpu') assert.ok(!s.fake.calls.some((c) => c[0].startsWith('set') && c.slice(1).includes(null)), `${what}: a dead object reached the driver`);
      else assert.deepEqual(s.fake.errors, [], what);
    }
  }
});

test('what is destroyed between recording and submitting is found on WebGL2, where nothing else would say', async () => {
  const cases = [['image', (s) => s.image], ['vertex buffer 0', (s) => s.vertices], ['the index buffer', (s) => s.indices]];
  for (const [what, pick] of cases) {
    const s = await scene({ validate: false }, 'webgl2');
    const start = s.fake.named('drawElementsInstanced').length;
    const { encoder, pass } = s.begin();
    s.ready(pass);
    pass.drawIndexed(3);
    pass.end();
    encoder.finish();
    pick(s).destroy();
    s.rhi.queue.submit([encoder]);
    assert.deepEqual([s.fake.named('drawElementsInstanced').length - start, s.rhi.stats.droppedDraws], [0, 1], what);
    assert.deepEqual(s.rhi.diag.entries().map((e) => e.message), [`draw dropped: ${what} was destroyed before the submit`]);
  }
  const s = await scene({ validate: false }, 'webgl2');
  const { encoder, pass } = s.begin();
  s.ready(pass);
  pass.draw(3);
  pass.end();
  encoder.finish();
  s.pipeline.destroy();
  s.rhi.queue.submit([encoder]);
  assert.deepEqual(s.rhi.diag.entries().map((e) => e.message), ['draw dropped: its pipeline was destroyed before the submit']);
});

// WebGPU lets a caller drop an encoder: there may turn out to be nothing to copy, or recording throws half way.
const flags = await import('node:v8'), vm = await import('node:vm');
flags.setFlagsFromString('--expose-gc');
const collect = vm.runInNewContext('gc');
async function collected() {
  for (let i = 0; i < 4; i++) {
    await new Promise((done) => setImmediate(done));
    collect();
  }
}

test('nothing holds an encoder that is never submitted, on either backend', async () => {
  for (const backend of KINDS) {
    const s = await scene({}, backend);
    // In a function of its own: what a loop of the test's body last held may stay on its stack.
    const drop = () => Array.from({ length: 20 }, (_, i) => {
      const { encoder, pass } = s.begin();
      s.ready(pass);
      pass.draw(3);
      if (i % 2) pass.end();   // the others are left as a throw would leave them
      return new WeakRef(encoder);
    });
    const kept = drop();
    s.fake.calls.length = 0;   // the fakes remember what they were given: that is theirs to hold, and is let go here
    await collected();
    assert.equal(kept.filter((ref) => ref.deref()).length, 0, backend);
  }
});

test('the timing batch of a dropped encoder comes back, so that passes go on being timed', async () => {
  const s = await scene();
  const timed = () => s.begin({ ...passOf(s.view), timer: 'shadows' });
  for (let i = 0; i < 20; i++) timed().pass.end();
  s.fake.calls.length = 0;
  await collected();
  await collected();
  const { encoder, pass } = timed();
  pass.end();
  s.rhi.queue.submit([encoder.finish()]);
  await s.rhi.drainErrors();
  for (let i = 0; i < 4; i++) await new Promise((done) => setTimeout(done, 1));
  assert.ok(s.rhi.timings.shadows > 0, JSON.stringify(s.rhi.stats));
});
