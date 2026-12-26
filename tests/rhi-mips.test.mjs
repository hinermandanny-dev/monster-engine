// Mip generation and drawing into slices, on the fakes: what is refused, which passes are made from which level into which
// layer, what is built ahead and what goes with its texture. That the texels are right is the conformance suite's to show.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TextureUsage as T } from '../src/rhi/types.js';
import { fakeRhi, KINDS } from './fake/rhi.mjs';

const USAGE = T.TEXTURE_BINDING | T.RENDER_ATTACHMENT;
const mipped = (rhi, label, more = {}) => rhi.createTexture({ label, size: [8, 4], format: 'rgba8unorm', mipLevelCount: 4, usage: USAGE, mipmaps: true, ...more });
const code = (want) => (e) => e.name === 'RhiError' && e.code === want;
function generate(rhi, ...textures) {
  const encoder = rhi.createCommandEncoder('mips');
  for (const texture of textures) encoder.generateMipmaps(texture);
  rhi.queue.submit([encoder.finish()]);
}

for (const kind of KINDS) {
  test(`mipmaps are refused where no level could be made, in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    for (const format of ['depth32float', 'r32uint', 'bc7-rgba-unorm']) {
      assert.throws(() => mipped(rhi, format, { format, size: [8, 8], usage: T.TEXTURE_BINDING | T.COPY_DST }), code('mipmap-format'), format);
    }
    assert.throws(() => mipped(rhi, 'sampled only', { usage: T.TEXTURE_BINDING | T.COPY_DST }), code('usage'));
    assert.throws(() => mipped(rhi, 'drawn only', { usage: T.RENDER_ATTACHMENT }), code('usage'));
    assert.equal(rhi.report().count, 0);
  });

  test(`generateMipmaps takes only a texture made for it, between passes, with its pipeline built, in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    const texture = mipped(rhi, 'ground'), plain = mipped(rhi, 'plain', { mipmaps: false });
    const encoder = rhi.createCommandEncoder('frame');
    assert.throws(() => encoder.generateMipmaps(texture), code('pipeline-pending'), 'the pipeline is still compiling');
    await rhi.pipelinesReady();
    assert.throws(() => encoder.generateMipmaps(plain), code('mipmaps'));
    assert.throws(() => encoder.generateMipmaps(), code('mipmaps'));
    const other = await fakeRhi(kind);
    const foreign = mipped(other.rhi, 'foreign');
    assert.throws(() => encoder.generateMipmaps(foreign), code('mipmaps'));
    encoder.beginRenderPass({ label: 'open', colorAttachments: [{ view: plain.createView({ mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store' }] });
    assert.throws(() => encoder.generateMipmaps(texture), code('encoder-state'));
    texture.destroy();
    assert.throws(() => rhi.createCommandEncoder('late').generateMipmaps(texture), code('mipmaps'), 'destroyed');
  });

  test(`what mipmaps need is built once, counted apart, and a texture's own goes with it, in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    const first = mipped(rhi, 'first');
    await rhi.pipelinesReady();
    const built = rhi.report().internal;
    assert.ok(built >= 4, 'a module, two layouts and a pipeline');
    assert.equal(rhi.report().count, 1);
    const second = mipped(rhi, 'second');
    assert.equal(rhi.report().internal, built, 'another texture of the same kind built something');
    generate(rhi, first, second);
    assert.equal(rhi.report().internal, built + 6, 'a group for each level below the first of each');
    generate(rhi, first, second);
    assert.equal(rhi.report().internal, built + 6, 'a second time made more');
    assert.deepEqual([rhi.report().count, rhi.describe().internalResources], [2, built + 6]);
    first.destroy();
    second.destroy();
    assert.deepEqual([rhi.report().count, rhi.report().internal], [0, built]);
    assert.equal(rhi.diag.errors, 0);
  });

  test(`a caller's sampler and layout equal to the rhi's own are still the caller's, in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    mipped(rhi, 'sky', { size: [8, 8, 6], textureBindingViewDimension: 'cube' }).destroy();
    assert.equal(rhi.report().count, 0);
    rhi.createSampler({ label: 'nearest' });
    rhi.createBindGroupLayout({ label: 'mine', entries: [{ binding: 0, visibility: 2, texture: { sampleType: 'unfilterable-float', viewDimension: 'cube' } },
      { binding: 1, visibility: 2, sampler: { type: 'non-filtering' } }] });
    assert.equal(rhi.report().count, 2, 'a leak of these would not be seen');
  });
}

// Each pass: [level and layer drawn into, level sampled, first vertex].
function passes(fake) {
  const begun = fake.named('beginRenderPass').map((c) => c[1].colorAttachments[0]);
  const bound = fake.named('setBindGroup').map((c) => c[2].desc.entries[0].resource.desc);
  const draws = fake.named('draw').map((c) => c.slice(1));
  return begun.map((a, i) => ({ level: a.view.desc.baseMipLevel, layer: a.depthSlice ?? a.view.desc.baseArrayLayer, sliced: a.depthSlice !== undefined,
    from: [bound[i].baseMipLevel, bound[i].mipLevelCount], draw: draws[i], load: a.loadOp, store: a.storeOp }));
}

test('each level is drawn from the one above it, a pass to a layer, face or slice', async () => {
  const rows = [
    ['2d', [8, 4], 4, {}, [1, 1, 1]],
    ['array', [4, 4, 3], 3, { textureBindingViewDimension: '2d-array' }, [3, 3]],
    ['cube', [4, 4, 6], 3, { textureBindingViewDimension: 'cube' }, [6, 6]],
    ['volume', [8, 8, 8], 4, { dimension: '3d' }, [4, 2, 1]],
  ];
  for (const [name, size, mipLevelCount, more, layers] of rows) {
    const { rhi, fake } = await fakeRhi('webgpu');
    const texture = mipped(rhi, name, { size, mipLevelCount, ...more });
    await rhi.pipelinesReady();
    generate(rhi, texture);
    const want = layers.flatMap((n, l) => Array.from({ length: n }, (_, layer) =>
      ({ level: l + 1, layer, sliced: name === 'volume', from: [l, 1], draw: [3, 1, layer * 3, 0], load: 'clear', store: 'store' })));
    assert.deepEqual(passes(fake), want, name);
    assert.equal(rhi.diag.errors, 0);
  }
});

test('a mipmap pipeline that failed says why, and nothing is skipped in silence', async () => {
  const { rhi, fake } = await fakeRhi('webgpu');
  fake.fail('createRenderPipelineAsync', 'the driver will not');
  const texture = mipped(rhi, 'ground');
  await rhi.pipelinesReady();
  assert.throws(() => generate(rhi, texture), /the driver will not/);
  assert.equal(fake.named('beginRenderPass').length, 0);
});

test('a 3d texture is drawn into one slice at a time, named by depthSlice', async () => {
  const { rhi } = await fakeRhi('webgpu');
  const volume = rhi.createTexture({ label: 'volume', size: [8, 8, 8], dimension: '3d', format: 'rgba8unorm', mipLevelCount: 2, usage: USAGE });
  const flat = rhi.createTexture({ label: 'flat', size: [4, 4], format: 'rgba8unorm', usage: USAGE }).createView();
  const small = volume.createView({ baseMipLevel: 1 });
  const at = (view, depthSlice) => ({ view, depthSlice, loadOp: 'clear', storeOp: 'store' });
  const begin = (...colorAttachments) => rhi.createCommandEncoder('frame').beginRenderPass({ label: 'slices', colorAttachments });
  begin(at(small, 0), at(small, 3));   // level 1 has four slices
  assert.throws(() => begin(at(small, 4)), code('depth-slice'));
  assert.throws(() => begin(at(small)), code('depth-slice'));
  assert.throws(() => begin(at(flat, 0)), code('depth-slice'));
  assert.throws(() => begin(at(small, 2), at(small, 2)), code('attachment-twice'));
  assert.throws(() => volume.createView({ baseMipLevel: 0, mipLevelCount: 2, dimension: '2d' }), code('view-shape'));
});

test('on webgl2 a slice is its own layer of the framebuffer, and each has its own framebuffer', async () => {
  const { rhi, fake } = await fakeRhi('webgl2');
  const volume = rhi.createTexture({ label: 'volume', size: [4, 4, 4], dimension: '3d', format: 'rgba8unorm', usage: USAGE });
  const view = volume.createView();
  const draw = (...slices) => {
    const encoder = rhi.createCommandEncoder('frame');
    for (const depthSlice of slices) encoder.beginRenderPass({ label: 'slice', colorAttachments: [{ view, depthSlice, loadOp: 'clear', storeOp: 'store' }] }).end();
    rhi.queue.submit([encoder.finish()]);
  };
  draw(1, 3);
  assert.deepEqual(fake.named('framebufferTextureLayer').map((c) => c[5]), [1, 3]);
  assert.equal(new Set(fake.model.clears.map((c) => c.framebuffer)).size, 2);
  fake.clear();
  draw(3, 1);
  assert.equal(fake.named('createFramebuffer').length, 0, 'the two are kept');
  assert.equal(rhi.diag.errors, 0);
});

test('on webgl2 a level is sampled through its own range while the next is drawn', async () => {
  const { rhi, fake } = await fakeRhi('webgl2');
  const texture = mipped(rhi, 'ground', { size: [8, 8], mipLevelCount: 4 });
  await rhi.pipelinesReady();
  generate(rhi, texture);
  const { gl } = fake;
  const set = (name) => fake.named('texParameteri').filter((c) => c[2] === gl[name]).map((c) => c[3]);
  assert.deepEqual([set('TEXTURE_BASE_LEVEL'), set('TEXTURE_MAX_LEVEL')], [[0, 1, 2], [0, 1, 2]]);
  assert.equal(rhi.diag.errors, 0);
});

test('checking the state on webgl2 asks for the stencil reference only where there is an answer', async () => {
  const { rhi, fake } = await fakeRhi('webgl2');
  const target = (label, format) => rhi.createTexture({ label, size: [4, 4], format, usage: T.RENDER_ATTACHMENT | T.COPY_SRC | T.COPY_DST });
  const colour = target('colour', 'rgba8unorm'), other = target('other', 'rgba8unorm'), depth = target('depth', 'depth24plus-stencil8');
  const module = rhi.createShaderModule({ label: 'm', wgsl: 'w', glsl: { vertex: 'void main() {}', fragment: 'void main() {}' }, gl: {} });
  const pipeline = rhi.createRenderPipeline({ label: 'p', layout: rhi.createPipelineLayout({ label: 'l', bindGroupLayouts: [] }), vertex: { module },
    fragment: { module, targets: [{ format: 'rgba8unorm' }] },
    depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: false, depthCompare: 'always', stencilFront: { passOp: 'replace' } } });
  await rhi.pipelinesReady();
  const encoder = rhi.createCommandEncoder('frame');
  const pass = encoder.beginRenderPass({ label: 'stencilled', colorAttachments: [{ view: colour.createView(), loadOp: 'clear', storeOp: 'store' }],
    depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0, stencilLoadOp: 'clear', stencilStoreOp: 'store' } });
  pass.setPipeline(pipeline);
  pass.setStencilReference(34);
  pass.draw(3);
  pass.end();
  rhi.queue.submit([encoder.finish()]);
  // The copy leaves a framebuffer with nothing on it bound.
  const copy = rhi.createCommandEncoder('copy');
  copy.copyTextureToTexture({ texture: colour }, { texture: other }, [4, 4]);
  rhi.queue.submit([copy.finish()]);
  assert.deepEqual(rhi.diag.entries(), []);
  assert.equal(fake.gl.getError(), fake.gl.NO_ERROR);
});
