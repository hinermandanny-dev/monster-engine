// Every format a shader can read: a 4x4 texture of its own bytes (rows padded), fetched texel by texel into a float target.
// Depth formats cannot be written; theirs are cleared and fetched.
import { TextureUsage as T } from '../../../rhi/types.js';
import { over, srgbToLinear } from './common.js';

// The bytes of a half; every value used here is exact in one.
function half(value) {
  const bits = new Uint32Array(new Float32Array([value]).buffer)[0];
  return value === 0 ? 0 : ((bits >>> 16) & 0x8000) | ((((bits >>> 23) & 255) - 112) << 10) | ((bits >>> 13) & 0x3ff);
}
// rg11b10's unsigned floats: five bits of exponent over `bits` of mantissa.
function small(value, bits) {
  if (!value) return 0;
  const e = Math.floor(Math.log2(value));
  return ((e + 15) << bits) | Math.round((value / 2 ** e - 1) * 2 ** bits);
}
const channelsOf = (format) => ({ r: 1, rg: 2, rgb: 3, rgba: 4 })[/^(rgba|rgb|rg|r)/.exec(format)[0]];
const fill = (values, rest) => [...values, ...rest.slice(values.length)];
const STEPS = [0, 0.25, 0.5, 1, 1.5, 2, 3, 4];

// -> [bytes of texel i, what a shader reads there]
function texel(format, i) {
  const n = channelsOf(format), each = (f) => Array.from({ length: n }, (_, c) => f(c));
  if (format === 'rgb10a2unorm') {
    const r = (i * 61 + 5) & 1023, g = (i * 97 + 300) & 1023, b = (i * 43 + 700) & 1023, a = i & 3;
    return [new Uint8Array(Uint32Array.of(r | (g << 10) | (b << 20) | (a << 30)).buffer), [r / 1023, g / 1023, b / 1023, a / 3]];
  }
  if (format === 'rg11b10ufloat') {
    const r = STEPS[i & 7], g = STEPS[(i + 3) & 7], b = STEPS[(i + 5) & 7];
    return [new Uint8Array(Uint32Array.of(small(r, 6) | (small(g, 6) << 11) | (small(b, 5) << 22)).buffer), [r, g, b, 1]];
  }
  if (format.endsWith('uint')) {
    const bits = Number(/\d+/.exec(format)[0]), Type = { 8: Uint8Array, 16: Uint16Array, 32: Uint32Array }[bits];
    // Wide enough that the high bytes are not zero.
    const values = each((c) => i * 11 + c * 67 + 1 + (bits > 8 ? (i + 1) << (bits - 8) : 0));
    const mix = (v) => (v ^ (v >>> 8) ^ (v >>> 16)) & 255;
    const typed = Type.from(values);
    return [new Uint8Array(typed.buffer), fill(Array.from(typed), [0, 0, 0, 1]).map((v) => mix(v) / 255)];
  }
  if (format.endsWith('float')) {
    const values = each((c) => (i - 6) / 4 + c * 0.125);
    const bytes = format.includes('32') ? new Float32Array(values) : Uint16Array.from(values, half);
    return [new Uint8Array(bytes.buffer), fill(values, [0, 0, 0, 1])];
  }
  if (format.endsWith('snorm')) {
    const values = each((c) => ((i * 29 + c * 61) % 255) - 127);
    return [new Uint8Array(Int8Array.from(values).buffer), values.map((v) => v / 127)];
  }
  const values = each((c) => (i * 13 + c * 61 + 7) & 255);
  const read = format.endsWith('-srgb') ? values.map((v, c) => (c < 3 ? srgbToLinear(v) : v)) : values;
  return [Uint8Array.from(values), fill(read.map((v) => v / 255), [0, 0, 0, 1])];
}

export const COLOR = ['r8unorm', 'rg8unorm', 'rgba8unorm', 'rgba8unorm-srgb', 'rgba8snorm', 'rgb10a2unorm', 'rg11b10ufloat', 'r16float', 'rg16float',
  'rgba16float', 'r32float', 'rg32float', 'rgba32float', 'r8uint', 'r16uint', 'r32uint', 'rg32uint', 'rgba8uint', 'rgba16uint', 'rgba32uint'];
export const DEPTH = ['depth16unorm', 'depth24plus', 'depth24plus-stencil8', 'depth32float', 'depth32float-stencil8'];
const ACROSS = 5;
const tile = (i) => [(i % ACROSS) * 4, Math.floor(i / ACROSS) * 4, 4, 4];

const probes = [];
[...COLOR, ...DEPTH].forEach((format, k) => {
  const [x, y] = tile(k);
  for (let i = 0; i < 16; i++) {
    const want = k < COLOR.length ? texel(format, i)[1] : [0.125 * (k - COLOR.length + 1), 0, 0, 1];
    // sRGB is decoded by the driver, which may round; everything else is exact.
    probes.push(['out', x + (i % 4), y + (i >> 2), want, format.endsWith('srgb') ? 2 / 255 : undefined]);
  }
});

export default {
  name: 'formats',
  probes,
  build(kit) {
    const out = kit.target('formats out', ACROSS * 4, ACROSS * 4, 'rgba16float');
    const plain = over(kit, 'formats float', {
      declare: ['@group(0) @binding(0) var t: texture_2d<f32>;', 'uniform sampler2D t_0;'],
      wgsl: 'return textureLoad(t, at % vec2u(4u), 0);',
      glsl: 'o = texelFetch(t_0, at % 4, 0);',
      entries: [{ texture: { sampleType: 'unfilterable-float' } }], pairs: { t_0: [0, null] }, target: 'rgba16float',
    });
    const whole = over(kit, 'formats uint', {
      declare: ['@group(0) @binding(0) var t: texture_2d<u32>;', 'uniform usampler2D t_0;'],
      wgsl: `let v = textureLoad(t, at % vec2u(4u), 0);
  return vec4f((v ^ (v >> vec4u(8u)) ^ (v >> vec4u(16u))) & vec4u(255u)) / 255.0;`,
      glsl: `uvec4 v = texelFetch(t_0, at % 4, 0);
  o = vec4((v ^ (v >> 8u) ^ (v >> 16u)) & 255u) / 255.0;`,
      entries: [{ texture: { sampleType: 'uint' } }], pairs: { t_0: [0, null] }, target: 'rgba16float',
    });
    const deep = over(kit, 'formats depth', {
      declare: ['@group(0) @binding(0) var t: texture_depth_2d;', 'uniform sampler2D t_0;'],
      wgsl: 'return vec4f(textureLoad(t, at % vec2u(4u), 0), 0.0, 0.0, 1.0);',
      glsl: 'o = vec4(texelFetch(t_0, at % 4, 0).r, 0.0, 0.0, 1.0);',
      entries: [{ texture: { sampleType: 'depth' } }], pairs: { t_0: [0, null] }, target: 'rgba16float',
    });

    const color = COLOR.map((format) => {
      const [first] = texel(format, 0), bytes = first.length, row = 4 * bytes + 2 * bytes;
      const data = new Uint8Array(row * 4);
      for (let i = 0; i < 16; i++) data.set(texel(format, i)[0], (i >> 2) * row + (i % 4) * bytes);
      const texture = kit.texture(`formats ${format}`, { size: [4, 4], format, usage: T.TEXTURE_BINDING | T.COPY_DST },
        (to) => kit.rhi.queue.writeTexture({ texture: to }, data, { bytesPerRow: row }, [4, 4]));
      const by = format.endsWith('uint') ? whole : plain;
      return { by, group: by.group(`formats ${format}`, [texture.createView()]) };
    });
    const depth = DEPTH.map((format) => {
      const texture = kit.keep(kit.rhi.createTexture({ label: `formats ${format}`, size: [4, 4], format, usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT }));
      return { view: texture.createView(), stencil: format.includes('stencil'),
        group: deep.group(`formats ${format}`, [texture.createView({ aspect: 'depth-only' })]) };
    });

    return {
      outputs: { out: out.texture },
      render(encoder) {
        depth.forEach((d, i) => {
          const attachment = { view: d.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.125 * (i + 1) };
          if (d.stencil) Object.assign(attachment, { stencilLoadOp: 'clear', stencilStoreOp: 'store' });
          encoder.beginRenderPass({ label: 'formats depth', depthStencilAttachment: attachment }).end();
        });
        const pass = encoder.beginRenderPass({ label: 'formats', colorAttachments: [{ view: out.view, loadOp: 'clear', storeOp: 'store' }] });
        color.forEach((c, i) => c.by.draw(pass, c.group, tile(i)));
        depth.forEach((d, i) => deep.draw(pass, d.group, tile(COLOR.length + i)));
        pass.end();
      },
    };
  },
};
