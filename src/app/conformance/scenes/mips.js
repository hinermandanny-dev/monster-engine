// Mip levels as generateMipmaps makes them, every level read back and probed against the same box filter done here: even and
// odd sizes, a chain down to one texel, arrays, cubes, 3d, sRGB in linear light, and float formats that do not filter.
import { TextureUsage as T } from '../../../rhi/types.js';
import { mipSize } from '../../../rhi/formats.js';

// [name, format, width, height, layers or slices, what it is bound as]
export const CASES = [
  ['even', 'rgba8unorm', 8, 4, 1, '2d'],
  ['odd', 'rgba8unorm', 7, 5, 1, '2d'],
  ['line', 'rgba8unorm', 9, 1, 1, '2d'],
  ['srgb', 'rgba8unorm-srgb', 6, 5, 1, '2d'],
  ['array', 'rgba8unorm', 6, 3, 3, '2d-array'],
  ['cube', 'rgba8unorm', 5, 5, 6, 'cube'],
  ['volume', 'rgba8unorm', 5, 3, 7, '3d'],
  ['bright', 'rgba16float', 5, 5, 1, '2d'],
  ['single', 'r32float', 3, 7, 1, '2d'],
];
const CHANNELS = 4;
const levelsOf = ([, , width, height, layers, shape]) => 32 - Math.clz32(Math.max(width, height, shape === '3d' ? layers : 1));

// The first level: far from smooth, so that another filter gives other numbers. Bytes, or for float formats values past 1.
function texel(format, x, y, z) {
  const n = [(x * 97 + y * 31 + z * 53) % 256, (x * 13 + y * 151 + z * 89 + 40) % 256, ((x ^ y ^ z) & 1) * 255, (255 - x * 23 - y * 17 - z * 29) & 255];
  if (format === 'r32float') return [n[0] / 16, 0, 0, 1];
  if (format === 'rgba16float') return [n[0] / 32, n[1] / 64, n[2] / 255, 1];
  return n;
}

// The weights of the texels that make texel i, along an axis of n.
export function weights(n, i) {
  if (n === 1) return [[0, 1]];
  if (n % 2 === 0) return [[2 * i, 0.5], [2 * i + 1, 0.5]];
  const m = (n - 1) / 2;
  return [[2 * i, (m - i) / n], [2 * i + 1, m / n], [2 * i + 2, (i + 1) / n]];
}

const float = (format) => format.includes('float');
const srgb = (format) => format.endsWith('-srgb');
const linearOf = (format, value, c) => (float(format) ? value : srgb(format) && c < 3 ? srgbToLinearExact(value) : value / 255);
const srgbToLinearExact = (byte) => (byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4);
const storedOf = (format, v, c) => {
  if (float(format)) return v;
  return Math.round(255 * (srgb(format) && c < 3 ? (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055) : v));
};

// Every level of a case as { width, height, depth, at: values[z][y][x] }, each made from the one above as it is stored.
export function chain(c) {
  const [, format, width, height, layers, shape] = c, volume = shape === '3d';
  const level = (w, h, d, f) => ({ width: w, height: h, depth: d,
    at: Array.from({ length: d }, (_, z) => Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => f(x, y, z)))) });
  const list = [level(width, height, layers, (x, y, z) => texel(format, x, y, z))];
  for (let l = 1; l < levelsOf(c); l++) {
    const from = list[l - 1];
    list.push(level(mipSize(width, l), mipSize(height, l), volume ? mipSize(layers, l) : layers, (x, y, z) => {
      const sum = new Array(CHANNELS).fill(0);
      for (const [k, wz] of volume ? weights(from.depth, z) : [[z, 1]]) {
        for (const [j, wy] of weights(from.height, y)) {
          for (const [i, wx] of weights(from.width, x)) {
            for (let n = 0; n < CHANNELS; n++) sum[n] += wx * wy * wz * linearOf(format, from.at[k][j][i][n], n);
          }
        }
      }
      return sum.map((v, n) => storedOf(format, v, n));
    }));
  }
  return list;
}

const probes = CASES.flatMap((c) => chain(c).slice(1).flatMap((level, l) => level.at.flatMap((slice, z) => slice.flatMap((row, y) =>
  row.map((value, x) => [`${c[0]} ${l + 1}`, x, z * level.height + y, value, float(c[1]) ? 0.01 : 1])))));

export default {
  name: 'mips',
  probes,
  build(kit) {
    const textures = CASES.map((c) => {
      const [name, format, width, height, layers, shape] = c, levels = levelsOf(c);
      const values = chain(c)[0].at.flat(3);
      const data = format === 'r32float' ? new Float32Array(values.filter((_, i) => i % 4 === 0))
        : format === 'rgba16float' ? halves(values) : new Uint8Array(values);
      const bytes = data.byteLength / (width * height * layers);
      const texture = kit.texture(`mips ${name}`, { size: [width, height, layers], format, mipLevelCount: levels, mipmaps: true,
        textureBindingViewDimension: shape, dimension: shape === '3d' ? '3d' : '2d', usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT | T.COPY_DST | T.COPY_SRC },
      (to) => kit.rhi.queue.writeTexture({ texture: to }, data, { bytesPerRow: width * bytes, rowsPerImage: height }, [width, height, layers]));
      return { name, texture, levels };
    });
    return {
      outputs: Object.fromEntries(textures.flatMap(({ name, texture, levels }) =>
        Array.from({ length: levels - 1 }, (_, l) => [`${name} ${l + 1}`, { texture, mipLevel: l + 1 }]))),
      render(encoder) {
        for (const { texture } of textures) encoder.generateMipmaps(texture);
      },
    };
  },
};

// Half floats of values that they hold exactly enough.
function halves(values) {
  const out = new Uint16Array(values.length), bits = new Uint32Array(1), one = new Float32Array(bits.buffer);
  values.forEach((v, i) => {
    one[0] = v;
    const exponent = ((bits[0] >>> 23) & 255) - 112;
    out[i] = exponent <= 0 ? 0 : (exponent << 10) | ((bits[0] >>> 13) & 1023);
  });
  return out;
}
