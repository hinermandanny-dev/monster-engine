// Four targets at once, of four kinds, each cleared to its own value and written by one draw; then each with its own write mask
// and blend state, which a driver that used the first target's for all would show.
import { quad, floats } from '../kit.js';

const FORMATS = ['rgba8unorm', 'rgba16float', 'r32float', 'rgba8uint'];
const CLEARS = [[0.2, 0.4, 0.6, 1], [-1.5, 3, 0.25, 1], [7.5, 0, 0, 0], [9, 8, 7, 6]];
// Left half after the first pass, and after the second, where the first target takes red only, the second adds, the third
// takes nothing and the fourth green only. The right half keeps the clear until the second pass, which covers everything.
const PROBES = [
  ['t0', 2, 2, [255, 128, 0, 255]], ['t0', 12, 2, [255, 102, 153, 255]],
  ['t1', 2, 2, [6, -2.5, 100.75, 2]], ['t1', 12, 2, [0.5, 2.5, 100.25, 2]],
  ['t2', 2, 2, [1000.5, 0, 0, 1], 0], ['t2', 12, 2, [7.5, 0, 0, 1], 0],
  ['t3', 2, 2, [1, 201, 3, 4], 0], ['t3', 12, 2, [9, 201, 7, 6], 0],
  // What the first pass left, seen before the second narrowed anything.
  ['first', 2, 2, [255, 128, 0, 255]], ['first', 12, 2, [51, 102, 153, 255]],
];

function module(kit, label, color, values) {
  const [a, b, c, d] = values;
  return kit.shader(label, {
    wgsl: `
struct O { @location(0) a: vec4f, @location(1) b: vec4f, @location(2) c: vec4f, @location(3) d: vec4u };
@vertex fn vs(@location(0) p: vec2f) -> @builtin(position) vec4f { return vec4f(p, 0.0, 1.0); }
@fragment fn fs() -> O { return O(vec4f(${a}), vec4f(${b}), vec4f(${c}), vec4u(${d.map((v) => `${v}u`)})); }`,
    vertex: 'layout(location=0) in vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }',
    fragment: `
layout(location=0) out vec4 a;
layout(location=1) out vec4 b;
layout(location=2) out vec4 c;
layout(location=3) out highp uvec4 d;
void main() { a = vec4(${a.map(f)}); b = vec4(${b.map(f)}); c = vec4(${c.map(f)}); d = uvec4(${d.map((v) => `${v}u`)}); }`,
  });
  function f(v) { return Number.isInteger(v) ? `${v}.0` : `${v}`; }
}

export default {
  name: 'targets',
  probes: PROBES,
  tolerance: { t2: 0 },
  build(kit) {
    const targets = FORMATS.map((format, i) => kit.target(`targets ${i}`, 16, 16, format));
    const first = kit.keep(kit.rhi.createTexture({ label: 'targets first', size: [16, 16], format: 'rgba8unorm', usage: 1 | 2 }));
    const added = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } };
    const pipeline = (label, source, states) => kit.pipeline(label, source, { buffers: floats(2), targets: FORMATS.map((format, i) => ({ format, ...states[i] })) });
    const write = pipeline('targets write', module(kit, 'targets write', 0, [[1, 0.5, 0, 1], [4, -2, 0.75, 1], [1000.5, 0, 0, 0], [1, 2, 3, 4]]), [{}, {}, {}, {}]);
    const masked = pipeline('targets masked', module(kit, 'targets masked', 1, [[1, 0, 0, 0], [2, -0.5, 100, 1], [55, 55, 55, 55], [200, 201, 202, 203]]),
      [{ writeMask: 1 }, { blend: added }, { writeMask: 0 }, { writeMask: 2 }]);
    const vertices = kit.vertices('targets shapes', [...quad(-1, -1, 0, 1), ...quad(-1, -1, 1, 1)]);
    const attach = (loadOp) => targets.map((t, i) => ({ view: t.view, loadOp, storeOp: 'store', clearValue: CLEARS[i] }));
    return {
      outputs: { t0: targets[0].texture, t1: targets[1].texture, t2: targets[2].texture, t3: targets[3].texture, first },
      render(encoder) {
        const one = encoder.beginRenderPass({ label: 'targets cleared', colorAttachments: attach('clear') });
        one.setPipeline(write);
        one.setVertexBuffer(0, vertices);
        one.draw(6);
        one.end();
        encoder.copyTextureToTexture({ texture: targets[0].texture }, { texture: first }, [16, 16]);
        const two = encoder.beginRenderPass({ label: 'targets masked', colorAttachments: attach('load') });
        two.setPipeline(masked);
        two.setVertexBuffer(0, vertices);
        two.draw(6, 1, 6);
        two.end();
      },
    };
  },
};
