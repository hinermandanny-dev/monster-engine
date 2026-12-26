// Run inside a browser (bundled by rhi-browser.test.mjs): makes, fills and frees every kind of object on a real driver.
import { createRhi } from '../src/rhi/rhi.js';
import { formatInfo, blocksAcross, mipSize, maxMipLevels } from '../src/rhi/formats.js';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../src/rhi/types.js';

const WGSL = `
struct Color { color: vec4f };
@group(0) @binding(0) var<uniform> u: Color;
@group(2) @binding(0) var t: texture_2d<f32>;
@group(2) @binding(1) var s: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) p: vec2f) -> V { return V(vec4f(p, 0.0, 1.0), p); }
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(t, s, v.uv) * u.color; }`;
const VERTEX = `#version 300 es
layout(location=0) in vec2 p;
out vec2 uv;
void main() { uv = p; gl_Position = vec4(p, 0.0, 1.0); }
`;
const FRAGMENT = `#version 300 es
precision highp float;
uniform Color_block { vec4 color; };
uniform sampler2D t_s;
in vec2 uv;
out vec4 o;
void main() { o = texture(t_s, uv) * color; }
`;

// Writes every level of every layer, once in padded rows and once as a part of level 0.
function fill(rhi, texture) {
  const info = formatInfo(texture.format);
  for (let level = 0; level < texture.mipLevelCount; level++) {
    const across = blocksAcross(info, mipSize(texture.width, level)), down = blocksAcross(info, mipSize(texture.height, level));
    const deep = texture.record.desc.dimension === '3d' ? mipSize(texture.depthOrArrayLayers, level) : texture.depthOrArrayLayers;
    const bytesPerRow = (across + 1) * info.bytes, rowsPerImage = down + 1;
    rhi.queue.writeTexture({ texture, mipLevel: level }, new Uint8Array(bytesPerRow * rowsPerImage * deep),
      { bytesPerRow, rowsPerImage }, [across * info.block, down * info.block, deep]);
  }
  if (!info.wholeLevels) rhi.queue.writeTexture({ texture, origin: [info.block, info.block] }, new Uint8Array(info.bytes), {}, [info.block, info.block, 1]);
}

export async function run(backend) {
  const canvas = document.createElement('canvas');
  const rhi = await createRhi({ backend, canvas, gpu: navigator.gpu, validate: true });
  const made = [], keep = (object) => (made.push(object), object);
  const shapes = [['2d', [16, 16]], ['2d-array', [16, 16, 3]], ['cube', [16, 16, 6]], ['3d', [16, 16, 8]]];
  for (const [format, can] of rhi.formats) {
    const info = formatInfo(format);
    for (const [shape, size] of shapes) {
      if ((shape === '3d' && (info.depth || info.compressed)) || (shape === '2d-array' && !info.arrays)) continue;
      const usage = T.TEXTURE_BINDING | (info.depth ? 0 : T.COPY_DST) | (can.renderable ? T.RENDER_ATTACHMENT : 0) | T.COPY_SRC;
      const texture = keep(rhi.createTexture({ label: `${format} ${shape}`, size, format, usage, dimension: shape === '3d' ? '3d' : '2d',
        textureBindingViewDimension: shape, mipLevelCount: maxMipLevels(16, 16) }));
      texture.createView();
      texture.createView({ baseMipLevel: 1 });
      if (info.depth) texture.createView({ aspect: 'depth-only' });
      else fill(rhi, texture);
    }
    if (can.msaa) keep(rhi.createTexture({ label: `${format} msaa`, size: [16, 16], format, sampleCount: 4, usage: T.RENDER_ATTACHMENT }));
    if (can.storage) keep(rhi.createTexture({ label: `${format} storage`, size: [16, 16], format, usage: T.STORAGE_BINDING }));
  }
  for (const compare of [undefined, 'never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always']) {
    for (const address of ['clamp-to-edge', 'repeat', 'mirror-repeat']) {
      keep(rhi.createSampler({ label: `${compare} ${address}`, compare, addressModeU: address, addressModeV: address, addressModeW: address }));
    }
  }
  const sampler = keep(rhi.createSampler({ label: 'smooth', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 16 }));

  const uniforms = keep(rhi.createBuffer({ label: 'uniforms', size: 512, usage: B.UNIFORM | B.COPY_DST }));
  const vertices = keep(rhi.createBuffer({ label: 'vertices', size: 64, usage: B.VERTEX | B.COPY_DST | B.COPY_SRC }));
  const indices = keep(rhi.createBuffer({ label: 'indices', size: 64, usage: B.INDEX | B.COPY_DST, indexFormat: 'uint16' }));
  for (const buffer of [uniforms, vertices, indices]) rhi.queue.writeBuffer(buffer, 4, new Float32Array([1, 2, 3]));

  const l0 = keep(rhi.createBindGroupLayout({ label: 'frame', entries: [{ binding: 0, visibility: S.FRAGMENT, buffer: { minBindingSize: 16, hasDynamicOffset: true } }] }));
  const l1 = keep(rhi.createBindGroupLayout({ label: 'empty', entries: [] }));
  const l2 = keep(rhi.createBindGroupLayout({ label: 'material', entries: [{ binding: 0, visibility: S.FRAGMENT, texture: {} }, { binding: 1, visibility: S.FRAGMENT, sampler: {} }] }));
  const layout = keep(rhi.createPipelineLayout({ label: 'layout', bindGroupLayouts: [l0, l1, l2] }));
  const picture = keep(rhi.createTexture({ label: 'picture', size: [4, 4], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST }));
  keep(rhi.createBindGroup({ label: 'frame group', layout: l0, entries: [{ binding: 0, resource: { buffer: uniforms, size: 16 } }] }));
  keep(rhi.createBindGroup({ label: 'material group', layout: l2, entries: [{ binding: 0, resource: picture.createView() }, { binding: 1, resource: sampler }] }));
  const shader = (label, more) => keep(rhi.createShaderModule({ label, wgsl: WGSL, glsl: { vertex: VERTEX, fragment: FRAGMENT },
    gl: { blocks: { Color_block: [0, 0] }, textures: { t_s: { texture: [2, 0], sampler: [2, 1] } } }, ...more }));
  const module = shader('plain');
  const buffers = [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }];
  const desc = { layout, vertex: { module, buffers }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } };
  const good = keep(rhi.createRenderPipeline({ label: 'plain', ...desc }));
  keep(rhi.createRenderPipeline({ label: 'blended', ...desc, fragment: { module, targets: [{ format: 'rgba8unorm', blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' } } }] },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' }, multisample: { count: 4 } }));
  const broken = shader('broken', { wgsl: 'this is not a shader', glsl: { vertex: 'void main() { nonsense }', fragment: FRAGMENT } });
  const clean = rhi.diag.errors;
  const bad = keep(rhi.createRenderPipeline({ label: 'bad', ...desc, vertex: { module: broken, buffers }, fragment: { module: broken, targets: [{ format: 'rgba8unorm' }] } }));
  const compiled = await rhi.pipelinesReady();

  const gl = backend === 'webgl2' ? canvas.getContext('webgl2') : null;
  const out = { formats: [...rhi.formats.keys()], software: rhi.info.software, compiled, clean, good: good.state, bad: bad.state,
    badError: bad.error?.message, blockSizeWrong: null, glError: gl?.getError() ?? 0,
    errors: rhi.diag.entries().filter((e) => !/broken|bad/.test(e.label)), report: rhi.report().count };

  // A block that does not fit its layout is found by the real driver too.
  if (gl) {
    const wide = shader('wide', { glsl: { vertex: VERTEX, fragment: FRAGMENT.replace('vec4 color;', 'vec4 color; vec4 more;') } });
    const p = keep(rhi.createRenderPipeline({ label: 'too wide', ...desc, vertex: { module: wide, buffers }, fragment: { module: wide, targets: [{ format: 'rgba8unorm' }] } }));
    await rhi.pipelinesReady();
    out.blockSizeWrong = p.error?.message ?? p.state;
  }
  for (const object of made.reverse()) object.destroy();
  out.left = rhi.report().count;
  out.glErrorAfter = gl?.getError() ?? 0;
  rhi.dispose();
  return out;
}
