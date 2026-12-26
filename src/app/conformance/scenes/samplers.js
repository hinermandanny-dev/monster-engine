// What a sampler does: addressing, magnification and minification filters, the level clamps, the choice of a level from the
// picture's own derivatives, and comparison against depth.
import { BufferUsage as B, TextureUsage as T } from '../../../rhi/types.js';
import { quad, clearPass } from '../kit.js';
import { over, coloured } from './common.js';

const TEXELS = [[[255, 0, 0, 255], [0, 255, 0, 255]], [[0, 0, 255, 255], [255, 255, 255, 255]]];
const LEVELS = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];

// name, addressModeU, addressModeV, magFilter, minFilter
const ADDRESSING = [
  ['clamp', 'clamp-to-edge', 'clamp-to-edge', 'nearest', 'nearest'],
  ['repeat', 'repeat', 'repeat', 'nearest', 'nearest'],
  ['mirror', 'mirror-repeat', 'mirror-repeat', 'nearest', 'nearest'],
  ['smooth clamp', 'clamp-to-edge', 'clamp-to-edge', 'linear', 'linear'],
  ['smooth repeat', 'repeat', 'repeat', 'linear', 'linear'],
  ['repeat across, mirror down', 'repeat', 'mirror-repeat', 'nearest', 'nearest'],
  ['smooth only when larger', 'clamp-to-edge', 'clamp-to-edge', 'linear', 'nearest'],
];
// sampler, the level asked for, what comes back
const LODS = [
  [{ lodMinClamp: 1 }, 0, LEVELS[1]],
  [{ lodMaxClamp: 1 }, 2, LEVELS[1]],
  [{}, 2, LEVELS[2]],
  [{ mipmapFilter: 'linear' }, 0.5, [128, 128, 0, 255]],
  [{ mipmapFilter: 'linear', lodMinClamp: 1.5 }, 0, [0, 128, 128, 255]],
  [{}, 1, LEVELS[1]],
];
// compare, the reference, the result on the left (depth 0.25) and on the right (0.75)
const COMPARES = [['less', 0.5, 0, 1], ['greater', 0.5, 1, 0], ['less-equal', 0.25, 1, 1], ['less', 0.25, 0, 1], ['never', 0.5, 0, 0], ['always', 0.5, 1, 1]];

const wrap = (mode, i, n) => {
  if (mode === 'clamp-to-edge') return Math.max(0, Math.min(n - 1, i));
  if (mode === 'repeat') return ((i % n) + n) % n;
  const m = ((i % (2 * n)) + 2 * n) % (2 * n);
  return m < n ? m : 2 * n - 1 - m;
};
// What sampling the 2x2 texture at (u, v) gives, by the rules both APIs state.
function sample(u, v, modeU, modeV, linear) {
  const at = (x, y) => TEXELS[wrap(modeV, y, 2)][wrap(modeU, x, 2)];
  if (!linear) return at(Math.floor(u * 2), Math.floor(v * 2));
  const x = u * 2 - 0.5, y = v * 2 - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  return [0, 1, 2, 3].map((c) => (at(x0, y0)[c] * (1 - fx) + at(x0 + 1, y0)[c] * fx) * (1 - fy) + (at(x0, y0 + 1)[c] * (1 - fx) + at(x0 + 1, y0 + 1)[c] * fx) * fy);
}

// Row 0: the addressing tiles, 16x16, from -0.5 to 1.5 both ways. Row 1: levels, 8x8. Row 2: comparisons, 16x8.
const probes = [];
ADDRESSING.forEach(([, modeU, modeV, mag], k) => {
  for (let y = 1; y < 16; y += 2) {
    for (let x = 0; x < 16; x += 3) {
      const uv = (i) => ((i + 0.5) / 16) * 2 - 0.5;
      probes.push(['out', k * 16 + x, y, sample(uv(x), uv(y), modeU, modeV, mag === 'linear').map(Math.round), 3]);
    }
  }
});
LODS.forEach(([, , want], k) => probes.push(['out', k * 8 + 3, 19, want, 2]));
// Implicit level: two texels to a pixel is level 1.
probes.push(['out', 51, 19, LEVELS[1], 2]);
COMPARES.forEach(([, , left, right], k) => {
  probes.push(['out', k * 16 + 3, 27, [left * 255, 0, 0, 255]], ['out', k * 16 + 12, 27, [right * 255, 0, 0, 255]]);
});

export default {
  name: 'samplers',
  probes,
  build(kit) {
    const out = kit.target('samplers out', ADDRESSING.length * 16, 32);
    const small = kit.image('samplers 2x2', 2, 2, TEXELS.flat(2)).createView();
    const mips = kit.texture('samplers mips', { size: [4, 4], format: 'rgba8unorm', mipLevelCount: 3, usage: T.TEXTURE_BINDING | T.COPY_DST }, (to) => {
      LEVELS.forEach((colour, mipLevel) => {
        const n = 4 >> mipLevel;
        kit.rhi.queue.writeTexture({ texture: to, mipLevel }, new Uint8Array(Array.from({ length: n * n }, () => colour).flat()), { bytesPerRow: n * 4 }, [n, n]);
      });
    }).createView();
    const depth = kit.keep(kit.rhi.createTexture({ label: 'samplers depth', size: [4, 4], format: 'depth32float', usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT }));
    const solid = coloured(kit, true);
    const paint = kit.pipeline('samplers depth', solid.module, { buffers: solid.buffers, targets: [],
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' } });
    const right = kit.vertices('samplers right half', quad(0, -1, 1, 1, () => [0.75, 0, 0, 0, 1]));
    const sampler = (label, desc) => kit.keep(kit.rhi.createSampler({ label, ...desc }));
    const uniform = (label, numbers) => ({ buffer: kit.buffer(label, B.UNIFORM, new Float32Array(numbers)) });
    const BLOCK = ['struct P { p: vec4f };', 'layout(std140) uniform P_block_0 { vec4 p; };'];
    const bindings = (sampleType, samplerType) => [{ texture: { sampleType } }, { sampler: { type: samplerType } }, { buffer: { minBindingSize: 16 } }];

    const spread = over(kit, 'samplers addressing', {
      declare: [`${BLOCK[0]}
@group(0) @binding(0) var t: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
@group(0) @binding(2) var<uniform> u: P;`, `uniform sampler2D t_0;\n${BLOCK[1]}`],
      wgsl: 'let uv = (vec2f(at % vec2u(16u)) + 0.5) / 16.0 * 2.0 - 0.5;\n  return textureSampleLevel(t, s, uv, u.p.x);',
      glsl: 'vec2 uv = (vec2(at % 16) + 0.5) / 16.0 * 2.0 - 0.5;\n  o = textureLod(t_0, uv, p.x);',
      entries: bindings('float', 'filtering'), pairs: { t_0: [0, 1] }, blocks: { P_block_0: 2 },
    });
    // The level comes from how fast uv moves: half of the texture to a pixel, two texels, level 1.
    const implicit = over(kit, 'samplers implicit', {
      declare: ['@group(0) @binding(0) var t: texture_2d<f32>;\n@group(0) @binding(1) var s: sampler;', 'uniform sampler2D t_0;'],
      wgsl: 'return textureSample(t, s, position.xy * 0.5);',
      glsl: 'o = texture(t_0, gl_FragCoord.xy * 0.5);',
      entries: [{ texture: {} }, { sampler: {} }], pairs: { t_0: [0, 1] },
    });
    const compare = over(kit, 'samplers compare', {
      declare: [`${BLOCK[0]}
@group(0) @binding(0) var t: texture_depth_2d;
@group(0) @binding(1) var s: sampler_comparison;
@group(0) @binding(2) var<uniform> u: P;`, `uniform sampler2DShadow t_0;\n${BLOCK[1]}`],
      wgsl: `let uv = (vec2f(at % vec2u(16u, 8u)) + 0.5) / vec2f(16.0, 8.0);
  return vec4f(textureSampleCompareLevel(t, s, uv, u.p.x), 0.0, 0.0, 1.0);`,
      glsl: `vec2 uv = (vec2(at % ivec2(16, 8)) + 0.5) / vec2(16.0, 8.0);
  o = vec4(texture(t_0, vec3(uv, p.x)), 0.0, 0.0, 1.0);`,
      entries: bindings('depth', 'comparison'), pairs: { t_0: [0, 1] }, blocks: { P_block_0: 2 },
    });

    const addressing = ADDRESSING.map(([name, addressModeU, addressModeV, magFilter, minFilter]) =>
      spread.group(name, [small, sampler(name, { addressModeU, addressModeV, magFilter, minFilter }), uniform(`${name} level`, [0, 0, 0, 0])]));
    const lods = LODS.map(([desc, level], i) => spread.group(`lod ${i}`, [mips, sampler(`lod ${i}`, desc), uniform(`lod ${i}`, [level, 0, 0, 0])]));
    const own = implicit.group('implicit', [mips, sampler('implicit', { addressModeU: 'repeat', addressModeV: 'repeat' })]);
    const depthView = depth.createView();
    const compares = COMPARES.map(([func, reference], i) =>
      compare.group(`compare ${i}`, [depthView, sampler(`compare ${i}`, { compare: func }), uniform(`compare ${i}`, [reference, 0, 0, 0])]));

    return {
      outputs: { out: out.texture },
      render(encoder) {
        const first = encoder.beginRenderPass({ label: 'samplers depth',
          depthStencilAttachment: { view: depthView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.25 } });
        first.setPipeline(paint);
        first.setVertexBuffer(0, right);
        first.draw(6);
        first.end();
        const pass = encoder.beginRenderPass(clearPass('samplers', out.view));
        addressing.forEach((group, i) => spread.draw(pass, group, [i * 16, 0, 16, 16]));
        lods.forEach((group, i) => spread.draw(pass, group, [i * 8, 16, 8, 8]));
        implicit.draw(pass, own, [48, 16, 8, 8]);
        compares.forEach((group, i) => compare.draw(pass, group, [i * 16, 24, 16, 8]));
        pass.end();
      },
    };
  },
};
