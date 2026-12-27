// The WebGL2 twin's encoder, on a fake context that keeps state as a driver does (tests/fake/gl-state.mjs): what is bound at
// each draw, what is recorded and when it runs, what is made once and what goes with its owner, present and readback. That
// the pictures are right is the conformance suite's to show, on real drivers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../src/rhi/types.js';
import { createKit, clearPass, loadPass, floats } from '../src/app/conformance/kit.js';
import { createIdCache } from '../src/rhi/webgl2/idcache.js';
import { half } from '../src/rhi/webgl2/readback.js';
import { fakeRhi } from './fake/rhi.mjs';

const BODY = { wgsl: 'w', vertex: 'void main() {}', fragment: 'void main() {}' };

// An rhi with a target, a pipeline over two floats and a buffer of vertices.
async function setup({ pipeline: state = {}, buffers = floats(2), ...options } = {}) {
  const got = await fakeRhi('webgl2', options);
  const kit = createKit(got.rhi);
  const out = kit.target('out', 16, 16);
  const module = kit.shader('m', BODY);
  const pipeline = kit.pipeline('p', module, { buffers, ...state });
  const vertices = kit.vertices('v', new Array(64).fill(0));
  await got.rhi.pipelinesReady();
  // The warm-up draws of the pipelines built so far are rhi-pipeline.test's; here the frame's own are counted.
  got.fake.model.draws.length = 0;
  const gl = got.fake.gl;
  // What is built later is built the same way: its warm-up draws are not the frame's.
  const built = async () => { await got.rhi.pipelinesReady(); got.fake.model.draws.length = 0; };
  // Records what `record` puts into an open pass, and submits it.
  const run = (record, desc = clearPass('pass', out.view)) => {
    const encoder = got.rhi.createCommandEncoder('frame');
    const pass = encoder.beginRenderPass(desc);
    record?.(pass, encoder);
    pass.end();
    got.rhi.queue.submit([encoder.finish()]);
  };
  const ready = (pass, p = pipeline) => { pass.setPipeline(p); pass.setVertexBuffer(0, vertices); };
  return { ...got, gl, kit, out, module, pipeline, vertices, run, ready, built, draws: got.fake.model.draws };
}
const depthState = (more = {}) => ({ depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: true, depthCompare: 'greater', ...more } });
const depthPass = (kit, view, more = {}) => {
  const depth = kit.target('depth', 16, 16, 'depth24plus-stencil8');
  return { ...clearPass('pass', view), depthStencilAttachment: { view: depth.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.25,
    stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 7, ...more } };
};

test("a draw has its pipeline's state, with the front face turned round", async () => {
  const added = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'subtract' }, alpha: { srcFactor: 'one', dstFactor: 'constant' } };
  const stencil = { compare: 'equal', failOp: 'invert', depthFailOp: 'increment-clamp', passOp: 'replace' };
  const s = await setup({ pipeline: { targets: [{ format: 'rgba8unorm', blend: added, writeMask: 5 }], primitive: { topology: 'triangle-strip', cullMode: 'back' },
    ...depthState({ depthBias: 3, depthBiasSlopeScale: 1.5, stencilBack: stencil, stencilReadMask: 0x0f, stencilWriteMask: 0x3c }) } });
  const { gl } = s;
  s.run((pass) => {
    pass.setStencilReference(9);
    pass.setBlendConstant([0.25, 0.5, 0.75, 1]);
    pass.setViewport(1, 2, 8, 4, 0.25, 0.75);
    pass.setScissorRect(2, 3, 4, 5);
    s.ready(pass);
    pass.draw(6, 2, 1);
  }, depthPass(s.kit, s.out.view));
  const [d] = s.draws;
  assert.deepEqual([d.name, d.args], ['drawArraysInstanced', [gl.TRIANGLE_STRIP, 1, 6, 2]]);
  assert.equal(d.frontFace, gl.CW);
  assert.equal(d.cullFace, gl.BACK);
  assert.ok(d.caps.includes(gl.CULL_FACE) && d.caps.includes(gl.DEPTH_TEST) && d.caps.includes(gl.STENCIL_TEST) && d.caps.includes(gl.SCISSOR_TEST) && d.caps.includes(gl.POLYGON_OFFSET_FILL));
  assert.deepEqual([d.depthFunc, d.depthMask, d.offset], [gl.GREATER, true, [1.5, 3]]);
  assert.deepEqual(d.targets[0], { on: true, colorOp: gl.FUNC_SUBTRACT, alphaOp: gl.FUNC_ADD, srcColor: gl.SRC_ALPHA, dstColor: gl.ONE_MINUS_SRC_ALPHA,
    srcAlpha: gl.ONE, dstAlpha: gl.CONSTANT_COLOR, mask: 5 });
  assert.deepEqual([d.blendColor, d.viewport, d.scissor, d.depthRange], [[0.25, 0.5, 0.75, 1], [1, 2, 8, 4], [2, 3, 4, 5], [0.25, 0.75]]);
  assert.deepEqual(d.stencil[1], { func: gl.EQUAL, ref: 9, read: 0x0f, fail: gl.INVERT, zfail: gl.INCR, pass: gl.REPLACE, write: 0x3c });
  assert.deepEqual([d.stencil[0].func, d.stencil[0].ref, d.stencil[0].pass], [gl.ALWAYS, 9, gl.KEEP]);
  assert.equal(s.rhi.diag.errors, 0);
});

test("a pass starts from WebGPU's defaults, and a clear is not limited by what was left behind", async () => {
  const s = await setup({ pipeline: { targets: [{ format: 'rgba8unorm', writeMask: 2 }], ...depthState({ depthWriteEnabled: false, stencilWriteMask: 1,
    stencilFront: { passOp: 'replace' } }) } });
  const { gl } = s;
  const plain = s.kit.pipeline('plain', s.module, { buffers: floats(2), ...depthState() });
  await s.built();
  const desc = depthPass(s.kit, s.out.view);
  s.run((pass) => {
    pass.setViewport(0, 0, 2, 2, 0.5, 0.5);
    pass.setScissorRect(0, 0, 2, 2);
    pass.setBlendConstant([1, 1, 1, 1]);
    pass.setStencilReference(3);
    s.ready(pass);
    pass.draw(3);
  }, desc);
  s.fake.model.clears.length = 0;
  s.run((pass) => { s.ready(pass, plain); pass.draw(3); }, desc);
  assert.deepEqual(s.fake.model.clears.map((c) => [c.name, c.buffer, c.i, c.values.slice(0, 1), c.scissor, c.mask, c.depthMask, c.stencilMask]), [
    ['clearBufferfv', gl.COLOR, 0, [0], false, 15, true, [255, 255]],
    ['clearBufferfv', gl.DEPTH, 0, [0.25], false, 15, true, [255, 255]],
    ['clearBufferiv', gl.STENCIL, 0, [7], false, 15, true, [255, 255]],
  ]);
  const d = s.draws.at(-1);
  assert.deepEqual([d.viewport, d.depthRange, d.blendColor, d.stencil[0].ref], [[0, 0, 16, 16], [0, 1], [0, 0, 0, 0], 3], 'the reference stays until a draw needs it');
  assert.ok(!d.caps.includes(gl.SCISSOR_TEST) && !d.caps.includes(gl.STENCIL_TEST));
});

test('integer targets are cleared as integers, and a loaded attachment is not cleared', async () => {
  const s = await setup();
  const ids = s.kit.target('ids', 16, 16, 'r32uint');
  s.run(null, clearPass('pass', ids.view, [4000000001, 0, 0, 0]));
  s.run(null, loadPass('pass', s.out.view));
  assert.deepEqual(s.fake.model.clears.map((c) => [c.name, c.values]), [['clearBufferuiv', [4000000001, 0, 0, 0]]]);
});

test('nothing runs before submit, and a write made after recording is there when the draw runs', async () => {
  const s = await setup();
  s.fake.clear();
  const encoder = s.rhi.createCommandEncoder('frame');
  const pass = encoder.beginRenderPass(clearPass('pass', s.out.view));
  s.ready(pass);
  pass.draw(3);
  pass.end();
  encoder.finish();
  assert.deepEqual(s.fake.calls, []);
  s.rhi.queue.writeBuffer(s.vertices, 0, new Float32Array([5]));
  s.rhi.queue.submit([encoder]);
  const order = s.fake.calls.map((c) => c[0]).filter((n) => n === 'bufferSubData' || n === 'drawArraysInstanced');
  assert.deepEqual(order, ['bufferSubData', 'drawArraysInstanced']);
});

const uniformLayout = (kit) => kit.layout('u', [{ binding: 0, visibility: S.VERTEX, buffer: { minBindingSize: 16, hasDynamicOffset: true } },
  { binding: 1, visibility: S.VERTEX, buffer: { minBindingSize: 16 } }]);

test('what a command was given is copied when it is recorded', async () => {
  const s = await setup();
  const layout = uniformLayout(s.kit);
  const module = s.kit.shader('u', { ...BODY, blocks: { A: [0, 0], B: [0, 1] } });
  const pipeline = s.kit.pipeline('u', module, { buffers: floats(2), groups: [layout] });
  const buffer = s.kit.buffer('u', B.UNIFORM, new Float32Array(256));
  const group = s.kit.group('g', layout, [{ buffer, size: 16 }, { buffer, offset: 768, size: 32 }]);
  await s.built();
  const offsets = new Uint32Array([256, 512]), color = [0.5, 0, 0, 1];
  const desc = clearPass('pass', s.out.view, color);
  const encoder = s.rhi.createCommandEncoder('frame');
  const pass = encoder.beginRenderPass(desc);
  s.ready(pass, pipeline);
  pass.setBindGroup(0, group, offsets, 1, 1);
  pass.draw(3);
  pass.setBindGroup(0, group, offsets, 0, 1);
  pass.draw(3);
  pass.end();
  offsets.fill(0);
  color[0] = 1;
  desc.colorAttachments[0].loadOp = 'load';
  s.rhi.queue.submit([encoder.finish()]);
  assert.deepEqual(s.draws.map((d) => d.points.map((p) => [p.offset, p.size])), [[[512, 16], [768, 32]], [[256, 16], [768, 32]]]);
  assert.deepEqual(s.fake.model.clears.map((c) => c.values), [[0.5, 0, 0, 1]]);
});

test("textures and samplers reach their units, with the view's levels and a plain sampler where there is none", async () => {
  const s = await setup();
  const { gl, kit } = s;
  const layout = kit.layout('t', [{ binding: 0, visibility: S.FRAGMENT, texture: {} }, { binding: 1, visibility: S.FRAGMENT, sampler: {} }]);
  const module = kit.shader('t', { ...BODY, textures: { a: { texture: [0, 0], sampler: [0, 1] }, b: { texture: [0, 0], sampler: null } } });
  const pipeline = kit.pipeline('t', module, { buffers: floats(2), groups: [layout] });
  const texture = s.rhi.createTexture({ label: 'mips', size: [8, 8], format: 'rgba8unorm', mipLevelCount: 4, usage: T.TEXTURE_BINDING });
  const sampler = s.rhi.createSampler({ label: 'mine', magFilter: 'linear' });
  const one = kit.group('one', layout, [texture.createView({ baseMipLevel: 1, mipLevelCount: 2 }), sampler]);
  const all = kit.group('all', layout, [texture.createView(), sampler]);
  await s.built();
  const seen = [];
  const draw = (group) => {
    s.run((pass) => { s.ready(pass, pipeline); pass.setBindGroup(0, group); pass.draw(3); });
    const d = s.draws.at(-1), parameters = texture.record.native.texture.parameters;
    assert.deepEqual(d.textures.filter(([at]) => at.endsWith(`,${gl.TEXTURE_2D}`) && /^[01],/.test(at)).map(([, id]) => id), [texture.record.native.texture.id, texture.record.native.texture.id]);
    assert.equal(d.samplers[0][1], sampler.record.native.id);
    assert.notEqual(d.samplers[1][1], sampler.record.native.id);
    seen.push([parameters.get(gl.TEXTURE_BASE_LEVEL), parameters.get(gl.TEXTURE_MAX_LEVEL)]);
  };
  draw(one);
  draw(all);
  s.fake.clear();
  draw(all);
  assert.deepEqual(seen, [[1, 2], [0, 3], [0, 3]]);
  assert.equal(s.fake.named('texParameteri').length + s.fake.named('bindTexture').filter((c) => c[2] === texture.record.native.texture).length, 0, 'what is so is left alone');
  assert.equal(s.rhi.diag.errors, 0);
});

test('attribute pointers move only when the start of a draw moves', async () => {
  const buffers = [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] },
    { arrayStride: 12, stepMode: 'instance', attributes: [{ format: 'uint32', offset: 4, shaderLocation: 1 }, { format: 'unorm8x4', offset: 8, shaderLocation: 2 }] }];
  const s = await setup({ buffers });
  const { gl } = s;
  const first = s.rhi.createShaderModule({ label: 'first', wgsl: 'w', glsl: { vertex: 'void main() {}', fragment: 'void main() {}' },
    gl: { blocks: {}, textures: {}, firstInstance: 'base' } });
  const pipeline = s.kit.pipeline('i', first, { buffers });
  const instances = s.kit.vertices('instances', new Array(30).fill(0));
  const indices = s.kit.buffer('indices', B.INDEX, new Uint16Array(16), { indexFormat: 'uint16' });
  await s.built();
  const pointers = () => s.fake.calls.filter((c) => /vertexAttribI?Pointer/.test(c[0])).map((c) => [c[1], c.at(-1)]);
  const record = (draw) => {
    s.fake.clear();
    s.run((pass) => {
      pass.setPipeline(pipeline);
      pass.setVertexBuffer(0, s.vertices, 16);
      pass.setVertexBuffer(1, instances);
      pass.setIndexBuffer(indices, 'uint16', 4);
      draw(pass);
    });
    return pointers();
  };
  assert.deepEqual(record((pass) => pass.drawIndexed(2, 3, 1)), [[0, 16], [1, 4], [2, 8]]);
  const d = s.draws.at(-1);
  assert.deepEqual(d.args, [gl.TRIANGLES, 2, gl.UNSIGNED_SHORT, 4 + 2, 3]);
  assert.equal(d.element, indices.record.native.id);
  assert.deepEqual(d.attributes.map((a) => [a.enabled, a.divisor, a.size, a.type, a.normalized, a.stride, a.integer]),
    [[true, 0, 2, gl.FLOAT, false, 8, false], [true, 1, 1, gl.UNSIGNED_INT, false, 12, true], [true, 1, 4, gl.UNSIGNED_BYTE, true, 12, false]]);
  assert.deepEqual(record((pass) => pass.drawIndexed(2)), [], 'the same start');
  assert.deepEqual(record((pass) => pass.drawIndexed(2, 1, 0, 5)), [[0, 16 + 40]], 'a base vertex moves what steps by vertex');
  assert.deepEqual(record((pass) => pass.drawIndexed(2, 1, 0, 5, 2)), [[1, 24 + 4], [2, 24 + 8]], 'a first instance what steps by instance');
  assert.deepEqual(s.fake.named('uniform1ui').map((c) => c[2]), [2]);
  record((pass) => pass.drawIndexed(2, 1, 0, 5, 2));
  assert.deepEqual(s.fake.named('uniform1ui'), [], 'the program holds it already');
  record((pass) => pass.draw(3, 1, 0, 0));
  assert.deepEqual(s.fake.named('uniform1ui').map((c) => c[2]), [0]);
  assert.equal(s.draws.at(-1).element, null, 'a draw without indices has an array without them');
});

test('a dropped combination is gone and leaves no map behind', () => {
  const freed = [];
  const cache = createIdCache((value) => freed.push(value));
  cache.add([1, 10, 11], 3, 'a', [10, 11]);
  cache.add([1, 10, 12], 3, 'b', [10, 12]);
  cache.add([2, 12], 2, 'c', [12]);
  assert.deepEqual([cache.get([1, 10, 11], 3), cache.get([1, 10, 13], 3), cache.get([3, 10], 2), cache.size], ['a', undefined, undefined, 3]);
  cache.drop(11);
  assert.deepEqual([cache.get([1, 10, 11], 3), cache.get([1, 10, 12], 3), freed, cache.size, cache.roots], [undefined, 'b', ['a'], 2, 2]);
  cache.drop(10);
  cache.drop(12);
  cache.drop(12);
  assert.deepEqual([freed, cache.size, cache.roots], [['a', 'b', 'c'], 0, 0]);
});

test('vertex arrays and framebuffers are made once and go with what they were made of', async () => {
  const s = await setup();
  const made = (name) => s.fake.named(name).length;
  const indices = s.kit.buffer('indices', B.INDEX, new Uint16Array([0, 1, 2, 0]), { indexFormat: 'uint16' });
  const frame = () => s.run((pass) => { s.ready(pass); pass.draw(3); pass.setIndexBuffer(indices, 'uint16'); pass.drawIndexed(3); });
  s.fake.clear();
  frame();
  frame();
  assert.deepEqual([made('createVertexArray'), made('createFramebuffer')], [2, 1]);
  const before = s.fake.live();
  s.vertices.destroy();
  assert.equal(s.fake.live(), before - 3, 'both vertex arrays and the buffer');
  s.out.texture.destroy();
  assert.equal(s.fake.live(), before - 5, 'the framebuffer and the texture');
  assert.equal(made('deleteVertexArray'), 2);
  // Made and freed a thousand times, nothing grows.
  const start = s.fake.live();
  for (let i = 0; i < 1000; i++) {
    const out = s.rhi.createTexture({ label: 'o', size: [16, 16], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT });
    const vertices = s.rhi.createBuffer({ label: 'v', size: 64, usage: B.VERTEX });
    s.run((pass) => { pass.setPipeline(s.pipeline); pass.setVertexBuffer(0, vertices); pass.draw(3); }, clearPass('pass', out.createView()));
    if (i % 2) { out.destroy(); vertices.destroy(); } else { vertices.destroy(); out.destroy(); }
  }
  assert.equal(s.fake.live(), start);
  assert.equal(s.rhi.diag.errors, 0);
});

test("an index upload after a draw leaves the vertex array's indices alone", async () => {
  const s = await setup();
  const make = (label) => s.kit.buffer(label, B.INDEX, new Uint16Array([0, 1, 2, 0]), { indexFormat: 'uint16' });
  const used = make('used'), other = make('other');
  s.run((pass) => { s.ready(pass); pass.setIndexBuffer(used, 'uint16'); pass.drawIndexed(3); });
  s.rhi.queue.writeBuffer(other, 0, new Uint16Array([2, 1]));
  s.run((pass) => { s.ready(pass); pass.setIndexBuffer(used, 'uint16'); pass.drawIndexed(3); });
  assert.deepEqual(s.draws.map((d) => d.element), [used.record.native.id, used.record.native.id]);
});

test('attachments name their level and layer, a cube its face, and depth with stencil its own point', async () => {
  const s = await setup();
  const { gl } = s;
  const make = (more) => s.rhi.createTexture({ label: 'a', size: [32, 32], format: 'rgba8unorm', mipLevelCount: 3, usage: T.RENDER_ATTACHMENT, ...more });
  const plain = make({}), array = make({ size: [32, 32, 3] }), cube = make({ size: [32, 32, 6], textureBindingViewDimension: 'cube' });
  const at = (texture, baseMipLevel, baseArrayLayer) => texture.createView({ dimension: '2d', baseMipLevel, mipLevelCount: 1, baseArrayLayer, arrayLayerCount: 1 });
  const attached = () => s.fake.model.state.drawFramebuffer.attached;
  s.run(null, loadPass('pass', at(plain, 1, 0)));
  assert.deepEqual([...attached()], [[gl.COLOR_ATTACHMENT0, { texture: plain.record.native.texture, face: gl.TEXTURE_2D, level: 1 }]]);
  s.run(null, loadPass('pass', at(array, 2, 1)));
  assert.deepEqual([...attached()], [[gl.COLOR_ATTACHMENT0, { texture: array.record.native.texture, level: 2, layer: 1 }]]);
  s.run(null, loadPass('pass', at(cube, 0, 4)));
  assert.deepEqual([...attached()], [[gl.COLOR_ATTACHMENT0, { texture: cube.record.native.texture, face: gl.TEXTURE_CUBE_MAP_POSITIVE_X + 4, level: 0 }]]);
  const second = s.kit.target('second', 16, 16), desc = depthPass(s.kit, s.out.view);
  desc.colorAttachments.push({ view: second.view, loadOp: 'load', storeOp: 'store' });
  s.run(null, desc);
  assert.deepEqual([...attached().keys()], [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT0 + 1, gl.DEPTH_STENCIL_ATTACHMENT]);
  assert.deepEqual(s.fake.model.state.drawFramebuffer.drawBuffers, [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT0 + 1]);
  const depth = s.kit.target('plain depth', 16, 16, 'depth32float');
  s.run(null, { label: 'pass', depthStencilAttachment: { view: depth.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 } });
  assert.deepEqual([[...attached().keys()], s.fake.model.state.drawFramebuffer.drawBuffers], [[gl.DEPTH_ATTACHMENT], [gl.NONE]]);
});

test('a multisampled pass is resolved by a blit, and what is discarded is invalidated', async () => {
  const s = await setup();
  const { gl } = s;
  const many = s.rhi.createTexture({ label: 'many', size: [16, 16], format: 'rgba8unorm', sampleCount: 4, usage: T.RENDER_ATTACHMENT });
  const view = many.createView();
  s.fake.clear();
  s.run((pass) => pass.setScissorRect(0, 0, 1, 1), { label: 'pass', colorAttachments: [{ view, resolveTarget: s.out.view, loadOp: 'clear', storeOp: 'discard' }] });
  assert.deepEqual(s.fake.named('blitFramebuffer').map((c) => c.slice(1)), [[0, 0, 16, 16, 0, 0, 16, 16, gl.COLOR_BUFFER_BIT, gl.NEAREST]]);
  assert.ok(!s.fake.model.state.caps.has(gl.SCISSOR_TEST), 'a blit obeys the scissor');
  const { readFramebuffer, drawFramebuffer } = s.fake.model.state;
  assert.equal(readFramebuffer.attached.get(gl.COLOR_ATTACHMENT0).texture, undefined);
  assert.ok(readFramebuffer.attached.get(gl.COLOR_ATTACHMENT0).renderbuffer);
  assert.ok(drawFramebuffer);
  assert.deepEqual(s.fake.named('invalidateFramebuffer').map((c) => c[2]), [[gl.COLOR_ATTACHMENT0]]);
  const desc = depthPass(s.kit, s.out.view, { depthStoreOp: 'discard', stencilStoreOp: 'discard' });
  s.fake.clear();
  s.run(null, desc);
  Object.assign(desc.depthStencilAttachment, { stencilStoreOp: 'store' });
  s.run(null, desc);
  assert.deepEqual(s.fake.named('invalidateFramebuffer').map((c) => c[2]), [[gl.DEPTH_STENCIL_ATTACHMENT], [gl.DEPTH_ATTACHMENT]]);
});

test('the surface is a texture, drawn upside down onto the canvas by a draw when a submit drew into it', async () => {
  const s = await setup({ readableSurface: true });
  const { gl, fake } = s;
  const show = () => s.run(null, clearPass('pass', s.rhi.surface.getCurrentTexture().createView()));
  s.fake.clear();
  s.run(null);
  assert.equal(s.draws.length, 0, 'a submit that leaves the surface alone presents nothing');
  show();
  assert.deepEqual(s.draws.map((d) => [d.name, d.framebuffer, d.args, d.viewport]), [['drawArrays', null, [gl.TRIANGLES, 0, 3], [0, 0, 16, 16]]]);
  assert.equal(fake.named('blitFramebuffer').length, 0);
  const sources = fake.named('shaderSource').map((c) => c[2]);
  assert.ok(sources.some((source) => source.includes('textureSize(s, 0).y - 1 - int(gl_FragCoord.y)')));
  const texture = s.draws[0].textures.find(([at]) => at === `0,${gl.TEXTURE_2D}`)[1];
  const live = fake.live();
  show();
  assert.equal(fake.live(), live, 'made once');
  fake.clear();
  s.rhi.surface.resize(8, 4);
  show();
  assert.deepEqual(fake.named('texStorage2D').map((c) => c.slice(4)), [[8, 4]]);
  assert.equal(fake.live(), live, 'the old texture and its framebuffer are gone');
  assert.notEqual(s.draws.at(-1).textures.find(([at]) => at === `0,${gl.TEXTURE_2D}`)[1], texture);
  assert.deepEqual(s.draws.at(-1).viewport, [0, 0, 8, 4]);
  assert.equal(s.rhi.diag.errors, 0);
});

test('what is already so is not set again', async () => {
  const s = await setup({ pipeline: depthState() });
  const desc = depthPass(s.kit, s.out.view);
  s.run((pass) => { s.ready(pass); pass.draw(3); s.fake.clear(); pass.draw(3); pass.setPipeline(s.pipeline); pass.setVertexBuffer(0, s.vertices); pass.draw(3); }, desc);
  s.fake.clear();
  const encoder = s.rhi.createCommandEncoder('frame');
  const pass = encoder.beginRenderPass(desc);
  s.ready(pass);
  pass.draw(3);
  pass.draw(3);
  pass.end();
  s.rhi.queue.submit([encoder.finish()]);
  const calls = s.fake.calls.map((c) => c[0]).filter((n) => !/^(get|isEnabled|isContextLost|activeTexture)/.test(n));
  assert.deepEqual(calls, ['clearBufferfv', 'clearBufferfv', 'clearBufferiv', 'drawArraysInstanced', 'drawArraysInstanced']);
});

test('the state cache is compared with the driver after every submit, and a difference is reported', async () => {
  for (const [what, spoil] of [['the depth mask', (gl) => gl.depthMask(false)], ['the front face', (gl) => gl.frontFace(gl.CCW)],
    ['the program', (gl) => gl.useProgram(gl.createProgram())], ['the viewport', (gl) => gl.viewport(1, 1, 1, 1)],
    ['the colour mask', (gl) => gl.colorMask(false, false, false, false)], ['stencil of face 1', (gl) => gl.stencilMaskSeparate(gl.BACK, 3)],
    ['the colour mask of target 2', (gl) => gl.getExtension('OES_draw_buffers_indexed').colorMaskiOES(2, false, true, true, true)],
    ['the destination colour factor of target 1', (gl) => gl.getExtension('OES_draw_buffers_indexed').blendFuncSeparateiOES(1, gl.ONE, gl.ONE, gl.ONE, gl.ZERO)],
    ['texture 0 of unit 5', (gl) => { gl.activeTexture(gl.TEXTURE0 + 5); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.activeTexture(gl.TEXTURE0); }]]) {
    const s = await setup();
    s.run((pass) => { s.ready(pass); pass.draw(3); });
    assert.equal(s.rhi.diag.errors, 0, what);
    spoil(s.gl);
    const encoder = s.rhi.createCommandEncoder('frame');
    s.rhi.queue.submit([encoder.finish()]);
    const found = s.rhi.diag.entries().filter((e) => e.code === 'state-cache').map((e) => e.message);
    assert.ok(found.some((m) => m.startsWith(what)), `${what}: ${found}`);
  }
});

test('targets that differ are blended and masked one by one', async () => {
  const add = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } };
  const targets = [{ format: 'rgba8unorm', blend: add }, { format: 'rgba8unorm', writeMask: 8 }];
  const s = await setup({ pipeline: { targets } });
  const { gl } = s;
  const second = s.kit.target('second', 16, 16);
  const desc = clearPass('pass', s.out.view);
  desc.colorAttachments.push({ view: second.view, loadOp: 'load', storeOp: 'store' });
  s.run((pass) => { s.ready(pass); pass.draw(3); }, desc);
  assert.deepEqual(s.draws[0].targets.slice(0, 2).map((t) => [t.on, t.dstColor, t.mask]), [[true, gl.ONE, 15], [false, gl.ZERO, 8]]);
  const shared = s.kit.pipeline('shared', s.module, { buffers: floats(2), targets: [targets[0], targets[0]] });
  await s.built();
  s.run((pass) => { s.ready(pass, shared); pass.draw(3); }, desc);
  assert.deepEqual(s.draws[0].targets.slice(0, 2).map((t) => [t.on, t.dstColor, t.mask]), [[true, gl.ONE, 15], [true, gl.ONE, 15]]);
  assert.equal(s.rhi.diag.errors, 0);
});

test("a read is made when asked for, fetched after its fence, and packed into the texture's own bytes", async () => {
  const waits = [];
  const s = await setup({ timers: { setTimeout: (fn, ms) => { waits.push(ms); queueMicrotask(fn); } } });
  const { gl, fake } = s;
  waits.length = 0;   // the compiler's steps run on the same timers
  const make = (format, more = {}) => s.rhi.createTexture({ label: format, size: [2, 1], format, usage: T.COPY_SRC | T.RENDER_ATTACHMENT, ...more });
  fake.model.source.value = (i) => i + 1;
  fake.model.waits.push(gl.TIMEOUT_EXPIRED, gl.TIMEOUT_EXPIRED);
  const live = fake.live();
  const texture = make('rgba8unorm');
  fake.clear();
  const pending = s.rhi.readTexture(texture);
  assert.equal(fake.named('readPixels').length, 1, 'copied at once');
  assert.deepEqual([...(await pending).data], [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(waits, [0, 1, 1]);
  texture.destroy();
  const read = async (format, values, options) => {
    const t = make(format);
    fake.model.source.value = (i) => values[i % values.length];
    const got = await s.rhi.readTexture(t, options);
    t.destroy();
    return got.data;
  };
  assert.deepEqual([...await read('rg8unorm', [9, 8, 7, 6])], [9, 8, 9, 8]);
  const halves = new Uint16Array((await read('rg16float', [1, -2, 0, 0, 2 ** -24, 65504, 0, 0])).buffer);
  assert.deepEqual([...halves], [0x3c00, 0xc000, 0x0001, 0x7bff]);
  assert.deepEqual([...new Uint16Array((await read('r16float', [Infinity, 0, 0, 0, 0.5, 0, 0, 0])).buffer)], [0x7c00, 0x3800]);
  assert.deepEqual([...new Float32Array((await read('r32float', [2.5, 9, 9, 9])).buffer)], [2.5, 2.5]);
  assert.deepEqual([...new Uint32Array((await read('r32uint', [70000, 9, 9, 9])).buffer)], [70000, 70000]);
  assert.deepEqual([...await read('rgba8uint', [1, 2, 3, 250])], [1, 2, 3, 250, 1, 2, 3, 250]);
  assert.deepEqual([...new Uint16Array((await read('r16uint', [515, 9, 9, 9])).buffer)], [515, 515]);
  assert.deepEqual([...new Uint32Array((await read('rg11b10ufloat', [1, 0.5, 2, 1])).buffer)], [(15 << 6) | ((14 << 6) << 11) | (((16 << 5)) << 22), (15 << 6) | ((14 << 6) << 11) | (((16 << 5)) << 22)].map((v) => v >>> 0));
  assert.deepEqual([...new Uint32Array((await read('rgb10a2unorm', [0xc0100401, 7])).buffer)], [0xc0100401, 7]);
  assert.equal(fake.live(), live, 'every buffer, fence and framebuffer of a read is freed');
  assert.equal(s.rhi.diag.errors, 0);
});

test('depth is copied aside and drawn into a float texture to be read', async () => {
  const s = await setup();
  const { gl, fake } = s;
  const depth = s.rhi.createTexture({ label: 'd', size: [4, 4, 2], format: 'depth32float', usage: T.COPY_SRC | T.RENDER_ATTACHMENT });
  fake.model.source.value = (i) => (i % 4 === 0 ? i / 16 : 9);
  s.run((pass) => { pass.setScissorRect(0, 0, 1, 1); });
  const live = fake.live();
  fake.clear();
  const got = await s.rhi.readTexture(depth, { origin: [1, 2, 0], size: [2, 2, 2] });
  assert.deepEqual([...new Float32Array(got.data.buffer)], [0, 0.25, 0.5, 0.75, 0, 0.25, 0.5, 0.75]);
  assert.deepEqual(fake.named('blitFramebuffer').map((c) => c.slice(1, 10)), Array(2).fill([1, 2, 3, 4, 0, 0, 2, 2, gl.DEPTH_BUFFER_BIT]));
  assert.deepEqual(fake.named('framebufferTextureLayer').map((c) => c.at(-1)), [0, 1]);
  assert.deepEqual(fake.named('readPixels').map((c) => c.slice(1, 5)), Array(2).fill([0, 0, 2, 2]));
  assert.equal(s.draws.length, 2);
  assert.equal(fake.live(), live + 3, 'the program, its vertex array and the plain sampler are kept');
  const whole = s.rhi.createTexture({ label: 'd16', size: [1, 1], format: 'depth16unorm', usage: T.COPY_SRC | T.RENDER_ATTACHMENT });
  fake.model.source.value = () => 0.5;
  assert.deepEqual([...new Uint16Array((await s.rhi.readTexture(whole)).data.buffer)], [32768]);
  assert.equal(s.rhi.diag.errors, 0);
});

test('a read across a lost context says so, and a failed fence is a failed read', async () => {
  const s = await setup();
  const { gl, fake } = s;
  fake.model.waits.push(gl.WAIT_FAILED);
  await assert.rejects(s.rhi.readTexture(s.out.texture), (e) => e.code === 'read' && e.label === 'out');
  const pending = s.rhi.readTexture(s.out.texture);
  const buffer = s.rhi.createBuffer({ label: 'b', size: 16, usage: B.COPY_SRC });
  const other = s.rhi.readBuffer(buffer);
  fake.lose();
  await assert.rejects(pending, (e) => e.code === 'lost');
  await assert.rejects(other, (e) => e.code === 'lost');
});

test('a buffer is read through a copy, an index buffer through one of its own kind', async () => {
  const s = await setup();
  const { gl, fake } = s;
  for (const [usage, more] of [[B.VERTEX, {}], [B.INDEX, { indexFormat: 'uint16' }]]) {
    const buffer = s.rhi.createBuffer({ label: 'b', size: 16, usage: usage | B.COPY_SRC | B.COPY_DST, ...more });
    s.rhi.queue.writeBuffer(buffer, 4, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8));
    s.run((pass) => { s.ready(pass); pass.draw(3); });
    const live = fake.live();
    fake.clear();
    const pending = s.rhi.readBuffer(buffer, 8, 4);
    assert.equal(fake.named('bindBuffer').some((c) => c[1] === gl.ELEMENT_ARRAY_BUFFER), usage === B.INDEX);
    assert.equal(fake.named('bufferData')[0][3], usage === B.INDEX ? gl.STATIC_DRAW : gl.STREAM_READ);
    s.rhi.queue.writeBuffer(buffer, 8, Uint8Array.of(0, 0, 0, 0));
    assert.deepEqual([...await pending], [5, 6, 7, 8]);
    assert.equal(fake.live(), live);
    assert.deepEqual(s.draws.at(-1).element, null);
  }
  assert.equal(s.rhi.diag.errors, 0);
});

test('without validation a draw that lacks something, or uses what is gone, draws nothing and throws nothing', async () => {
  const s = await setup({ validate: false });
  const indices = s.kit.buffer('i', B.INDEX, new Uint16Array([0, 1, 2, 0]), { indexFormat: 'uint16' });
  s.run((pass) => pass.draw(3));
  s.run((pass) => { pass.setPipeline(s.pipeline); pass.draw(3); });
  s.run((pass) => { s.ready(pass); pass.drawIndexed(3); });
  const encoder = s.rhi.createCommandEncoder('frame');
  const pass = encoder.beginRenderPass(clearPass('pass', s.out.view));
  s.ready(pass);
  pass.setIndexBuffer(indices, 'uint16');
  pass.drawIndexed(3);
  pass.draw(3);
  pass.end();
  indices.destroy();
  s.vertices.destroy();
  s.rhi.queue.submit([encoder.finish()]);
  assert.equal(s.draws.length, 0);
  const layout = uniformLayout(s.kit), module = s.kit.shader('u', { ...BODY, blocks: { A: [0, 0], B: [0, 1] } });
  const grouped = s.kit.pipeline('u', module, { groups: [layout] });
  await s.built();
  s.run((pass) => { pass.setPipeline(grouped); pass.draw(3); });
  assert.equal(s.draws.length, 0);
});

test('a long command stream grows, is counted, and keeps what was recorded', async () => {
  const s = await setup();
  s.run((pass) => { s.ready(pass); for (let i = 0; i < 500; i++) pass.draw(3, 1, i % 7); });
  assert.equal(s.draws.length, 500);
  assert.deepEqual(s.draws.slice(-3).map((d) => d.args[1]), [497 % 7, 498 % 7, 499 % 7]);
  const grown = s.rhi.stats.streamGrowths;
  assert.ok(grown >= 2, `grew ${grown} times`);
  s.run((pass) => { s.ready(pass); for (let i = 0; i < 500; i++) pass.draw(3); });
  assert.equal(s.rhi.stats.streamGrowths, grown, 'the room is kept');
});

test('dispose leaves no GL object behind', async () => {
  const s = await setup({ readableSurface: true });
  s.run(null, clearPass('pass', s.rhi.surface.getCurrentTexture().createView()));
  const depth = s.rhi.createTexture({ label: 'd', size: [4, 4], format: 'depth32float', usage: T.COPY_SRC | T.RENDER_ATTACHMENT });
  await s.rhi.readTexture(depth);
  s.run((pass) => { s.ready(pass); pass.draw(3); });
  s.rhi.queue.writeTexture({ texture: s.rhi.createTexture({ label: 't', size: [1, 1], format: 'rgba8unorm', usage: T.COPY_DST }) }, new Uint8Array(4), {}, [1, 1]);
  assert.ok(s.fake.live() > 10);
  s.rhi.dispose();
  assert.deepEqual([...s.fake.objects].map((o) => o.kind), []);
});

// The shipped page validates nothing, and a black screen there has to show in the one report that is saved.
const driver = (rhi) => rhi.diag.entries().filter((e) => e.code === 'driver').map((e) => [e.level, e.label, e.message, e.count]);
async function shipped() {
  const { rhi, fake } = await fakeRhi('webgl2', { validate: false });
  const buffer = rhi.createBuffer({ label: 'b', size: 16, usage: B.VERTEX | B.COPY_DST });
  const frames = (n) => { for (let i = 0; i < n; i++) { assert.ok(rhi.beginFrame()); rhi.endFrame(); } };
  const raise = () => { fake.fail('bufferSubData', fake.gl.INVALID_ENUM); rhi.queue.writeBuffer(buffer, 0, new Uint8Array(16)); };
  return { rhi, fake, frames, raise };
}

test('without validate an error of the driver is in the log within a second of frames, and is not asked for every frame', async () => {
  const s = await shipped();
  let asked = 0;
  const real = s.fake.gl.getError;
  s.fake.gl.getError = () => { asked++; return real(); };
  s.raise();
  s.frames(59);
  assert.equal(asked, 0);
  s.frames(1);
  assert.deepEqual(driver(s.rhi), [['error', 'within the last frames', 'GL error 0x500', 1]]);
  s.raise();
  s.frames(60);
  assert.equal(s.rhi.diag.errors, 2);
});

test('without validate the report holds the errors the driver has not been asked for yet', async () => {
  const s = await shipped();
  s.raise();
  const said = s.rhi.describe();
  assert.equal(said.errorCount, 1);
  assert.ok(said.log.some((e) => e.label === 'before the report' && /0x500/.test(e.message)), JSON.stringify(said.log));
  s.raise();
  await s.rhi.drainErrors();
  assert.equal(s.rhi.diag.errors, 2);
});

test('the report lists every extension and every limit the driver has, not only what is used', async () => {
  const { rhi } = await fakeRhi('webgl2', { gl: { extensions: ['EXT_color_buffer_float', 'WEBGL_nobody_asks'], parameters: { MAX_RENDERBUFFER_SIZE: 4321 } } });
  const { supported, features } = rhi.describe();
  assert.deepEqual(supported.features, ['EXT_color_buffer_float', 'WEBGL_nobody_asks']);
  assert.deepEqual(features, ['EXT_color_buffer_float']);
  assert.equal(supported.limits.MAX_RENDERBUFFER_SIZE, 4321);
});

test('on WebGPU the report lists every feature and limit of the adapter', async () => {
  const { rhi } = await fakeRhi('webgpu', { gpu: { features: ['texture-compression-bc', 'nobody-asks'], limits: { maxBindingsPerBindGroup: 4321 } } });
  const { supported, features } = rhi.describe();
  assert.deepEqual(supported.features, ['nobody-asks', 'texture-compression-bc']);
  assert.deepEqual(features, ['texture-compression-bc']);
  assert.equal(supported.limits.maxBindingsPerBindGroup, 4321);
});

// What a readback of a half float target gets from GL is each stored half as a float, and it has to give the same half back.
test('every half float there is comes back from a read as itself', () => {
  const wrong = [];
  for (let h = 0; h < 0x10000; h++) {
    const sign = h & 0x8000 ? -1 : 1, exponent = (h >> 10) & 31, rest = h & 1023;
    const value = sign * (exponent === 31 ? (rest ? NaN : Infinity) : exponent ? (1024 + rest) * 2 ** (exponent - 25) : rest * 2 ** -24);
    const got = half(value);
    // A NaN stays a NaN, whichever.
    if (Number.isNaN(value) ? !((got & 0x7c00) === 0x7c00 && got & 1023) : got !== h) wrong.push([h, got]);
  }
  assert.deepEqual(wrong.slice(0, 8), [], `${wrong.length} wrong`);
});

// Without `validate`, as shipped, a draw that lacks something is not refused: it must then draw nothing, as on WebGPU, and not
// with what the pass before had set.
test('a pass starts with nothing set: no indices, groups or vertices of the pass before it', async () => {
  const s = await setup({ validate: false });
  const layout = s.kit.layout('one', [{ binding: 0, visibility: S.VERTEX, buffer: { minBindingSize: 16, hasDynamicOffset: true } }]);
  const module = s.kit.shader('u', { ...BODY, blocks: { A: [0, 0] } });
  const pipeline = s.kit.pipeline('with a group', module, { groups: [layout], buffers: floats(2) });
  const group = s.kit.group('g', layout, [{ buffer: s.kit.buffer('tint', B.UNIFORM, new Float32Array(4)) }]);
  const indices = s.kit.buffer('i', B.INDEX, new Uint16Array([0, 1, 2, 0]), { indexFormat: 'uint16' });
  await s.built();
  const set = (pass, without) => {
    pass.setPipeline(pipeline);
    if (without !== 'vertices') pass.setVertexBuffer(0, s.vertices);
    if (without !== 'group') pass.setBindGroup(0, group, new Uint32Array([0]));
    if (without !== 'indices') pass.setIndexBuffer(indices, 'uint16');
    pass.drawIndexed(3);
  };
  for (const without of ['indices', 'group', 'vertices']) {
    s.draws.length = 0;
    const encoder = s.rhi.createCommandEncoder('frame');
    for (const lacking of [null, without]) {
      const pass = encoder.beginRenderPass(clearPass('pass', s.out.view));
      set(pass, lacking);
      pass.end();
    }
    s.rhi.queue.submit([encoder.finish()]);
    assert.equal(s.draws.length, 1, `the second pass drew without its ${without}`);
  }
});

// Firefox empties the general uniform binding when a buffer at any numbered point is deleted; the fake does as it does.
test('a uniform buffer that goes leaves the state cache knowing what is bound', async () => {
  const s = await setup();
  const layout = uniformLayout(s.kit), module = s.kit.shader('u', { ...BODY, blocks: { A: [0, 0], B: [0, 1] } });
  const pipeline = s.kit.pipeline('u', module, { buffers: floats(2), groups: [layout] });
  const first = s.rhi.createBuffer({ label: 'first', size: 256, usage: B.UNIFORM }), second = s.kit.buffer('second', B.UNIFORM, new Float32Array(64));
  const group = s.rhi.createBindGroup({ label: 'g', layout, entries: [{ binding: 0, resource: { buffer: first, size: 16 } }, { binding: 1, resource: { buffer: second, size: 16 } }] });
  await s.built();
  s.run((pass) => { s.ready(pass, pipeline); pass.setBindGroup(0, group, new Uint32Array([0])); pass.draw(3); });
  first.destroy();
  s.run();
  assert.deepEqual([s.rhi.diag.errors, s.draws.length], [0, 1], JSON.stringify(s.rhi.diag.entries()));
});
