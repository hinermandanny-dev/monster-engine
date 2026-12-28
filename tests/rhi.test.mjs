// The front of the hardware layer, the same over both backends: the portable rules, sharing, lifetimes, reports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRhi } from '../src/rhi/rhi.js';
import { createDiag } from '../src/rhi/diag.js';
import { createLog } from '../src/core/log.js';
import { Rng } from '../src/core/rng.js';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S, LIMITS } from '../src/rhi/types.js';
import { fakeGpu } from './fake/gpu.mjs';
import { fakeGl } from './fake/gl.mjs';
import { fakeRhi, shader, KINDS } from './fake/rhi.mjs';

// Each row: the rule's name, then what breaks it. The error names the object, and is kept for the report.
function refuses(rhi, rows) {
  for (const [code, make] of rows) {
    const before = rhi.diag.errors, count = rhi.report().count;
    assert.throws(make, (e) => e.name === 'RhiError' && e.code === code, `${code}: ${make}`);
    assert.equal(rhi.diag.errors, before + 1, `${code} was not kept`);
    assert.equal(rhi.report().count, count, `${code} left something behind`);
  }
}
const buffer = (rhi, more) => rhi.createBuffer({ label: 'b', size: 256, usage: B.UNIFORM | B.COPY_DST, ...more });
const texture = (rhi, more) => rhi.createTexture({ label: 't', size: [8, 8], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST, ...more });
const uniformEntry = (binding, more = {}) => ({ binding, visibility: S.VERTEX | S.FRAGMENT, buffer: { minBindingSize: 16, ...more } });
const textureEntry = (binding, more = {}) => ({ binding, visibility: S.FRAGMENT, texture: { ...more } });
const samplerEntry = (binding, type) => ({ binding, visibility: S.FRAGMENT, sampler: { type } });
const layout = (rhi, entries) => rhi.createBindGroupLayout({ label: 'bgl', entries });
const pipelineLayout = (rhi, ...groups) => rhi.createPipelineLayout({ label: 'pl', bindGroupLayouts: groups });

function pipelineDesc(rhi, more = {}) {
  const module = rhi.createShaderModule(shader());
  return { label: 'p', layout: pipelineLayout(rhi), vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] }, ...more };
}

for (const kind of KINDS) {
  test(`every buffer rule is refused by its name in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    refuses(rhi, [
      ['label', () => rhi.createBuffer({ size: 16, usage: B.VERTEX })],
      ['unknown-field', () => buffer(rhi, { sise: 16 })],
      ['size', () => buffer(rhi, { size: 18 })],
      ['size', () => buffer(rhi, { size: 0 })],
      ['usage', () => buffer(rhi, { usage: 0 })],
      ['usage', () => buffer(rhi, { usage: B.MAP_READ })],
      ['index-usage', () => buffer(rhi, { usage: B.INDEX | B.VERTEX, indexFormat: 'uint16' })],
      ['index-usage', () => buffer(rhi, { usage: B.INDEX | B.UNIFORM, indexFormat: 'uint16' })],
      ['enum', () => buffer(rhi, { usage: B.INDEX })],
      ['index-format', () => buffer(rhi, { indexFormat: 'uint16' })],
      ['descriptor', () => buffer(rhi, { restore: 'yes' })],
    ]);
  });

  test(`every texture and view rule is refused by its name in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    const color = T.RENDER_ATTACHMENT;
    refuses(rhi, [
      ['format', () => texture(rhi, { format: 'rgb8unorm' })],
      ['size', () => texture(rhi, { size: [4097, 4] })],
      ['size', () => texture(rhi, { size: [8, 8, 257] })],
      ['size', () => texture(rhi, { size: [257, 8], dimension: '3d' })],
      ['view-dimension', () => texture(rhi, { size: [8, 8, 2], textureBindingViewDimension: '2d' })],
      ['view-dimension', () => texture(rhi, { size: [8, 4, 6], textureBindingViewDimension: 'cube' })],
      ['view-dimension', () => texture(rhi, { size: [8, 8, 5], textureBindingViewDimension: 'cube' })],
      ['view-dimension', () => texture(rhi, { textureBindingViewDimension: '3d' })],
      ['mips', () => texture(rhi, { mipLevelCount: 5 })],
      ['compressed-usage', () => texture(rhi, { format: 'bc1-rgba-unorm', usage: color })],
      ['compressed-3d', () => texture(rhi, { format: 'bc7-rgba-unorm', size: [8, 8, 4], dimension: '3d' })],
      ['block-size', () => texture(rhi, { format: 'bc1-rgba-unorm', size: [6, 8] })],
      ['depth-3d', () => texture(rhi, { format: 'depth32float', size: [8, 8, 4], dimension: '3d' })],
      ['not-renderable', () => texture(rhi, { format: 'rgba8snorm', usage: color })],
      ['sample-count', () => texture(rhi, { sampleCount: 2, usage: color })],
      ['msaa-usage', () => texture(rhi, { sampleCount: 4 })],
      ['msaa-shape', () => texture(rhi, { sampleCount: 4, usage: color, mipLevelCount: 2 })],
      ['not-msaa', () => texture(rhi, { sampleCount: 4, usage: color, format: 'rgba32float' })],
      ['not-msaa', () => texture(rhi, { sampleCount: 4, usage: color, format: 'rgba8uint' })],
      ['no-arrays', () => texture(rhi, { format: 'bc5-rg-unorm', size: [8, 8, 2] })],
      ['usage', () => texture(rhi, { usage: 0 })],
      ['usage', () => texture(rhi, { usage: 0x1000 })],
      // WebGL2 has no storage textures at all, and says so first.
      [kind === 'webgpu' ? 'not-storage' : 'unsupported', () => texture(rhi, { format: 'rgba8unorm-srgb', usage: T.STORAGE_BINDING })],
    ]);
    const layers = texture(rhi, { size: [8, 8, 4], mipLevelCount: 3 });
    refuses(rhi, [
      ['view-range', () => layers.createView({ baseMipLevel: 2, mipLevelCount: 2 })],
      ['view-range', () => layers.createView({ dimension: '2d', baseArrayLayer: 4, mipLevelCount: 1 })],
      ['view-shape', () => layers.createView({ baseArrayLayer: 1 })],
      ['view-shape', () => layers.createView({ dimension: '2d' })],
      ['aspect', () => layers.createView({ aspect: 'depth-only' })],
    ]);
    // Narrowed levels are still what a shader samples; one layer of one level is what it draws into.
    assert.equal(layers.createView({ baseMipLevel: 1 }).sampled, true);
    assert.equal(layers.createView({ dimension: '2d', baseArrayLayer: 2, mipLevelCount: 1 }).sampled, false);
    assert.equal(layers.createView(), layers.createView({ dimension: '2d-array' }), 'one view for one shape');
  });

  test(`every sampler, layout and group rule is refused by its name in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    const many = (n, entry) => layout(rhi, Array.from({ length: n }, (_, i) => entry(i)));
    const [u12, t16, s16, d8] = [many(12, (i) => uniformEntry(i)), many(16, (i) => textureEntry(i)), many(16, (i) => samplerEntry(i)),
      many(8, (i) => uniformEntry(i, { hasDynamicOffset: true }))];
    const one = layout(rhi, [uniformEntry(0, { hasDynamicOffset: true })]), t1 = layout(rhi, [textureEntry(0)]), s1 = layout(rhi, [samplerEntry(0)]);
    refuses(rhi, [
      ['lod', () => rhi.createSampler({ label: 's', lodMinClamp: 2, lodMaxClamp: 1 })],
      ['anisotropy', () => rhi.createSampler({ label: 's', maxAnisotropy: 4, magFilter: 'linear', minFilter: 'linear' })],
      // With linear filters, so that nothing but the range refuses.
      ['anisotropy', () => rhi.createSampler({ label: 's', maxAnisotropy: 17, magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' })],
      ['anisotropy', () => rhi.createSampler({ label: 's', maxAnisotropy: 0, magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' })],
      ['binding', () => layout(rhi, [uniformEntry(1000)])],
      ['descriptor', () => layout(rhi, [{ binding: 0, visibility: S.FRAGMENT, buffer: 5 }])],
      ['descriptor', () => rhi.createBindGroupLayout({ label: 'bgl' })],
      ['enum', () => rhi.createSampler({ label: 's', magFilter: 'cubic' })],
      ['binding', () => layout(rhi, [uniformEntry(0), textureEntry(0)])],
      ['binding', () => layout(rhi, [{ ...uniformEntry(0), sampler: {} }])],
      ['visibility', () => layout(rhi, [{ ...uniformEntry(0), visibility: 0 }])],
      ['uniform-size', () => layout(rhi, [uniformEntry(0, { minBindingSize: 0 })])],
      ['uniform-size', () => layout(rhi, [uniformEntry(0, { minBindingSize: 16400 })])],
      ['msaa-binding', () => layout(rhi, [textureEntry(0, { multisampled: true })])],
      ['bind-groups', () => pipelineLayout(rhi, one, one, one, one, one)],
      ['uniform-blocks', () => pipelineLayout(rhi, u12, one)],
      ['textures', () => pipelineLayout(rhi, t16, t1)],
      ['samplers', () => pipelineLayout(rhi, s16, s1)],
      ['dynamic-offsets', () => pipelineLayout(rhi, d8, one)],
    ]);
    const group = (l, ...resources) => rhi.createBindGroup({ label: 'g', layout: l, entries: resources.map((resource, binding) => ({ binding, resource })) });
    const uniforms = buffer(rhi, { size: 32768 }), vertices = buffer(rhi, { label: 'v', usage: B.VERTEX });
    const big = layout(rhi, [uniformEntry(0, { minBindingSize: 64 })]);
    const color = texture(rhi), floats = texture(rhi, { format: 'r32float' }), integers = texture(rhi, { format: 'r32uint' });
    const depth = texture(rhi, { format: 'depth24plus-stencil8', usage: T.TEXTURE_BINDING });
    const drawn = texture(rhi, { usage: T.RENDER_ATTACHMENT }), dead = buffer(rhi);
    dead.destroy();
    const nearest = rhi.createSampler({ label: 'nearest' }), linear = rhi.createSampler({ label: 'linear', magFilter: 'linear' });
    const compare = rhi.createSampler({ label: 'compare', compare: 'less' });
    const array = texture(rhi, { size: [8, 8, 2] });
    const asUint = layout(rhi, [textureEntry(0, { sampleType: 'uint' })]), asDepth = layout(rhi, [textureEntry(0, { sampleType: 'depth' })]);
    const comparing = layout(rhi, [samplerEntry(0, 'comparison')]), unfiltered = layout(rhi, [samplerEntry(0, 'non-filtering')]);
    refuses(rhi, [
      ['bindings', () => group(big)],
      ['bindings', () => group(big, { buffer: uniforms }, { buffer: uniforms })],
      ['bindings', () => rhi.createBindGroup({ label: 'g', layout: big, entries: [0, 0].map((binding) => ({ binding, resource: { buffer: uniforms, size: 64 } })) })],
      ['resource', () => group(t1, {})],
      ['destroyed', () => group(big, { buffer: dead })],
      ['usage', () => group(big, { buffer: vertices })],
      ['offset-alignment', () => group(big, { buffer: uniforms, offset: 64, size: 64 })],
      ['range', () => group(big, { buffer: uniforms, offset: 32768 - 256, size: 512 })],
      ['uniform-size', () => group(big, { buffer: uniforms })],
      ['uniform-size', () => group(big, { buffer: uniforms, size: 72 })],
      ['binding-size', () => group(big, { buffer: uniforms, size: 48 })],
      ['view-shape', () => group(t1, array.createView({ dimension: '2d', mipLevelCount: 1 }))],
      ['usage', () => group(t1, drawn.createView())],
      ['view-dimension', () => group(t1, array.createView())],
      ['sample-type', () => group(t1, integers.createView())],
      ['sample-type', () => group(asUint, color.createView())],
      ['aspect', () => group(asDepth, depth.createView())],
      ['sampler-type', () => group(s1, compare)],
      ['sampler-type', () => group(comparing, nearest)],
      ['sampler-type', () => group(unfiltered, linear)],
    ]);
    group(big, { buffer: uniforms, offset: 256, size: 64 });
    group(t1, color.createView({ baseMipLevel: 0 }));
    group(asDepth, depth.createView({ aspect: 'depth-only' }));
    // Without float32-filterable a float32 texture is only read unfiltered.
    const plain = await fakeRhi(kind, kind === 'webgpu' ? { gpu: { features: [] } } : { gl: { extensions: ['EXT_color_buffer_float'] } });
    const f = texture(plain.rhi, { format: 'r32float' }), filtered = layout(plain.rhi, [textureEntry(0)]);
    refuses(plain.rhi, [['sample-type', () => plain.rhi.createBindGroup({ label: 'g', layout: filtered, entries: [{ binding: 0, resource: f.createView() }] })]]);
    group(t1, floats.createView());
    const other = await fakeRhi(kind);
    refuses(rhi, [['destroyed', () => group(big, { buffer: buffer(other.rhi) })]]);
  });

  test(`every shader and pipeline rule is refused by its name in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    const at = (more) => () => rhi.createRenderPipeline({ ...base, ...more });
    const base = pipelineDesc(rhi), { module } = base.vertex;
    const other = rhi.createShaderModule(shader({ label: 'other' }));
    const bare = rhi.createShaderModule(shader({ label: 'bare', glsl: { vertex: 'void main() {}', fragment: null } }));
    const buffers = (...list) => ({ vertex: { module, buffers: list } });
    const attribute = (format, offset, shaderLocation) => ({ format, offset, shaderLocation });
    const targets = (...list) => ({ fragment: { module, targets: list } });
    const depth = (more) => ({ depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater', ...more } });
    refuses(rhi, [
      ['shader', () => rhi.createShaderModule(shader({ wgsl: '' }))],
      ['shader-main', () => rhi.createShaderModule(shader({ glsl: { vertex: 'void start() {}', fragment: null } }))],
      ['shader-main', () => rhi.createShaderModule(shader({ glsl: { vertex: 'void main(){} void main(){}', fragment: null } }))],
      ['shader', () => rhi.createShaderModule(shader({ gl: { blocks: { a: [4, 0] } } }))],
      ['texture-pairs', () => rhi.createShaderModule(shader({ gl: { textures: Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`t${i}`, { texture: [0, i] }])) } }))],
      ['destroyed', at({ layout: 'auto' })],
      ['one-module', at({ fragment: { module: other, targets: [] } })],
      // WebGPU would run its fragment stage, without a target too, and WebGL2 would have none to run.
      ['shader', at({ ...depth(), vertex: { module: bare }, fragment: { module: bare, targets: [] } })],
      ['stride', at(buffers({ arrayStride: 6, attributes: [] }))],
      ['vertex-format', at(buffers({ arrayStride: 8, attributes: [attribute('float8', 0, 0)] }))],
      ['attribute-range', at(buffers({ arrayStride: 8, attributes: [attribute('float32x3', 0, 0)] }))],
      ['attribute-range', at(buffers({ arrayStride: 8, attributes: [attribute('float32', 2, 0)] }))],
      ['shader-location', at(buffers({ arrayStride: 8, attributes: [attribute('float32', 0, 1), attribute('float32', 4, 1)] }))],
      ['vertex-buffers', at(buffers(...Array(9).fill({ arrayStride: 4, attributes: [] })))],
      ['color-targets', at(targets(...Array(5).fill({ format: 'r8unorm' })))],
      ['color-bytes', at(targets(...Array(3).fill({ format: 'rgba32float' })))],
      ['not-renderable', at(targets({ format: 'depth32float' }))],
      ['not-blendable', at(targets({ format: 'r32uint', blend: {} }))],
      ['blend-minmax', at(targets({ format: 'rgba8unorm', blend: { color: { operation: 'max', srcFactor: 'src-alpha' } } }))],
      ['stencil', at(depth({ stencilFront: { passOp: 'replace' } }))],
      ['descriptor', at(depth({ depthWriteEnabled: undefined }))],
      ['strip', at({ primitive: { stripIndexFormat: 'uint16' } })],
      ['sample-mask', at({ multisample: { count: 4, mask: 1 } })],
      ['sample-count', at({ multisample: { count: 8 } })],
      ['alpha-to-coverage', at({ multisample: { alphaToCoverageEnabled: true } })],
      ['no-attachments', at({ fragment: undefined })],
      ['color-target', at(targets(null))],
      ['write-mask', at(targets({ format: 'rgba8unorm', writeMask: 16 }))],
      ['format', at(depth({ format: 'rgba8unorm' }))],
      // What WebGPU refuses and WebGL2 would draw with.
      ['alpha-to-coverage', at({ ...targets({ format: 'rg11b10ufloat' }), multisample: { count: 4, alphaToCoverageEnabled: true } })],
      ['alpha-to-coverage', at({ ...targets({ format: 'r8unorm' }), multisample: { count: 4, alphaToCoverageEnabled: true } })],
      ['depth-bias', at({ ...depth({ depthBias: 1 }), primitive: { topology: 'line-list' } })],
      ['depth-bias', at({ ...depth({ depthBiasSlopeScale: 1 }), primitive: { topology: 'point-list' } })],
      ['depth-bias', at(depth({ depthBias: 1.5 }))],
      ['depth-bias', at(depth({ depthBiasSlopeScale: Infinity }))],
      ['stencil', at(depth({ stencilReadMask: -1 }))],
      ['stencil', at(depth({ stencilWriteMask: 2 ** 32 }))],
    ]);
    // Without the bias, lines and points are drawn with a depth test as anything is.
    rhi.createRenderPipeline({ ...pipelineDesc(rhi), ...depth(), primitive: { topology: 'line-list' } });
    refuses(rhi, [['lod', () => rhi.createSampler({ label: 's', lodMaxClamp: Infinity })]]);
  });

  test(`a rule for what one driver or the other cannot do is refused by its name in ${kind}`, async () => {
    // WebGL2 without OES_draw_buffers_indexed and without a depth bias clamp; WebGPU has both and storage textures.
    const { rhi } = await fakeRhi(kind, kind === 'webgl2' ? { gl: { extensions: ['EXT_color_buffer_float'] } } : {});
    const desc = pipelineDesc(rhi), { module } = desc.vertex;
    const two = { fragment: { module, targets: [{ format: 'rgba8unorm' }, { format: 'rgba8unorm', writeMask: 1 }] } };
    const clamp = { depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater', depthBiasClamp: 1 } };
    const make = (more) => () => rhi.createRenderPipeline({ ...desc, ...more });
    if (kind === 'webgl2') {
      refuses(rhi, [['shared-blend', make(two)], ['depth-bias-clamp', make(clamp)]]);
      return;
    }
    make(two)();
    make(clamp)();
    const stores = (format) => [{ binding: 0, visibility: S.FRAGMENT, storageTexture: { access: 'write-only', format } }];
    refuses(rhi, [['not-storage', () => layout(rhi, stores('rgba8unorm-srgb'))]]);
    const bound = layout(rhi, stores('rgba8unorm'));
    const group = (t) => {
      const view = t.createView();
      return () => rhi.createBindGroup({ label: 'g', layout: bound, entries: [{ binding: 0, resource: view }] });
    };
    refuses(rhi, [
      ['usage', group(texture(rhi))],
      ['sample-type', group(texture(rhi, { usage: T.STORAGE_BINDING, mipLevelCount: 2 }))],
      ['sample-type', group(texture(rhi, { usage: T.STORAGE_BINDING, format: 'r32float' }))],
    ]);
  });

  test(`a shader and a layout that disagree are refused by name in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    const module = rhi.createShaderModule(shader({ gl: { blocks: { U_block_0: [0, 0] }, textures: { pic: { texture: [0, 1], sampler: [0, 2] } } } }));
    const make = (entries) => {
      const pl = pipelineLayout(rhi, layout(rhi, entries));
      return () => rhi.createRenderPipeline({ label: 'p', layout: pl, vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } });
    };
    refuses(rhi, [
      ['layout-mismatch', make([textureEntry(1), samplerEntry(2)])],
      ['layout-mismatch', make([uniformEntry(0), textureEntry(1)])],
      ['depth-filtering', make([uniformEntry(0), textureEntry(1, { sampleType: 'depth' }), samplerEntry(2, 'filtering')])],
    ]);
    make([uniformEntry(0), textureEntry(1, { sampleType: 'depth' }), samplerEntry(2, 'comparison')])();
  });

  test(`every write rule is refused by its name in ${kind}`, async () => {
    const { rhi } = await fakeRhi(kind);
    const b = buffer(rhi), fixed = buffer(rhi, { usage: B.UNIFORM });
    const indices = buffer(rhi, { label: 'i', usage: B.INDEX | B.COPY_DST, indexFormat: 'uint16' });
    const wide = buffer(rhi, { label: 'i32', usage: B.INDEX | B.COPY_DST, indexFormat: 'uint32' });
    const t = texture(rhi, { mipLevelCount: 4 }), sampled = texture(rhi, { usage: T.TEXTURE_BINDING });
    const depth = texture(rhi, { format: 'depth16unorm', usage: T.COPY_DST });
    const msaa = texture(rhi, { sampleCount: 4, usage: T.RENDER_ATTACHMENT });
    const blocks = texture(rhi, { format: 'bc1-rgba-unorm' });
    const astc = texture(rhi, { format: 'astc-4x4-unorm', mipLevelCount: 4 });
    const write = (dst, bytes, lay, size) => () => rhi.queue.writeTexture(dst, new Uint8Array(bytes), lay, size);
    const full = { bytesPerRow: 32 };
    refuses(rhi, [
      ['usage', () => rhi.queue.writeBuffer(fixed, 0, new Uint8Array(4))],
      ['alignment', () => rhi.queue.writeBuffer(b, 2, new Uint8Array(4))],
      ['alignment', () => rhi.queue.writeBuffer(b, 0, new Uint8Array(6))],
      ['range', () => rhi.queue.writeBuffer(b, 252, new Uint8Array(8))],
      ['restart-index', () => rhi.queue.writeBuffer(indices, 0, new Uint16Array([0, 1, 2, 0xffff]))],
      ['restart-index', () => rhi.queue.writeBuffer(wide, 0, new Uint32Array([0xffffffff]))],
      ['usage', write({ texture: sampled }, 256, full, [8, 8])],
      ['depth-write', write({ texture: depth }, 128, { bytesPerRow: 16 }, [8, 8])],
      ['usage', write({ texture: msaa }, 256, full, [8, 8])],
      ['range', write({ texture: t, mipLevel: 4 }, 256, full, [1, 1])],
      ['range', write({ texture: t, mipLevel: 1 }, 256, full, [8, 8])],
      ['range', write({ texture: t, origin: [1, 0] }, 256, full, [8, 8])],
      ['row-bytes', write({ texture: t }, 256, {}, [8, 8])],
      ['row-bytes', write({ texture: t }, 256, { bytesPerRow: 16 }, [8, 8])],
      ['row-bytes', write({ texture: t }, 512, { bytesPerRow: 34 }, [8, 8])],
      ['rows-per-image', write({ texture: t }, 256, { ...full, rowsPerImage: 4 }, [8, 8])],
      ['data-size', write({ texture: t }, 255, full, [8, 8])],
      ['data-size', write({ texture: t }, 256, { ...full, offset: 4 }, [8, 8])],
      ['block-align', write({ texture: blocks }, 32, { bytesPerRow: 16 }, [6, 8])],
      ['whole-level', write({ texture: astc }, 16, {}, [4, 4])],
    ]);
    // 0xffff is an ordinary half of a 32 bit index, and data may sit anywhere in its array.
    rhi.queue.writeBuffer(wide, 0, new Uint32Array([0xffff]));
    rhi.queue.writeBuffer(b, 8, new Float32Array(8), 2, 4);
    rhi.queue.writeTexture({ texture: t, mipLevel: 3 }, new Uint8Array(4), {}, [1, 1]);
    rhi.queue.writeTexture({ texture: blocks }, new Uint8Array(32), { bytesPerRow: 16 }, [8, 8]);
    rhi.queue.writeTexture({ texture: astc }, new Uint8Array(64), { bytesPerRow: 32 }, [8, 8]);
    rhi.queue.writeTexture({ texture: astc, mipLevel: 3 }, new Uint8Array(16), {}, [4, 4]);
  });

  test(`equal descriptors give one object, owned once for each creation, in ${kind}`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    const sampler = (label, more) => rhi.createSampler({ label, ...more });
    const a = sampler('a'), b = sampler('b', { magFilter: 'nearest', lodMaxClamp: 32 });
    assert.equal(a, b, 'a default written out is the same sampler');
    assert.equal(a.label, 'a');
    for (const other of [{ magFilter: 'linear' }, { minFilter: 'linear' }, { mipmapFilter: 'linear' }, { addressModeU: 'repeat' },
      { addressModeV: 'repeat' }, { addressModeW: 'repeat' }, { lodMinClamp: 1 }, { lodMaxClamp: 4 }, { compare: 'less' }]) {
      assert.notEqual(sampler('c', other), a, JSON.stringify(other));
    }
    const l1 = layout(rhi, [uniformEntry(0), textureEntry(1)]), l2 = layout(rhi, [textureEntry(1), uniformEntry(0)]);
    assert.equal(l1, l2, 'the order of entries does not matter');
    assert.notEqual(layout(rhi, [uniformEntry(0, { hasDynamicOffset: true }), textureEntry(1)]), l1);
    assert.equal(pipelineLayout(rhi, l1), pipelineLayout(rhi, l2));
    assert.notEqual(pipelineLayout(rhi, l1), pipelineLayout(rhi));

    const desc = pipelineDesc(rhi), first = rhi.createRenderPipeline(desc);
    assert.equal(rhi.createRenderPipeline({ ...desc, label: 'again', primitive: { topology: 'triangle-list' } }), first);
    assert.notEqual(rhi.createRenderPipeline({ ...desc, primitive: { cullMode: 'back' } }), first);
    assert.notEqual(rhi.createRenderPipeline({ ...desc, fragment: { ...desc.fragment, targets: [{ format: 'rgba8unorm', writeMask: 7 }] } }), first);
    const twin = rhi.createShaderModule(shader());
    assert.notEqual(rhi.createRenderPipeline({ ...desc, vertex: { module: twin }, fragment: { module: twin, targets: desc.fragment.targets } }), first);

    a.destroy();
    assert.equal(sampler('d'), a, 'still owned by b');
    a.destroy();
    a.destroy();
    assert.ok(!rhi.report().resources.some((r) => r.id === a.id));
    assert.notEqual(sampler('e'), a, 'freed, so made anew');
    assert.ok(fake.calls.length);
  });

  test(`destroy frees once, and keeps what something else still needs, in ${kind}`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    const atStart = fake.live();
    const b = buffer(rhi), t = texture(rhi);
    const ids = [b.id, t.id];
    b.destroy();
    t.destroy();
    assert.equal(fake.live(), atStart);
    assert.throws(() => b.destroy(), (e) => e.code === 'destroyed' && e.label === 'b');
    assert.throws(() => t.createView(), (e) => e.code === 'destroyed');
    assert.ok(buffer(rhi).id > Math.max(...ids), 'an id is never used again');

    const l = layout(rhi, [uniformEntry(0)]), desc = pipelineDesc(rhi), pl = pipelineLayout(rhi, l);
    const p = rhi.createRenderPipeline({ ...desc, layout: pl });
    await rhi.pipelinesReady();
    const { module } = desc.vertex;
    for (const object of [l, pl, module, desc.layout]) object.destroy();
    const kept = () => rhi.report().resources.map((r) => r.id);
    for (const object of [l, pl, module]) assert.ok(kept().includes(object.id), `${object.label} is still needed by the pipeline`);
    assert.ok(!kept().includes(desc.layout.id), 'nothing needs this one');
    assert.throws(() => rhi.createRenderPipeline({ ...desc, layout: pl }), (e) => e.code === 'destroyed', 'but its owner gave it up');
    p.destroy();
    for (const object of [p, l, pl, module]) assert.ok(!kept().includes(object.id), `${object.label} was left`);

    // Without validation a second destroy is ignored, and does not take another owner's claim.
    const quiet = await fakeRhi(kind, { validate: false });
    const one = quiet.rhi.createSampler({ label: 's' });
    one.destroy();
    one.destroy();
    assert.equal(quiet.rhi.report().count, 0);
    assert.throws(() => rhi.destroy(one), (e) => e.code === 'foreign');
  });

  test(`a thousand resources made and destroyed in a random order leave nothing in ${kind}`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    const rng = new Rng('rhi', 11), alive = [];
    const module = rhi.createShaderModule(shader());
    const make = [
      (i) => buffer(rhi, { label: `b${i}` }),
      (i) => buffer(rhi, { label: `i${i}`, usage: B.INDEX, indexFormat: 'uint16' }),
      (i) => texture(rhi, { label: `t${i}`, size: [8, 8, 1 + (i % 3)] }),
      (i) => texture(rhi, { label: `m${i}`, sampleCount: 4, usage: T.RENDER_ATTACHMENT }),
      (i) => rhi.createSampler({ label: `s${i}`, lodMaxClamp: i % 7 }),
      (i) => layout(rhi, [uniformEntry(i % 5)]),
      (i) => pipelineLayout(rhi, own(layout(rhi, [uniformEntry(i % 3)]))),
      (i) => {
        const l = own(layout(rhi, [uniformEntry(0)])), u = own(buffer(rhi, { label: `u${i}` }));
        return rhi.createBindGroup({ label: `g${i}`, layout: l, entries: [{ binding: 0, resource: { buffer: u } }] });
      },
      (i) => rhi.createRenderPipeline({ label: `p${i}`, layout: own(pipelineLayout(rhi, own(layout(rhi, [uniformEntry(i % 4)])))), vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } }),
    ];
    // A shared object is in the list once for each creation, so each creation is given up once.
    const own = (object) => (alive.push(object), object);
    for (let i = 0; i < 1000; i++) {
      alive.push(make[i % make.length](i));
      while (alive.length && rng.intBelow(100) < 45) alive.splice(rng.intBelow(alive.length), 1)[0].destroy();
    }
    module.destroy();
    while (alive.length) alive.splice(rng.intBelow(alive.length), 1)[0].destroy();
    await rhi.pipelinesReady();
    assert.deepEqual(rhi.report(), { count: 0, bytes: 0, byKind: {}, resources: [], internal: 0 });
    assert.equal(fake.live(), 0);
    assert.equal(rhi.diag.errors, 0, JSON.stringify(rhi.diag.entries()));
  });

  test(`the report names what is alive and how many bytes it holds in ${kind}`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    buffer(rhi, { label: 'first', size: 1024 });
    texture(rhi, { label: 'second', mipLevelCount: 4 });
    texture(rhi, { label: 'third', size: [8, 8, 8], dimension: '3d', mipLevelCount: 2 });
    texture(rhi, { label: 'fourth', format: 'bc1-rgba-unorm', size: [8, 8, 2] });
    texture(rhi, { label: 'fifth', sampleCount: 4, usage: T.RENDER_ATTACHMENT });
    const r = rhi.report();
    assert.deepEqual(r.resources.map((x) => [x.label, x.bytes, x.owners]),
      [['first', 1024, 1], ['second', (64 + 16 + 4 + 1) * 4, 1], ['third', (512 + 64) * 4, 1], ['fourth', 4 * 8 * 2, 1], ['fifth', 1024, 1]]);
    assert.deepEqual(r.byKind.texture, { count: 4, bytes: 340 + 2304 + 64 + 1024 });
    assert.equal(r.bytes, 1024 + 340 + 2304 + 64 + 1024);
    const d = rhi.describe();
    assert.equal(d.backend, kind);
    assert.equal(d.reason, 'asked for');
    assert.equal(d.resources.count, 5);
    assert.ok(d.features.length && d.formats.includes('rgba8unorm') && d.limits.textureSize2d >= 4096 && d.info.vendor === 'fake');
    JSON.parse(JSON.stringify(d));
    rhi.dispose();
    assert.equal(fake.live(), 0, 'dispose frees everything');
    assert.throws(() => buffer(rhi), (e) => e.code === 'disposed');
    assert.throws(() => rhi.beginFrame(), (e) => e.code === 'disposed');
  });

  test(`pipelines are compiled apart from the call, and a failure names itself in ${kind}`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    const good = rhi.createRenderPipeline(pipelineDesc(rhi));
    if (kind === 'webgpu') fake.fail('createRenderPipelineAsync', 'the driver says no');
    const bad = rhi.createRenderPipeline(pipelineDesc(rhi, { label: 'broken', ...(kind === 'webgl2' ? (() => {
      const module = rhi.createShaderModule(shader({ label: 'bad', glsl: { vertex: '#error\nvoid main() {}', fragment: null }, gl: {} }));
      return { vertex: { module }, fragment: undefined, depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' } };
    })() : { primitive: { cullMode: 'back' } }) }));
    assert.deepEqual([good.state, bad.state], ['pending', 'pending']);
    assert.equal(rhi.describe().pipelines.pending, 2);
    const progress = [];
    assert.deepEqual(await rhi.pipelinesReady((done, total) => progress.push([done, total])), { ready: 1, failed: 1 });
    assert.deepEqual(progress.at(-1), [2, 2]);
    assert.deepEqual([good.state, bad.state], ['ready', 'failed']);
    assert.match(bad.error.message, /broken/);
    // A browser's own refusal carries a number for a code, which is not passed on.
    assert.equal(bad.error.code, kind === 'webgpu' ? 'pipeline' : 'shader');
    assert.match(bad.error.message, kind === 'webgpu' ? /the driver says no/ : /vertex stage.*#error/s);
    assert.deepEqual(rhi.describe().pipelines, { pending: 0, ready: 1, failed: [{ label: 'broken', error: bad.error.message }] });
    assert.ok(rhi.diag.entries().some((e) => e.label === 'broken'));

    // One destroyed while it compiles is no failure and leaves nothing.
    // On WebGPU the driver cannot be stopped, so what it then says of it is not listened to.
    const errors = rhi.diag.errors;
    if (kind === 'webgpu') fake.fail('createRenderPipelineAsync', 'too late to matter');
    const gone = rhi.createRenderPipeline(pipelineDesc(rhi, { label: 'gone', primitive: { cullMode: 'front' } }));
    gone.destroy();
    await rhi.pipelinesReady();
    assert.equal(rhi.diag.errors, errors);
    assert.equal(gone.state, 'pending');
    assert.ok(!rhi.report().resources.some((r) => r.label === 'gone'));
  });

  test(`the boot fails by name on a driver with less than the portable limits in ${kind}`, async () => {
    const less = kind === 'webgpu' ? { gpu: { limits: { maxTextureDimension2D: LIMITS.textureSize2d - 1 } } } : { gl: { parameters: { MAX_TEXTURE_SIZE: LIMITS.textureSize2d - 1 } } };
    await assert.rejects(fakeRhi(kind, less), (e) => e.code === 'limit' && /textureSize2d is 4095/.test(e.message));
    const coarse = kind === 'webgpu' ? { gpu: { limits: { minUniformBufferOffsetAlignment: 512 } } } : { gl: { parameters: { UNIFORM_BUFFER_OFFSET_ALIGNMENT: 512 } } };
    await assert.rejects(fakeRhi(kind, coarse), (e) => e.code === 'limit' && /uniformOffsetAlignment is 512/.test(e.message));
    const fine = kind === 'webgpu' ? { gpu: { limits: { minUniformBufferOffsetAlignment: 64 } } } : { gl: { parameters: { UNIFORM_BUFFER_OFFSET_ALIGNMENT: 64 } } };
    await fakeRhi(kind, fine);
  });
}

test('what WebGL2 cannot do is refused by the name of its flag, and allowed on WebGPU', async () => {
  const gl = await fakeRhi('webgl2'), gpu = await fakeRhi('webgpu');
  const rows = (rhi) => {
    const module = rhi.createShaderModule(shader());
    return [
      ['storageBuffers', () => rhi.createBuffer({ label: 'b', size: 16, usage: B.STORAGE })],
      ['indirect', () => rhi.createBuffer({ label: 'b', size: 16, usage: B.INDIRECT })],
      ['storageTextures', () => rhi.createTexture({ label: 't', size: [4, 4], format: 'rgba8unorm', usage: T.STORAGE_BINDING })],
      ['storageBuffers', () => layout(rhi, [{ binding: 0, visibility: S.FRAGMENT, buffer: { type: 'read-only-storage' } }])],
      ['storageTextures', () => layout(rhi, [{ binding: 0, visibility: S.FRAGMENT, storageTexture: { format: 'rgba8unorm' } }])],
      ['compute', () => layout(rhi, [{ ...uniformEntry(0), visibility: S.COMPUTE }])],
      ['compute', () => rhi.createComputePipeline({ label: 'c', layout: pipelineLayout(rhi), compute: { module } })],
    ];
  };
  for (const [flag, make] of rows(gl.rhi)) assert.throws(make, (e) => e.code === 'unsupported' && e.message.includes(`caps.${flag}`), flag);
  for (const [, make] of rows(gpu.rhi)) make();
  assert.deepEqual(await gpu.rhi.pipelinesReady(), { ready: 1, failed: 0 });
  assert.equal(gl.rhi.caps.compute, false);
  assert.equal(gpu.rhi.caps.compute, true);
  assert.throws(() => gl.rhi.createRenderPipeline({ label: 'p', layout: pipelineLayout(gl.rhi), vertex: { module: gl.rhi.createShaderModule(shader({ glsl: null })) },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' } }), (e) => e.code === 'no-glsl');
});

test('auto takes WebGPU, falls back with the reason and says when there is nothing', async () => {
  const gpu = fakeGpu(), gl = fakeGl();
  // A page's canvas, which gives either kind of context.
  const either = { getContext: (type, options) => (type === 'webgpu' ? gpu.canvas.getContext(type) : gl.canvas.getContext(type, options)) };
  const first = await createRhi({ gpu: gpu.gpu, canvas: either });
  assert.equal(first.backend, 'webgpu');
  assert.equal(gl.named('getContext').length, 0, 'the canvas is left alone');
  const log = createLog();
  const second = await createRhi({ gpu: fakeGpu({ adapter: false }).gpu, canvas: gl.canvas, log });
  assert.equal(second.backend, 'webgl2');
  assert.match(second.reason, /no adapter/);
  assert.ok(second.describe().log.some((e) => e.code === 'no-webgpu' && /no adapter/.test(e.message)));
  assert.ok(log.entries().some((e) => e.channel === 'rhi' && e.code === 'no-webgpu'), 'and the page log has it');
  assert.equal((await createRhi({ canvas: gl.canvas })).backend, 'webgl2');
  const refused = fakeGpu();
  const fourth = await createRhi({ gpu: refused.gpu, canvas: gl.canvas });
  assert.deepEqual([fourth.backend, refused.named('destroyDevice').length], ['webgl2', 1]);
  assert.match(fourth.reason, /no WebGPU context/);
  const small = fakeGpu({ limits: { maxTextureDimension2D: 2048 } });
  const third = await createRhi({ gpu: small.gpu, canvas: gl.canvas });
  assert.deepEqual([third.backend, small.named('destroyDevice').length], ['webgl2', 1], 'a device that offers too little is given back');
  assert.match(third.reason, /textureSize2d is 2048/);
  await assert.rejects(createRhi({ canvas: fakeGl({ context: false }).canvas }), (e) => e.code === 'no-graphics' && /no WebGPU.*no WebGL2/s.test(e.message));
  await assert.rejects(createRhi({ backend: 'webgpu', canvas: gl.canvas }), (e) => e.code === 'no-webgpu');
  await assert.rejects(createRhi({ backend: 'metal' }), (e) => e.code === 'backend');
});

test('the diagnosis keeps the first and last hundred distinct messages and counts repeats', () => {
  const diag = createDiag();
  for (let i = 0; i < 350; i++) diag.error('x', `message ${i}`, 'label');
  for (let i = 0; i < 3; i++) diag.warn('y', 'again');
  diag.error('x', 'message 0', 'label');
  const entries = diag.entries();
  assert.equal(entries.length, 200);
  assert.deepEqual([entries[0].message, entries[0].count, entries[99].message, entries[100].message], ['message 0', 2, 'message 99', 'message 251']);
  assert.deepEqual([entries.at(-1).level, entries.at(-1).count], ['warn', 3]);
  assert.equal(diag.errors, 351);
  assert.equal(diag.total, 354);
});

// A layout is written apart from the shader it is for. WebGPU holds the two to each other; so must WebGL2, or a slip made on
// one machine first shows on another.
test('a layout that says otherwise than the shader declares is refused by name on both backends', async () => {
  const uniform = { buffer: { minBindingSize: 16 } }, plain = { sampler: {} }, compare = { sampler: { type: 'comparison' } };
  const texture = (viewDimension = '2d', sampleType = 'float') => ({ texture: { viewDimension, sampleType } });
  const cases = [
    ['var<uniform> u: vec4f', uniform, plain, /declares a buffer/],
    ['var t: texture_2d<f32>', texture(), uniform, /declares a texture/],
    ['var t: texture_2d_array<f32>', texture('2d-array'), texture('2d'), /a 2d-array texture, not 2d/],
    ['var t: texture_cube<f32>', texture('cube'), texture('3d'), /a cube texture, not 3d/],
    ['var t: texture_2d<f32>', texture('2d', 'unfilterable-float'), texture('2d', 'uint'), /an f32 texture, not sampleType uint/],
    ['var t: texture_2d<f32>', texture(), texture('2d', 'depth'), /an f32 texture, not sampleType depth/],
    ['var t: texture_2d<u32>', texture('2d', 'uint'), texture(), /an u32 texture, not sampleType float/],
    ['var t: texture_depth_2d', texture('2d', 'depth'), texture(), /a depth texture, not sampleType float/],
    ['var t: texture_depth_2d_array', texture('2d-array', 'depth'), texture('2d', 'depth'), /a 2d-array texture, not 2d/],
    ['var s: sampler', plain, compare, /a plain sampler, not comparison/],
    ['var s: sampler_comparison', compare, plain, /a comparison sampler, not filtering/],
  ];
  for (const kind of KINDS) {
    const { rhi } = await fakeRhi(kind);
    for (const [i, [declaration, right, wrong, message]] of cases.entries()) {
      const module = rhi.createShaderModule(shader({ label: `m${i}`, wgsl: `// @group(0) @binding(0) var<uniform> commented: vec4f;\n@binding(0) @group(0) ${declaration};` }));
      const pipeline = (entry) => {
        const group = rhi.createBindGroupLayout({ label: `g${i}`, entries: [{ binding: 0, visibility: S.FRAGMENT, ...entry }] });
        const layout = rhi.createPipelineLayout({ label: `p${i}`, bindGroupLayouts: [group] });
        return rhi.createRenderPipeline({ label: `r${i}`, layout, vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } });
      };
      pipeline(right);
      assert.throws(() => pipeline(wrong), (e) => e.code === 'layout-mismatch' && message.test(e.message), `${kind}: ${declaration}`);
    }
  }
});

test('writeBuffer counts in elements of the data, and refuses what leaves it, on both backends', async () => {
  for (const kind of KINDS) {
    const { rhi, fake } = await fakeRhi(kind);
    const buffer = rhi.createBuffer({ label: 'numbers', size: 64, usage: B.VERTEX | B.COPY_DST });
    const floats = new Float32Array([1, 2, 3, 4]);
    // -> [offset in the buffer, the bytes of the data that were written]. The WebGPU fake copies them as it is called.
    const written = () => {
      if (kind === 'webgpu') { const [, , offset, bytes] = fake.named('writeBuffer').at(-1); return [offset, Array.from(bytes)]; }
      const [, , offset, bytes, from, length] = fake.named('bufferSubData').at(-1);
      return [offset, Array.from(bytes.subarray(from, from + length))];
    };
    const all = Array.from(new Uint8Array(floats.buffer));
    rhi.queue.writeBuffer(buffer, 4, floats, 1, 2);
    assert.deepEqual(written(), [4, all.slice(4, 12)], kind);
    // Raw memory counts in bytes.
    rhi.queue.writeBuffer(buffer, 0, floats.buffer, 8);
    assert.deepEqual(written(), [0, all.slice(8)], kind);
    for (const [dataOffset, size] of [[3, 2], [5], [-1, 2]]) {
      assert.throws(() => rhi.queue.writeBuffer(buffer, 0, floats, dataOffset, size), { code: 'data-size' }, `${kind}: ${size} from ${dataOffset}`);
    }
  }
});
