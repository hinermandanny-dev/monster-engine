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

// Texels whose bytes must come back exactly as written: no NaN among the floats.
function texels(format, count) {
  const info = formatInfo(format), bytes = new Uint8Array(count * info.bytes);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37 + 11) & 255;
  if (/32float$/.test(format)) new Float32Array(bytes.buffer).forEach((_, i, a) => { a[i] = (i % 2 ? -1 : 1) * (i + 0.5) / 7; });
  // Halves with an exponent below all ones; rg11b10's three fields likewise.
  else if (/16float$/.test(format)) new Uint16Array(bytes.buffer).forEach((v, i, a) => { a[i] = v & 0xbfff; });
  else if (format === 'rg11b10ufloat') new Uint32Array(bytes.buffer).forEach((v, i, a) => { a[i] = v & ~((1 << 10) | (1 << 21) | (1 << 31)); });
  return bytes;
}

// Writes and reads back every colour format that can be drawn into, a layer of every shape, a small mip, two depths and two
// buffers. -> what did not come back
async function readBack(rhi, keep) {
  const wrong = [];
  let count = 0;
  const same = (what, got, want) => {
    count++;
    if (got.length !== want.length || got.some((v, i) => v !== want[i])) wrong.push(`${what}: ${got.slice(0, 12)} not ${want.slice(0, 12)}`);
  };
  for (const [format, can] of rhi.formats) {
    const info = formatInfo(format);
    if (info.depth || info.compressed || !can.renderable) continue;
    const texture = keep(rhi.createTexture({ label: `read ${format}`, size: [3, 2], format, usage: T.COPY_DST | T.COPY_SRC | T.RENDER_ATTACHMENT }));
    const data = texels(format, 6);
    rhi.queue.writeTexture({ texture }, data, { bytesPerRow: 3 * info.bytes }, [3, 2]);
    same(format, (await rhi.readTexture(texture)).data, data);
  }
  for (const [shape, size] of [['2d-array', [4, 4, 3]], ['cube', [4, 4, 6]], ['3d', [4, 4, 4]]]) {
    const texture = keep(rhi.createTexture({ label: `read ${shape}`, size, format: 'rgba8unorm', usage: T.COPY_DST | T.COPY_SRC,
      dimension: shape === '3d' ? '3d' : '2d', textureBindingViewDimension: shape, mipLevelCount: 2 }));
    const deep = shape === '3d' ? 2 : size[2];
    const data = texels('rgba8unorm', 4 * deep);
    rhi.queue.writeTexture({ texture, mipLevel: 1 }, data, { bytesPerRow: 8, rowsPerImage: 2 }, [2, 2, deep]);
    same(`${shape} whole`, (await rhi.readTexture(texture, { mipLevel: 1 })).data, data);
    same(`${shape} part`, (await rhi.readTexture(texture, { mipLevel: 1, origin: [1, 1, 1], size: [1, 1, 1] })).data, data.slice(28, 32));
  }
  for (const [format, Type, cleared] of [['depth32float', Float32Array, 0.5], ['depth16unorm', Uint16Array, 32768]]) {
    const depth = keep(rhi.createTexture({ label: `read ${format}`, size: [2, 2], format, usage: T.COPY_SRC | T.RENDER_ATTACHMENT }));
    const encoder = rhi.createCommandEncoder('depth');
    encoder.beginRenderPass({ label: 'depth', depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.5 } }).end();
    rhi.queue.submit([encoder.finish()]);
    same(format, new Type((await rhi.readTexture(depth)).data.buffer), [cleared, cleared, cleared, cleared]);
  }
  for (const [usage, more] of [[B.VERTEX, {}], [B.INDEX, { indexFormat: 'uint32' }]]) {
    const buffer = keep(rhi.createBuffer({ label: `read buffer ${usage}`, size: 32, usage: usage | B.COPY_SRC | B.COPY_DST, ...more }));
    const data = texels('rgba8unorm', 8);
    rhi.queue.writeBuffer(buffer, 0, data);
    same(`buffer ${usage}`, await rhi.readBuffer(buffer, 8, 16), data.slice(8, 24));
  }
  return { wrong, count };
}

// Every format with every use the layer says it allows: a driver that refuses one of them shows a rule that is missing.
const FULL = '@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.5, 1.0); }';
const FULL_GL = '#version 300 es\nvoid main() { gl_Position = vec4(float((gl_VertexID << 1) & 2) * 2.0 - 1.0, float(gl_VertexID & 2) * 2.0 - 1.0, 0.5, 1.0); }';
async function uses(rhi, keep) {
  const module = (label, type, glType) => keep(rhi.createShaderModule({ label, gl: { blocks: {}, textures: {} },
    wgsl: `${FULL}\n@fragment fn fs() -> @location(0) ${type} { return ${type}(1); }`,
    glsl: { vertex: FULL_GL, fragment: `#version 300 es\nprecision highp float;\nout highp ${glType} o;\nvoid main() { o = ${glType}(1); }` } }));
  const floats = module('uses float', 'vec4f', 'vec4'), integers = module('uses uint', 'vec4u', 'uvec4');
  const layout = keep(rhi.createPipelineLayout({ label: 'uses', bindGroupLayouts: [] }));
  const texture = (label, format, more) => keep(rhi.createTexture({ label, size: [4, 4], format, usage: T.RENDER_ATTACHMENT, ...more })).createView();
  const passes = [];
  // One pipeline and one pass that draws with it, into what it names.
  function use(label, desc, attachments) {
    const pipeline = keep(rhi.createRenderPipeline({ label, layout, ...desc }));
    passes.push({ pipeline, pass: { label, ...attachments() } });
  }
  const cleared = (view, resolveTarget) => ({ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0], ...(resolveTarget && { resolveTarget }) });
  let count = 0;
  for (const [format, can] of rhi.formats) {
    const info = formatInfo(format);
    if (info.depth) {
      for (const [topology, depthBias] of [['triangle-list', 2], ['triangle-strip', 2], ['line-list', 0], ['point-list', 0]]) {
        for (const sampleCount of can.msaa ? [1, 4] : [1]) {
          const label = `${format} ${topology} x${sampleCount}`;
          const stencil = info.stencil && { stencilLoadOp: 'clear', stencilStoreOp: 'store' };
          use(label, { vertex: { module: floats }, primitive: { topology }, multisample: { count: sampleCount },
            depthStencil: { format, depthWriteEnabled: true, depthCompare: 'less', depthBias, depthBiasSlopeScale: depthBias } },
          () => ({ depthStencilAttachment: { view: texture(label, format, { sampleCount }), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1, ...stencil } }));
        }
      }
      continue;
    }
    if (!can.renderable) continue;
    const drawing = info.sample === 'uint' ? integers : floats;
    const one = (name, target, sampleCount, resolve, multisample = {}) => {
      const label = `${format} ${name}`;
      use(label, { vertex: { module: drawing }, fragment: { module: drawing, targets: [{ format, ...target }] }, multisample: { count: sampleCount, ...multisample } },
        () => ({ colorAttachments: [cleared(texture(label, format, { sampleCount }), resolve && texture(`${label} resolved`, format))] }));
    };
    one('target', {}, 1);
    if (can.blendable) one('blend', { blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' } } }, 1);
    if (can.msaa) one('msaa', {}, 4);
    if (can.resolve) one('resolve', {}, 4, true);
    if (can.coverage) one('coverage', {}, 4, can.resolve, { alphaToCoverageEnabled: true });
  }
  const errors = rhi.diag.errors;
  await rhi.pipelinesReady();
  const encoder = rhi.createCommandEncoder('uses');
  for (const { pipeline, pass } of passes) {
    const open = encoder.beginRenderPass(pass);
    open.setPipeline(pipeline);
    open.draw(pipeline.state === 'ready' ? 3 : 0);
    open.end();
    count++;
  }
  rhi.queue.submit([encoder.finish()]);
  await rhi.drainErrors();
  return { count, refused: passes.filter((p) => p.pipeline.state !== 'ready').map((p) => [p.pipeline.label, p.pipeline.error?.message]),
    errors: rhi.diag.errors === errors ? [] : rhi.diag.entries().slice(-6) };
}

// A right shader with a layout that is wrong in one way each. -> what the driver behind the layer made of each.
export async function wrongLayouts(backend) {
  const rhi = await createRhi({ backend, canvas: document.createElement('canvas'), gpu: navigator.gpu, validate: true });
  const made = [], keep = (object) => (made.push(object), object);
  const source = (array) => ({ label: `asks ${array}`,
    wgsl: `struct Color { color: vec4f };
@group(0) @binding(0) var<uniform> u: Color;
@group(0) @binding(1) var t: texture_2d${array ? '_array' : ''}<f32>;
@group(0) @binding(2) var s: sampler;
${FULL}
@fragment fn fs() -> @location(0) vec4f { return textureSample(t, s, vec2f(0.5)${array ? ', 0' : ''}) * u.color; }`,
    glsl: { vertex: FULL_GL, fragment: `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform Color_block { vec4 color; };
uniform sampler2D${array ? 'Array' : ''} t_s;
out vec4 o;
void main() { o = texture(t_s, ${array ? 'vec3(0.5, 0.5, 0.0)' : 'vec2(0.5)'}) * color; }` },
    gl: { blocks: { Color_block: [0, 0] }, textures: { t_s: { texture: [0, 1], sampler: [0, 2] } } }, usesVertexIndex: true });
  const modules = [keep(rhi.createShaderModule(source(false))), keep(rhi.createShaderModule(source(true)))];
  const cases = {
    right: {}, 'right, array': { array: true, texture: { viewDimension: '2d-array' } },
    'block hidden from fragment': { seen: [S.VERTEX, S.FRAGMENT, S.FRAGMENT] },
    'texture hidden from fragment': { seen: [S.FRAGMENT, S.VERTEX, S.FRAGMENT] },
    'sampler hidden from fragment': { seen: [S.FRAGMENT, S.FRAGMENT, S.VERTEX] },
    'array read as 2d': { array: true },
    'float read as depth': { texture: { sampleType: 'depth' }, sampler: { type: 'non-filtering' } },
    'float read as uint': { texture: { sampleType: 'uint' }, sampler: { type: 'non-filtering' } },
    'plain sampler as comparison': { sampler: { type: 'comparison' } },
  };
  const got = {};
  for (const [name, c] of Object.entries(cases)) {
    const seen = c.seen ?? [S.FRAGMENT, S.FRAGMENT, S.FRAGMENT], module = modules[c.array ? 1 : 0];
    try {
      const group = keep(rhi.createBindGroupLayout({ label: name, entries: [{ binding: 0, visibility: seen[0], buffer: { minBindingSize: 16 } },
        { binding: 1, visibility: seen[1], texture: c.texture ?? {} }, { binding: 2, visibility: seen[2], sampler: c.sampler ?? {} }] }));
      const layout = keep(rhi.createPipelineLayout({ label: name, bindGroupLayouts: [group] }));
      const pipeline = keep(rhi.createRenderPipeline({ label: name, layout, vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } }));
      await rhi.pipelinesReady();
      got[name] = pipeline.state === 'ready' ? 'ready' : 'refused';
    } catch { got[name] = 'refused'; }
  }
  for (const object of made.reverse()) object.destroy();
  rhi.dispose();
  return got;
}

export async function everyUse(backend) {
  const rhi = await createRhi({ backend, canvas: document.createElement('canvas'), gpu: navigator.gpu, validate: true });
  const made = [], keep = (object) => (made.push(object), object);
  const got = await uses(rhi, keep);
  for (const object of made.reverse()) object.destroy();
  got.left = rhi.report().count;
  rhi.dispose();
  return got;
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

  const readbacks = await readBack(rhi, keep);
  const gl = backend === 'webgl2' ? canvas.getContext('webgl2') : null;
  const out = { formats: [...rhi.formats.keys()], software: rhi.info.software, compiled, clean, good: good.state, bad: bad.state,
    badError: bad.error?.message, readbacks, misfits: {}, glError: gl?.getError() ?? 0,
    errors: rhi.diag.entries().filter((e) => !/broken|bad/.test(e.label)), report: rhi.report().count };

  // What does not fit is found by the real driver too, when the pipeline is made and not at its first draw in play: a block
  // wider than its layout, a fragment output of another type than its target, an attribute that no buffer gives.
  const misfits = {
    block: { wgsl: WGSL.replace('color: vec4f }', 'color: vec4f, more: vec4f }').replace('* u.color', '* u.color * u.more'),
      fragment: FRAGMENT.replace('vec4 color;', 'vec4 color; vec4 more;').replace('* color;', '* color * more;') },
    output: { wgsl: WGSL.replace('@location(0) vec4f {', '@location(0) vec4u {').replace('return textureSample(t, s, v.uv) * u.color;', 'return vec4u(textureSample(t, s, v.uv) * u.color);'),
      fragment: FRAGMENT.replace('out vec4 o;', 'out highp uvec4 o;').replace('texture(t_s, uv) * color', 'uvec4(texture(t_s, uv) * color)') },
    attribute: { wgsl: WGSL.replace('@location(0) p: vec2f)', '@location(0) p: vec2f, @location(1) q: vec2f)').replace('V(vec4f(p, 0.0, 1.0), p)', 'V(vec4f(p, 0.0, 1.0), q)'),
      vertex: VERTEX.replace('out vec2 uv;', 'layout(location=1) in vec2 q;\nout vec2 uv;').replace('uv = p;', 'uv = q;') },
  };
  for (const [name, m] of Object.entries(misfits)) {
    const module = shader(`misfit ${name}`, { wgsl: m.wgsl, glsl: { vertex: m.vertex ?? VERTEX, fragment: m.fragment ?? FRAGMENT } });
    const p = keep(rhi.createRenderPipeline({ label: name, ...desc, vertex: { module, buffers }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } }));
    await rhi.pipelinesReady();
    out.misfits[name] = p.error ? [p.error.code, p.error.message] : [p.state];
  }
  for (const object of made.reverse()) object.destroy();
  out.left = rhi.report().count;
  out.glErrorAfter = gl?.getError() ?? 0;
  rhi.dispose();
  return out;
}
