// The four copies, in one command buffer and in an order that needs each to have happened before the next. Every output is
// probed against the same copies made on the CPU.
import { BufferUsage as B, TextureUsage as T } from '../../../rhi/types.js';
import { quad, clearPass } from '../kit.js';
import { coloured, over, image } from './common.js';
import { block } from './blocks.js';

const RGBA = 'rgba8unorm';
const value = (seed, x, y, z) => [(seed + x * 29) & 255, (seed * 3 + y * 31) & 255, (seed * 7 + z * 97 + x + y * 8) & 255, 255 - x - y * 8];
// A model holding the pattern of `seed`.
function patterned(seed, width, height, layers = 1) {
  const model = image(width, height, layers);
  for (let z = 0; z < layers; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) model.set(x, y, z, value(seed, x, y, z));
  return model;
}
function copy(from, [fx, fy, fz], to, [tx, ty, tz], [width, height, depth = 1]) {
  const taken = [];
  for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) taken.push(from.get(fx + x, fy + y, fz + z));
  let i = 0;
  for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) to.set(tx + x, ty + y, tz + z, taken[i++]);
}
// The bytes of a box of a model laid out in a buffer: rows of 256, `rows` rows to an image, from `offset`.
function laid(model, offset, rows) {
  const data = new Uint8Array(offset + 256 * rows * model.layers).fill(99);
  model.texels.forEach((v, i) => {
    const x = i % model.width, y = Math.floor(i / model.width) % model.height, z = Math.floor(i / (model.width * model.height));
    data.set(v, offset + (z * rows + y) * 256 + x * 4);
  });
  return data;
}

// The source: 8x8, two layers, two levels.
const SOURCE = patterned(11, 8, 8, 2), SOURCE_SMALL = patterned(50, 4, 4, 2);
// Filled from buffers: an 8x8 array of two, one whole and a box.
const FROM_BUFFER = patterned(80, 8, 8), BOX = patterned(120, 3, 2, 2);
// T2T into `middle` (8x8 x 2): boxes from the source, then within itself.
const MIDDLE = image(8, 8, 2);
copy(SOURCE, [1, 2, 0], MIDDLE, [2, 1, 1], [5, 4]);
copy(SOURCE_SMALL, [0, 0, 0], MIDDLE, [0, 0, 0], [4, 4, 2]);
copy(MIDDLE, [0, 0, 0], MIDDLE, [4, 4, 1], [4, 4]);
const FILLED = image(8, 8, 2);
copy(FROM_BUFFER, [0, 0, 0], FILLED, [0, 0, 0], [8, 8]);
copy(BOX, [0, 0, 0], FILLED, [2, 3, 0], [3, 2, 2]);
// Texture to buffer and back: two layers' boxes, out of `filled`.
const AROUND = image(8, 8, 2);
copy(FILLED, [1, 2, 0], AROUND, [3, 1, 0], [4, 3, 2]);
// A slice of a 3d texture from a 2d one and back, and a face of a cube.
const SLICED = image(4, 4);
copy(SOURCE, [2, 2, 1], SLICED, [0, 0, 0], [4, 4]);

// Red and green on the left and right halves, by way of a copied vertex buffer.
const QUADS = [...quad(-1, -1, 0, 1, () => [1, 0, 0, 1]), ...quad(0, -1, 1, 1, () => [0, 1, 0, 1])];

const colourAt = (format, k) => (x, y) => block(format, k).texel(x, y);
const BLOCKY = image(8, 8), BLOCKY_LAYERS = image(8, 8, 2);
for (let y = 0; y < 8; y++) {
  for (let x = 0; x < 8; x++) {
    const k = (y >> 2) * 2 + (x >> 2);
    BLOCKY.set(x, y, 0, colourAt('bc1-rgba-unorm', k)(x % 4, y % 4));
    for (let z = 0; z < 2; z++) BLOCKY_LAYERS.set(x, y, z, colourAt('bc7-rgba-unorm', z * 4 + k)(x % 4, y % 4));
  }
}
// Blocks laid out in rows of 256, two rows to an image of three.
function blockRows(format, layers, bytes, offset) {
  const data = new Uint8Array(offset + 256 * 3 * layers).fill(99);
  for (let z = 0; z < layers; z++) {
    for (let k = 0; k < 4; k++) data.set(block(format, z * 4 + k).bytes, offset + (z * 3 + (k >> 1)) * 256 + (k & 1) * bytes);
  }
  return data;
}

const DEPTHS = ['depth32float', 'depth24plus-stencil8'];

export default {
  name: 'copies',
  probes: [
    ['quads', 4, 4, [255, 0, 0, 255]], ['quads', 11, 4, [0, 255, 0, 255]],
    ...FILLED.probes('filled'), ...MIDDLE.probes('middle'), ...AROUND.probes('around'), ...SLICED.probes('sliced'),
    ...SOURCE.probes('srgb'), ...BLOCKY.probes('blocky'), ...BLOCKY_LAYERS.probes('blockyLayers'),
    ...DEPTHS.flatMap((_, i) => [['depths', i * 8 + 1, 3, [64, 0, 0, 255]], ['depths', i * 8 + 6, 3, [191, 0, 0, 255]]]),
  ],
  build(kit) {
    const { rhi } = kit;
    const target = (label, size, more = {}) => kit.keep(rhi.createTexture({ label, size, format: RGBA,
      usage: T.COPY_SRC | T.COPY_DST | T.TEXTURE_BINDING | T.RENDER_ATTACHMENT, ...more }));
    const written = (label, format, levels) => kit.texture(label, { size: [8, 8, 2], format, mipLevelCount: levels.length,
      textureBindingViewDimension: '2d-array', usage: T.COPY_SRC | T.COPY_DST }, (to) => {
      levels.forEach((model, mipLevel) => rhi.queue.writeTexture({ texture: to, mipLevel }, new Uint8Array(model.texels.flat()),
        { bytesPerRow: model.width * 4, rowsPerImage: model.height }, [model.width, model.height, 2]));
    });
    const source = written('copies source', RGBA, [SOURCE, SOURCE_SMALL]);
    const filled = target('copies filled', [8, 8, 2]), middle = target('copies middle', [8, 8, 2]), around = target('copies around', [8, 8, 2]);
    const sliced = target('copies sliced', [4, 4]);
    const volume = target('copies volume', [4, 4, 4], { dimension: '3d', usage: T.COPY_SRC | T.COPY_DST });
    const cube = target('copies cube', [4, 4, 6], { textureBindingViewDimension: 'cube', usage: T.COPY_SRC | T.COPY_DST });
    // sRGB bytes must come through a copy as they were, not decoded and encoded again.
    const srgbSource = written('copies srgb source', 'rgba8unorm-srgb', [SOURCE]);
    const srgb = target('copies srgb', [8, 8, 2], { format: 'rgba8unorm-srgb', usage: T.COPY_SRC | T.COPY_DST });

    const upload = (label, data) => kit.buffer(label, B.COPY_SRC, data);
    const whole = upload('copies whole', laid(FROM_BUFFER, 256, 8));
    const box = upload('copies box', laid(BOX, 16, 3));
    const scratch = kit.keep(rhi.createBuffer({ label: 'copies scratch', size: 4096, usage: B.COPY_SRC | B.COPY_DST }));
    const first = upload('copies vertices', new Float32Array(QUADS));
    const vertices = kit.keep(rhi.createBuffer({ label: 'copies vertices there', size: first.size + 64, usage: B.VERTEX | B.COPY_DST }));

    const compressed = (label, format, layers, bytes, more) => {
      const data = upload(`${label} bytes`, blockRows(format, layers, bytes, 32));
      const texture = kit.keep(rhi.createTexture({ label, size: [8, 8, layers], format, usage: T.TEXTURE_BINDING | T.COPY_DST, ...more }));
      return { texture, view: texture.createView(),
        copy: (encoder) => encoder.copyBufferToTexture({ buffer: data, offset: 32, bytesPerRow: 256, rowsPerImage: 3 }, { texture }, [8, 8, layers]) };
    };
    const blocky = compressed('copies bc1', 'bc1-rgba-unorm', 1, 8, {});
    const blockyLayers = compressed('copies bc7', 'bc7-rgba-unorm', 2, 16, { textureBindingViewDimension: '2d-array' });
    const shownBlocks = target('copies shown blocks', [8, 8]), shownLayers = target('copies shown layers', [8, 8, 2]);

    // Depth drawn into one texture, copied, and fetched from the other.
    const solid = coloured(kit, true);
    const right = kit.vertices('copies right half', quad(0, -1, 1, 1, () => [0.75, 0, 0, 0, 1]));
    const depths = DEPTHS.map((format) => {
      const make = (label, usage) => kit.keep(rhi.createTexture({ label: `${label} ${format}`, size: [8, 8], format, usage }));
      const from = make('copies depth from', T.RENDER_ATTACHMENT | T.COPY_SRC), to = make('copies depth to', T.COPY_DST | T.TEXTURE_BINDING | T.RENDER_ATTACHMENT);
      const pipeline = kit.pipeline(`copies ${format}`, solid.module, { buffers: solid.buffers, targets: [],
        depthStencil: { format, depthWriteEnabled: true, depthCompare: 'always' } });
      return { format, from, to, fromView: from.createView(), pipeline, view: to.createView({ aspect: 'depth-only' }) };
    });

    const flat = over(kit, 'copies fetch', {
      declare: ['@group(0) @binding(0) var t: texture_2d<f32>;', 'uniform sampler2D t_0;'],
      wgsl: 'return textureLoad(t, at % vec2u(8u), 0);',
      glsl: 'o = texelFetch(t_0, at % 8, 0);',
      entries: [{ texture: {} }], pairs: { t_0: [0, null] },
    });
    const depthFetch = over(kit, 'copies fetch depth', {
      declare: ['@group(0) @binding(0) var t: texture_depth_2d;', 'uniform sampler2D t_0;'],
      wgsl: 'return vec4f(textureLoad(t, at % vec2u(8u), 0), 0.0, 0.0, 1.0);',
      glsl: 'o = vec4(texelFetch(t_0, at % 8, 0).r, 0.0, 0.0, 1.0);',
      entries: [{ texture: { sampleType: 'depth' } }], pairs: { t_0: [0, null] },
    });
    const blockGroup = flat.group('copies bc1', [blocky.view]);
    const depthGroups = depths.map((d) => depthFetch.group(`copies ${d.format}`, [d.view]));
    const quadsOut = kit.target('copies quads', 16, 8), depthOut = kit.target('copies depths', 16, 8);
    const colored = coloured(kit);
    const drawQuads = kit.pipeline('copies quads', colored.module, { buffers: colored.buffers });
    const layerViews = [0, 1].map((z) => shownLayers.createView({ dimension: '2d', baseArrayLayer: z, arrayLayerCount: 1 }));
    const layerFetches = over(kit, 'copies one layer', {
      declare: ['@group(0) @binding(0) var t: texture_2d_array<f32>;\nstruct P { z: vec4f };\n@group(0) @binding(1) var<uniform> u: P;',
        'uniform sampler2DArray t_0;\nlayout(std140) uniform P_block_0 { vec4 z; };'],
      wgsl: 'return textureLoad(t, at, i32(u.z.x), 0);',
      glsl: 'o = texelFetch(t_0, ivec3(at, int(z.x)), 0);',
      entries: [{ texture: { viewDimension: '2d-array' } }, { buffer: { minBindingSize: 16 } }], pairs: { t_0: [0, null] }, blocks: { P_block_0: 1 },
    });
    const layerGroups = [0, 1].map((z) => layerFetches.group(`copies layer ${z}`,
      [blockyLayers.view, { buffer: kit.buffer(`copies z ${z}`, B.UNIFORM, new Float32Array([z, 0, 0, 0])) }]));

    return {
      outputs: { quads: quadsOut.texture, filled, middle, around, sliced, srgb, blocky: shownBlocks, blockyLayers: shownLayers, depths: depthOut.texture },
      render(encoder) {
        // Buffer to buffer, at an offset on both sides.
        encoder.copyBufferToBuffer(first, 0, vertices, 64, first.size);
        // Buffer to texture: a whole layer, then a box in both layers.
        encoder.copyBufferToTexture({ buffer: whole, offset: 256, bytesPerRow: 256 }, { texture: filled }, [8, 8]);
        encoder.copyBufferToTexture({ buffer: box, offset: 16, bytesPerRow: 256, rowsPerImage: 3 }, { texture: filled, origin: [2, 3, 0] }, [3, 2, 2]);
        // Texture to texture: a box to another place and layer, a small level of both layers, and within one texture.
        encoder.copyTextureToTexture({ texture: source, origin: [1, 2, 0] }, { texture: middle, origin: [2, 1, 1] }, [5, 4]);
        encoder.copyTextureToTexture({ texture: source, mipLevel: 1 }, { texture: middle }, [4, 4, 2]);
        encoder.copyTextureToTexture({ texture: middle }, { texture: middle, origin: [4, 4, 1] }, [4, 4]);
        // Texture to buffer, then back into another texture.
        encoder.copyTextureToBuffer({ texture: filled, origin: [1, 2, 0] }, { buffer: scratch, offset: 512, bytesPerRow: 256, rowsPerImage: 4 }, [4, 3, 2]);
        encoder.copyBufferToTexture({ buffer: scratch, offset: 512, bytesPerRow: 256, rowsPerImage: 4 }, { texture: around, origin: [3, 1, 0] }, [4, 3, 2]);
        // Through a slice of a 3d texture and a face of a cube.
        encoder.copyTextureToTexture({ texture: source, origin: [2, 2, 1] }, { texture: volume, origin: [0, 0, 2] }, [4, 4]);
        encoder.copyTextureToTexture({ texture: volume, origin: [0, 0, 2] }, { texture: cube, origin: [0, 0, 3] }, [4, 4]);
        encoder.copyTextureToTexture({ texture: cube, origin: [0, 0, 3] }, { texture: sliced }, [4, 4]);
        encoder.copyTextureToTexture({ texture: srgbSource }, { texture: srgb }, [8, 8, 2]);
        blocky.copy(encoder);
        blockyLayers.copy(encoder);

        for (const d of depths) {
          const attachment = { view: d.fromView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.25 };
          if (d.format.includes('stencil')) Object.assign(attachment, { stencilLoadOp: 'clear', stencilStoreOp: 'store' });
          const pass = encoder.beginRenderPass({ label: 'copies depth', depthStencilAttachment: attachment });
          pass.setPipeline(d.pipeline);
          pass.setVertexBuffer(0, right);
          pass.draw(6);
          pass.end();
          encoder.copyTextureToTexture({ texture: d.from }, { texture: d.to }, [8, 8]);
        }

        const quads = encoder.beginRenderPass(clearPass('copies quads', quadsOut.view));
        quads.setPipeline(drawQuads);
        quads.setVertexBuffer(0, vertices, 64);
        quads.draw(12);
        quads.end();
        const shown = encoder.beginRenderPass(clearPass('copies blocks', shownBlocks.createView()));
        flat.draw(shown, blockGroup, [0, 0, 8, 8]);
        shown.end();
        layerViews.forEach((view, z) => {
          const pass = encoder.beginRenderPass(clearPass('copies layer', view));
          layerFetches.draw(pass, layerGroups[z], [0, 0, 8, 8]);
          pass.end();
        });
        const out = encoder.beginRenderPass(clearPass('copies depths', depthOut.view));
        depths.forEach((_, i) => depthFetch.draw(out, depthGroups[i], [i * 8, 0, 8, 8]));
        out.end();
      },
    };
  },
};
