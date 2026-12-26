// Every compressed format: a small mip chain written level by level (the rows of level 0 spaced apart, so that they must be
// packed closer), one block of it written again, the last level smaller than a block; then an array and a cube. Every texel
// is fetched and compared with what its block was made of.
import { TextureUsage as T } from '../../../rhi/types.js';
import { formatInfo } from '../../../rhi/formats.js';
import { block } from './blocks.js';
import { over, image, srgbToLinear } from './common.js';

const LINEAR = ['bc1-rgba-unorm', 'bc3-rgba-unorm', 'bc4-r-unorm', 'bc5-rg-unorm', 'bc7-rgba-unorm', 'etc2-rgb8unorm', 'etc2-rgba8unorm',
  'eac-r11unorm', 'eac-rg11unorm', 'astc-4x4-unorm'];
export const COMPRESSED = [...LINEAR, ...['bc1-rgba-unorm', 'bc3-rgba-unorm', 'bc7-rgba-unorm', 'etc2-rgb8unorm', 'etc2-rgba8unorm', 'astc-4x4-unorm']
  .map((f) => `${f}-srgb`)];
const ACROSS = 4, WIDTH = 16, HEIGHT = 8;
// Where level 0 to 3 of an 8x8 texture sit in its tile.
const AT = [[0, 0], [8, 0], [12, 0], [14, 0]];
const LAYERS = 2, FACES = 6;

// A block write: the bytes of blocks numbered `numbers` (across, then down, then layers), rows `spare` bytes apart.
function blocks(format, across, down, numbers, spare = 0) {
  const base = format.replace('-srgb', ''), size = formatInfo(format).bytes, row = across * size + spare;
  const data = new Uint8Array(row * down * (numbers.length / (across * down)));
  numbers.forEach((k, i) => data.set(block(base, k).bytes, Math.floor(i / across) * row + (i % across) * size));
  return { data, row };
}
// The writes of one format's chain. Level 0 is blocks 0 to 3, then block 3 again as block 5, except where writes are whole.
const chain = (format) => {
  const whole = formatInfo(format).wholeLevels;
  return { whole, level0: whole ? [0, 1, 2, 5] : [0, 1, 2, 3], levels: [4, 6, 7] };
};

function expected(format, k, x, y) {
  const value = block(format.replace('-srgb', ''), k).texel(x, y);
  return format.endsWith('-srgb') ? value.map((v, c) => (c < 3 ? srgbToLinear(v) : v)) : value;
}

const rows = Math.ceil(COMPRESSED.length / ACROSS);
const picture = image(ACROSS * WIDTH, (rows + 1) * HEIGHT);
COMPRESSED.forEach((format, i) => {
  const [left, top] = [(i % ACROSS) * WIDTH, Math.floor(i / ACROSS) * HEIGHT], { levels } = chain(format);
  AT.forEach(([x0, y0], level) => {
    const size = 8 >> level;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const k = level ? levels[level - 1] : [0, 1, 2, 5][(y >> 2) * 2 + (x >> 2)];
        picture.set(left + x0 + x, top + y0 + y, 0, expected(format, k, x % 4, y % 4));
      }
    }
  });
});
// Under them: two layers of BC7, 8x8 each, and six faces of BC1, a texel of each block to a pixel.
const last = rows * HEIGHT;
for (let z = 0; z < LAYERS; z++) {
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) picture.set(z * 8 + x, last + y, 0, expected('bc7-rgba-unorm', z * 4 + (y >> 2) * 2 + (x >> 2), x % 4, y % 4));
}
for (let z = 0; z < FACES; z++) {
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) picture.set(LAYERS * 8 + z * 4 + x, last + y, 0, expected('bc1-rgba-unorm', z, x, y));
}

export default {
  name: 'compressed',
  // Where nothing is drawn the target keeps its clear: [0, 0, 0, 0], as the model's texels start.
  probes: picture.probes('out', 2),
  build(kit) {
    const out = kit.target('compressed out', picture.width, picture.height);
    const fetch = over(kit, 'compressed chain', {
      declare: ['@group(0) @binding(0) var t: texture_2d<f32>;', 'uniform sampler2D t_0;'],
      wgsl: `var p = at % vec2u(16u, 8u);
  if (p.x < 8u) { return textureLoad(t, p, 0); }
  if (p.x < 12u && p.y < 4u) { return textureLoad(t, p - vec2u(8u, 0u), 1); }
  if (p.x >= 12u && p.x < 14u && p.y < 2u) { return textureLoad(t, p - vec2u(12u, 0u), 2); }
  if (p.x == 14u && p.y == 0u) { return textureLoad(t, vec2u(0u), 3); }
  return vec4f(0.0);`,
      glsl: `ivec2 p = at % ivec2(16, 8);
  if (p.x < 8) o = texelFetch(t_0, p, 0);
  else if (p.x < 12 && p.y < 4) o = texelFetch(t_0, p - ivec2(8, 0), 1);
  else if (p.x >= 12 && p.x < 14 && p.y < 2) o = texelFetch(t_0, p - ivec2(12, 0), 2);
  else if (p.x == 14 && p.y == 0) o = texelFetch(t_0, ivec2(0), 3);
  else o = vec4(0.0);`,
      entries: [{ texture: {} }], pairs: { t_0: [0, null] },
    });
    const layered = over(kit, 'compressed array', {
      declare: ['@group(0) @binding(0) var t: texture_2d_array<f32>;', 'uniform sampler2DArray t_0;'],
      wgsl: 'return textureLoad(t, at % vec2u(8u), i32(at.x / 8u), 0);',
      glsl: 'o = texelFetch(t_0, ivec3(at % 8, at.x / 8), 0);',
      entries: [{ texture: { viewDimension: '2d-array' } }], pairs: { t_0: [0, null] },
    });
    const cubed = over(kit, 'compressed cube', {
      declare: ['@group(0) @binding(0) var t: texture_cube<f32>;\n@group(0) @binding(1) var s: sampler;', 'uniform samplerCube t_0;'],
      wgsl: `let face = (at.x - 16u) / 4u;
  let c = (vec2f(f32((at.x - 16u) % 4u), f32(at.y % 4u)) + 0.5) / 2.0 - 1.0;
  var d = vec3f(1.0, -c.y, -c.x);
  if (face == 1u) { d = vec3f(-1.0, -c.y, c.x); }
  if (face == 2u) { d = vec3f(c.x, 1.0, c.y); }
  if (face == 3u) { d = vec3f(c.x, -1.0, -c.y); }
  if (face == 4u) { d = vec3f(c.x, -c.y, 1.0); }
  if (face == 5u) { d = vec3f(-c.x, -c.y, -1.0); }
  return textureSampleLevel(t, s, d, 0.0);`,
      glsl: `int face = (at.x - 16) / 4;
  vec2 c = (vec2((at.x - 16) % 4, at.y % 4) + 0.5) / 2.0 - 1.0;
  vec3 d = vec3(1.0, -c.y, -c.x);
  if (face == 1) d = vec3(-1.0, -c.y, c.x);
  if (face == 2) d = vec3(c.x, 1.0, c.y);
  if (face == 3) d = vec3(c.x, -1.0, -c.y);
  if (face == 4) d = vec3(c.x, -c.y, 1.0);
  if (face == 5) d = vec3(-c.x, -c.y, -1.0);
  o = textureLod(t_0, d, 0.0);`,
      entries: [{ texture: { viewDimension: 'cube' } }, { sampler: {} }], pairs: { t_0: [0, 1] },
    });

    const flat = COMPRESSED.map((format) => {
      const { whole, level0, levels } = chain(format);
      const texture = kit.texture(`compressed ${format}`, { size: [8, 8], format, mipLevelCount: 4, usage: T.TEXTURE_BINDING | T.COPY_DST }, (to) => {
        const write = (mipLevel, numbers, across, size, spare, origin = [0, 0]) => {
          const { data, row } = blocks(format, across, across, numbers, spare);
          kit.rhi.queue.writeTexture({ texture: to, mipLevel, origin }, data, { bytesPerRow: row }, [size, size]);
        };
        write(0, level0, 2, 8, 48);
        if (!whole) write(0, [5], 1, 4, 0, [4, 4]);
        levels.forEach((k, i) => write(i + 1, [k], 1, 4, 0));
      });
      return fetch.group(`compressed ${format}`, [texture.createView()]);
    });
    const array = kit.texture('compressed layers', { size: [8, 8, LAYERS], format: 'bc7-rgba-unorm', textureBindingViewDimension: '2d-array',
      usage: T.TEXTURE_BINDING | T.COPY_DST }, (to) => {
      const { data, row } = blocks('bc7-rgba-unorm', 2, 2, [0, 1, 2, 3, 4, 5, 6, 7], 16);
      // A row of blocks to spare under each layer.
      const spaced = new Uint8Array(row * 3 * LAYERS);
      for (let z = 0; z < LAYERS; z++) spaced.set(data.subarray(z * row * 2, (z + 1) * row * 2), z * row * 3);
      kit.rhi.queue.writeTexture({ texture: to }, spaced, { bytesPerRow: row, rowsPerImage: 3 }, [8, 8, LAYERS]);
    });
    const cube = kit.texture('compressed cube', { size: [4, 4, FACES], format: 'bc1-rgba-unorm', textureBindingViewDimension: 'cube',
      usage: T.TEXTURE_BINDING | T.COPY_DST }, (to) => {
      const { data, row } = blocks('bc1-rgba-unorm', 1, 1, [0, 1, 2, 3, 4, 5]);
      kit.rhi.queue.writeTexture({ texture: to }, data, { bytesPerRow: row, rowsPerImage: 1 }, [4, 4, FACES]);
    });
    const nearest = kit.keep(kit.rhi.createSampler({ label: 'nearest' }));
    const arrayGroup = layered.group('compressed layers', [array.createView()]);
    const cubeGroup = cubed.group('compressed cube', [cube.createView(), nearest]);

    return {
      outputs: { out: out.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass({ label: 'compressed', colorAttachments: [{ view: out.view, loadOp: 'clear', storeOp: 'store' }] });
        flat.forEach((group, i) => fetch.draw(pass, group, [(i % ACROSS) * WIDTH, Math.floor(i / ACROSS) * HEIGHT, WIDTH, HEIGHT]));
        layered.draw(pass, arrayGroup, [0, last, LAYERS * 8, 8]);
        cubed.draw(pass, cubeGroup, [LAYERS * 8, last, FACES * 4, 4]);
        pass.end();
      },
    };
  },
};
