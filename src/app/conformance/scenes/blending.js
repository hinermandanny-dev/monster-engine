// Every blend factor on either side, every operation, colour and alpha apart, the write masks and the blend constant: one cell
// each, probed against the same arithmetic done here. And an HDR target, where sums pass 1.
import { quad, floats, clearPass } from '../kit.js';
import { coloured } from './common.js';

const SRC = [0.6, 0.4, 0.2, 0.7], DST = [0.3, 0.5, 0.9, 0.4], CONSTANT = [0.2, 0.8, 0.5, 0.25];
const FACTORS = ['zero', 'one', 'src', 'one-minus-src', 'src-alpha', 'one-minus-src-alpha', 'dst', 'one-minus-dst', 'dst-alpha',
  'one-minus-dst-alpha', 'src-alpha-saturated', 'constant', 'one-minus-constant'];

function factor(name, c, s, d, k) {
  switch (name) {
    case 'zero': return 0;
    case 'one': return 1;
    case 'src': return s[c];
    case 'one-minus-src': return 1 - s[c];
    case 'src-alpha': return s[3];
    case 'one-minus-src-alpha': return 1 - s[3];
    case 'dst': return d[c];
    case 'one-minus-dst': return 1 - d[c];
    case 'dst-alpha': return d[3];
    case 'one-minus-dst-alpha': return 1 - d[3];
    case 'src-alpha-saturated': return c === 3 ? 1 : Math.min(s[3], 1 - d[3]);
    case 'constant': return k[c];
    default: return 1 - k[c];
  }
}
const OPERATIONS = {
  add: (s, d) => s + d, subtract: (s, d) => s - d, 'reverse-subtract': (s, d) => d - s, min: Math.min, max: Math.max,
};
const part = (operation = 'add', srcFactor = 'one', dstFactor = 'zero') => ({ operation, srcFactor, dstFactor });
export function blended(blend, mask = 15, k = CONSTANT, s = SRC, d = DST) {
  return [0, 1, 2, 3].map((c) => {
    if (!(mask & (1 << c))) return d[c];
    const p = c === 3 ? blend.alpha : blend.color;
    // min and max take the values as they are.
    return OPERATIONS[p.operation](s[c] * factor(p.srcFactor, c, s, d, k), d[c] * factor(p.dstFactor, c, s, d, k));
  });
}

const CASES = [
  ...FACTORS.map((f) => ({ blend: { color: part('add', f, 'zero'), alpha: part('add', f, 'zero') } })),
  ...FACTORS.map((f) => ({ blend: { color: part('add', 'zero', f), alpha: part('add', 'zero', f) } })),
  ...Object.keys(OPERATIONS).map((o) => ({ blend: { color: part(o, 'one', 'one'), alpha: part(o, 'one', 'one') } })),
  // Colour and alpha each their own.
  { blend: { color: part('add', 'src-alpha', 'one-minus-src-alpha'), alpha: part('reverse-subtract', 'one', 'one') } },
  { blend: { color: part('subtract', 'one', 'one'), alpha: part('max', 'one', 'one') } },
  { blend: { color: part('add', 'one', 'one-minus-src-alpha'), alpha: part('add', 'zero', 'one') } },
  ...[1, 2, 4, 8, 5].map((mask) => ({ blend: { color: part(), alpha: part() }, mask })),
  // The constant is what was last set.
  { blend: { color: part('add', 'constant', 'zero'), alpha: part('add', 'constant', 'zero') }, constant: [1, 0.5, 0, 1] },
];
const ACROSS = 8, CELL = 4;
const bytes = (values) => values.map((v) => Math.round(255 * Math.max(0, Math.min(1, v))));
const cell = (i) => [(i % ACROSS) * CELL, Math.floor(i / ACROSS) * CELL];

export default {
  name: 'blending',
  probes: [
    ...CASES.map((c, i) => ['out', cell(i)[0] + 1, cell(i)[1] + 2, bytes(blended(c.blend, c.mask, c.constant)), 2]),
    // Sums and differences that leave 0..1 stay as they are in a float target.
    ['hdr', 2, 2, [4, 8, 16, 2]], ['hdr', 9, 2, [-2, -4, -8, -1]],
    // Nor is the constant clamped for a float target.
    ['hdr', 13, 2, [4, -4, 4, 3]],
  ],
  build(kit) {
    const rows = Math.ceil(CASES.length / ACROSS);
    const out = kit.target('blending out', ACROSS * CELL, rows * CELL), hdr = kit.target('blending hdr', 16, 4, 'rgba16float');
    const { module, buffers } = coloured(kit);
    const plain = kit.pipeline('blending plain', module, { buffers });
    const pipelines = CASES.map((c, i) => kit.pipeline(`blending ${i}`, module,
      { buffers, targets: [{ format: 'rgba8unorm', blend: c.blend, writeMask: c.mask ?? 15 }] }));
    const both = (operation) => ({ color: part(operation, 'one', 'one'), alpha: part(operation, 'one', 'one') });
    const sum = kit.pipeline('blending hdr sum', module, { buffers, targets: [{ format: 'rgba16float', blend: both('add') }] });
    const difference = kit.pipeline('blending hdr difference', module, { buffers, targets: [{ format: 'rgba16float', blend: both('reverse-subtract') }] });
    const scaled = { color: part('add', 'constant', 'zero'), alpha: part('add', 'constant', 'zero') };
    const times = kit.pipeline('blending hdr constant', module, { buffers, targets: [{ format: 'rgba16float', blend: scaled }] });
    const all = (color) => quad(-1, -1, 1, 1, () => color);
    const vertices = kit.vertices('blending colours', [...all(DST), ...all(SRC), ...all([2, 4, 8, 1])]);
    return {
      outputs: { out: out.texture, hdr: hdr.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('blending', out.view));
        pass.setVertexBuffer(0, vertices);
        CASES.forEach((c, i) => {
          pass.setViewport(...cell(i), CELL, CELL);
          pass.setPipeline(plain);
          pass.draw(6);
          pass.setBlendConstant(c.constant ?? CONSTANT);
          pass.setPipeline(pipelines[i]);
          pass.draw(6, 1, 6);
        });
        pass.end();
        const bright = encoder.beginRenderPass(clearPass('blending bright', hdr.view, [2, 4, 8, 1]));
        bright.setVertexBuffer(0, vertices);
        bright.setViewport(0, 0, 8, 4);
        bright.setPipeline(sum);
        bright.draw(6, 1, 12);
        bright.setViewport(8, 0, 4, 4);
        // Twice: 2 4 8 1 less itself is nothing, less itself again is below nothing.
        bright.setPipeline(difference);
        bright.draw(6, 1, 12);
        bright.draw(6, 1, 12);
        bright.setViewport(12, 0, 4, 4);
        bright.setPipeline(times);
        bright.setBlendConstant([2, -1, 0.5, 3]);
        bright.draw(6, 1, 12);
        bright.end();
      },
    };
  },
};
