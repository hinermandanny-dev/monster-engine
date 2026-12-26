// What the WebGPU backend asks of WebGPU, and how its answers reach the report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../src/rhi/types.js';
import { fakeRhi, shader } from './fake/rhi.mjs';
import { fakeGpu, ALL_FEATURES } from './fake/gpu.mjs';
import { fakeGl } from './fake/gl.mjs';

const texture = (rhi, more) => rhi.createTexture({ label: 't', size: [8, 8], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST, ...more });

test('only the features the adapter lists are asked for, and no limits', async () => {
  const all = await fakeRhi('webgpu');
  assert.deepEqual(all.fake.requested(), { label: 'monster-engine', requiredFeatures: ALL_FEATURES });
  assert.equal(all.rhi.caps.timestamps, true);
  const few = await fakeRhi('webgpu', { gpu: { features: ['texture-compression-etc2', 'something-new'] } });
  assert.deepEqual(few.fake.requested().requiredFeatures, ['texture-compression-etc2']);
  assert.deepEqual([few.rhi.caps.timestamps, few.rhi.caps.float32Filter, few.rhi.caps.compute], [false, false, true]);
  assert.ok(few.rhi.formats.has('eac-r11unorm') && !few.rhi.formats.has('bc1-rgba-unorm') && !few.rhi.formats.has('depth32float-stencil8'));
  assert.equal(few.rhi.formats.get('rg11b10ufloat').renderable, false);
  assert.equal(all.rhi.formats.get('rg11b10ufloat').renderable, true);
});

test('descriptors arrive with natives in place of the wrappers', async () => {
  const { rhi, fake } = await fakeRhi('webgpu');
  const b = rhi.createBuffer({ label: 'u', size: 512, usage: B.UNIFORM | B.COPY_DST });
  const t = texture(rhi, { size: [8, 8, 2], mipLevelCount: 2 }), s = rhi.createSampler({ label: 's' });
  const layout = rhi.createBindGroupLayout({ label: 'l', entries: [
    { binding: 0, visibility: S.VERTEX, buffer: { minBindingSize: 16 } }, { binding: 1, visibility: S.FRAGMENT, texture: { viewDimension: '2d-array' } },
    { binding: 2, visibility: S.FRAGMENT, sampler: {} }] });
  const view = t.createView({ baseMipLevel: 1 });
  rhi.createBindGroup({ label: 'g', layout, entries: [{ binding: 2, resource: s }, { binding: 0, resource: { buffer: b, offset: 256 } }, { binding: 1, resource: view }] });
  const group = fake.named('createBindGroup')[0][1];
  assert.equal(group.layout, layout.record.native);
  assert.deepEqual(group.entries, [{ binding: 0, resource: { buffer: b.record.native, offset: 256, size: 256 } },
    { binding: 1, resource: view.native }, { binding: 2, resource: s.record.native }]);
  assert.deepEqual(fake.named('createView')[0][1], { label: 't', dimension: '2d-array', baseMipLevel: 1, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 2, aspect: 'all' });
  assert.deepEqual(fake.named('createTexture')[0][1], { label: 't', size: [8, 8, 2], format: 'rgba8unorm', dimension: '2d', mipLevelCount: 2, sampleCount: 1, usage: t.usage });

  const module = rhi.createShaderModule(shader());
  const pl = rhi.createPipelineLayout({ label: 'pl', bindGroupLayouts: [layout] });
  rhi.createRenderPipeline({ label: 'p', layout: pl, vertex: { module, buffers: [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }] },
    fragment: { module, targets: [{ format: 'rgba8unorm' }] }, depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' } });
  rhi.createComputePipeline({ label: 'c', layout: pl, compute: { module } });
  const p = fake.named('createRenderPipelineAsync')[0][1], c = fake.named('createComputePipelineAsync')[0][1];
  assert.equal(p.layout, pl.record.native);
  assert.deepEqual([p.vertex.module, p.vertex.entryPoint, p.fragment.module, p.fragment.entryPoint], [module.record.native, 'vs', module.record.native, 'fs']);
  assert.equal(p.vertex.buffers[0].attributes[0].format, 'float32x2');
  assert.equal(p.depthStencil.depthCompare, 'greater');
  assert.deepEqual([c.compute.module, c.compute.entryPoint], [module.record.native, 'cs']);
  assert.deepEqual(await rhi.pipelinesReady(), { ready: 2, failed: 0 });
});

test('a write is forwarded with its layout', async () => {
  const { rhi, fake } = await fakeRhi('webgpu');
  const t = texture(rhi, { mipLevelCount: 2 }), b = rhi.createBuffer({ label: 'b', size: 16, usage: B.VERTEX | B.COPY_DST });
  rhi.queue.writeBuffer(b, 4, new Float32Array([1, 2, 3]), 1, 2);
  assert.deepEqual([...new Float32Array(fake.named('writeBuffer')[0][3].buffer)], [2, 3]);
  rhi.queue.writeTexture({ texture: t, mipLevel: 1, origin: { x: 1, y: 2 } }, new ArrayBuffer(64), { offset: 4, bytesPerRow: 16 }, { width: 2, height: 2 });
  const [, dst, data, layout, size] = fake.named('writeTexture')[0];
  assert.deepEqual([dst, data.length, layout, size], [{ texture: t.record.native, mipLevel: 1, origin: [1, 2, 0], aspect: 'all' }, 64,
    { offset: 4, bytesPerRow: 16, rowsPerImage: 2 }, [2, 2, 1]]);
});

test('the driver\'s errors and shader messages reach the report under the object\'s name', async () => {
  const messages = [{ type: 'error', lineNum: 3, linePos: 7, message: 'unknown name' }, { type: 'info', lineNum: 1, linePos: 1, message: 'note' }];
  const { rhi, fake } = await fakeRhi('webgpu', { gpu: { messages } });
  fake.fail('createTexture', 'out of memory');
  texture(rhi, { label: 'sky' });
  rhi.createShaderModule(shader({ label: 'water' }));
  await rhi.pipelinesReady();
  assert.deepEqual(rhi.diag.entries().map((e) => [e.level, e.code, e.label, e.message]).sort(), [
    ['error', 'driver', 'sky', 'out of memory'], ['error', 'shader', 'water', '3:7 unknown name'], ['warn', 'shader', 'water', '1:1 note']]);
  // Without validation there are no scopes: what the device raises by itself is still caught.
  const quiet = await fakeRhi('webgpu', { validate: false });
  quiet.fake.fail('createTexture', 'too large');
  texture(quiet.rhi);
  assert.deepEqual(quiet.rhi.diag.entries().map((e) => [e.code, e.message]), [['uncaptured', 'too large']]);
});

test('the fakes refuse a destroyed object as the drivers do', async () => {
  const gpu = fakeGpu();
  const device = await (await gpu.gpu.requestAdapter()).requestDevice({ requiredFeatures: [] });
  const errors = [];
  device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
  const b = device.createBuffer({ label: 'b' }), t = device.createTexture({ label: 't' });
  b.destroy();
  t.destroy();
  device.queue.writeBuffer(b, 0, new Uint8Array(4));
  device.createBindGroup({ label: 'g', entries: [{ resource: { buffer: b } }] });
  t.createView({});
  assert.deepEqual(errors, ['b is destroyed', 'b is destroyed', 't is destroyed']);
  assert.equal(gpu.live(), 0);
  const gl = fakeGl();
  const buffer = gl.gl.createBuffer();
  gl.gl.deleteBuffer(buffer);
  gl.gl.bindBuffer(gl.gl.ARRAY_BUFFER, buffer);
  assert.deepEqual([gl.gl.getError(), gl.gl.getError(), gl.live()], [gl.gl.INVALID_OPERATION, gl.gl.NO_ERROR, 0]);
});
