// sRGB targets take linear values and store them encoded, blend them in linear light, and are read back by a shader as linear
// again. HDR formats hold what lies above 1, cleared and drawn.
import { quad, floats, clearPass } from '../kit.js';
import { coloured, over, srgbToLinear } from './common.js';

const encode = (v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
const HDR = ['rg11b10ufloat', 'rgba16float', 'r32float', 'rg16float', 'rgb10a2unorm'];
const CLEARED = [2, 3, 4, 1], DRAWN = [6, 0.5, 12, 1];
// What each format keeps of a colour, as it is fetched.
const kept = (format, [r, g, b, a]) => ({ rg11b10ufloat: [r, g, b, 1], rgba16float: [r, g, b, a], r32float: [r, 0, 0, 1],
  rg16float: [r, g, 0, 1], rgb10a2unorm: [Math.min(r, 1), Math.min(g, 1), Math.min(b, 1), a] })[format];

export default {
  name: 'srgb',
  probes: [
    // Cleared: colour encoded, alpha as it is.
    ['out', 2, 2, [encode(0.5), encode(0.25), encode(0.002), 128]],
    // Drawn: the same.
    ['out', 6, 2, [encode(0.2), encode(0.6), encode(0.05), 64]],
    // A quarter of white over black is a quarter of the light, not of the number.
    ['out', 10, 2, [encode(0.25), encode(0.25), encode(0.25), 255]],
    // Decoded again by a fetch.
    ['linear', 2, 2, [srgbToLinear(encode(0.5)) / 255, srgbToLinear(encode(0.25)) / 255, srgbToLinear(encode(0.002)) / 255, 128 / 255], 2 / 255],
    ['linear', 10, 2, [0.25, 0.25, 0.25, 1], 2 / 255],
    ...HDR.flatMap((format, i) => [['hdr', 1, i * 4 + 1, kept(format, CLEARED), 0.01], ['hdr', 6, i * 4 + 1, kept(format, DRAWN), 0.01]]),
  ],
  build(kit) {
    const out = kit.target('srgb out', 16, 4, 'rgba8unorm-srgb', { usage: 1 | 4 | 16 });
    const linear = kit.target('srgb linear', 16, 4, 'rgba16float');
    const hdr = kit.target('srgb hdr', 8, HDR.length * 4, 'rgba16float');
    const { module, buffers } = coloured(kit);
    const half = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } };
    const plain = kit.pipeline('srgb plain', module, { buffers, targets: ['rgba8unorm-srgb'] });
    const mixed = kit.pipeline('srgb mixed', module, { buffers, targets: [{ format: 'rgba8unorm-srgb', blend: half }] });
    const vertices = kit.vertices('srgb shapes', [...quad(-0.5, -1, 0, 1, () => [0.2, 0.6, 0.05, 0.25]), ...quad(0, -1, 0.5, 1, () => [0, 0, 0, 1]),
      ...quad(0, -1, 0.5, 1, () => [1, 1, 1, 0.25]), ...quad(0, -1, 1, 1, () => DRAWN)]);
    const fetch = (label, extra) => over(kit, label, {
      declare: ['@group(0) @binding(0) var t: texture_2d<f32>;', 'uniform sampler2D t_0;'],
      wgsl: `return textureLoad(t, at % textureDimensions(t)${extra}, 0);`,
      glsl: `o = texelFetch(t_0, at % textureSize(t_0, 0)${extra}, 0);`,
      entries: [{ texture: { sampleType: label === 'srgb fetch' ? 'float' : 'unfilterable-float' } }], pairs: { t_0: [0, null] }, target: 'rgba16float',
    });
    const decode = fetch('srgb fetch', ''), raw = fetch('srgb fetch hdr', '');
    const decodeGroup = decode.group('srgb decode', [out.texture.createView()]);
    const textures = HDR.map((format) => {
      const texture = kit.target(`srgb ${format}`, 8, 4, format, { usage: 4 | 16 });
      const pipeline = kit.pipeline(`srgb ${format}`, module, { buffers, targets: [format] });
      return { ...texture, pipeline, group: raw.group(`srgb ${format}`, [texture.view]) };
    });
    return {
      outputs: { out: out.texture, linear: linear.texture, hdr: hdr.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('srgb', out.view, [0.5, 0.25, 0.002, 0.5]));
        pass.setVertexBuffer(0, vertices);
        pass.setPipeline(plain);
        pass.draw(12);
        pass.setPipeline(mixed);
        pass.draw(6, 1, 12);
        pass.end();
        const read = encoder.beginRenderPass(clearPass('srgb decoded', linear.view));
        decode.draw(read, decodeGroup, [0, 0, 16, 4]);
        read.end();
        for (const t of textures) {
          const drawn = encoder.beginRenderPass(clearPass('srgb bright', t.view, CLEARED));
          drawn.setVertexBuffer(0, vertices);
          drawn.setPipeline(t.pipeline);
          drawn.draw(6, 1, 18);
          drawn.end();
        }
        const shown = encoder.beginRenderPass(clearPass('srgb shown', hdr.view));
        textures.forEach((t, i) => raw.draw(shown, t.group, [0, i * 4, 8, 4]));
        shown.end();
      },
    };
  },
};
