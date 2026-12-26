// Depth bias on each depth format: a surface drawn again over itself wins under `greater` only when biased towards the
// viewer, and loses under `greater-equal` when biased away; a slope bias moves a tilted surface and leaves a flat one.
import { quad, clearPass } from '../kit.js';
import { coloured } from './common.js';

const FORMATS = ['depth16unorm', 'depth24plus', 'depth32float', 'depth24plus-stencil8', 'depth32float-stencil8'];
const RED = [1, 0, 0, 1], GREEN = [0, 1, 0, 1];
const red = [255, 0, 0, 255], green = [0, 255, 0, 255];
// [name, state of the second draw, whether the surface is tilted, the colour left]
const CASES = [
  ['unbiased loses under greater', {}, false, red],
  ['biased forward wins', { depthBias: 64 }, false, green],
  ['biased back loses', { depthCompare: 'greater-equal', depthBias: -64 }, false, red],
  ['unbiased wins under greater-equal', { depthCompare: 'greater-equal' }, false, green],
  ['slope forward wins on a tilt', { depthBiasSlopeScale: 2 }, true, green],
  ['slope back loses on a tilt', { depthCompare: 'greater-equal', depthBiasSlopeScale: -2 }, true, red],
  ['slope leaves a flat surface', { depthBiasSlopeScale: 8 }, false, red],
];
const CELL = 8;

export default {
  name: 'bias',
  probes: FORMATS.flatMap((_, f) => CASES.flatMap(([, , , want], i) =>
    [['out', i * CELL + 2, f * CELL + 2, want, 0], ['out', i * CELL + 5, f * CELL + 6, want, 0]])),
  build(kit) {
    const out = kit.target('bias out', CASES.length * CELL, FORMATS.length * CELL, 'rgba8unorm', { usage: 1 | 2 });
    const { module, buffers } = coloured(kit, true);
    // Flat at 0.5; tilted from 0.2 at the left to 0.8 at the right.
    const flat = (color) => quad(-1, -1, 1, 1, () => [0.5, ...color]);
    const tilted = (color) => quad(-1, -1, 1, 1, (u) => [0.2 + 0.6 * u, ...color]);
    const vertices = kit.vertices('bias surfaces', [...flat(RED), ...flat(GREEN), ...tilted(RED), ...tilted(GREEN)]);
    const rows = FORMATS.map((format) => {
      const colour = kit.target(`bias colour ${format}`, CASES.length * CELL, CELL);
      const depth = kit.target(`bias depth ${format}`, CASES.length * CELL, CELL, format, { usage: 16 });
      const pipeline = (label, state) => kit.pipeline(`bias ${format} ${label}`, module,
        { buffers, depthStencil: { format, depthWriteEnabled: true, depthCompare: 'greater', ...state } });
      return { format, colour, depth, first: pipeline('first', {}), second: CASES.map(([name, state]) => pipeline(name, state)) };
    });
    return {
      outputs: { out: out.texture },
      render(encoder) {
        rows.forEach((row, n) => {
          const attachment = { view: row.depth.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 };
          if (row.format.includes('stencil')) Object.assign(attachment, { stencilLoadOp: 'clear', stencilStoreOp: 'store' });
          const pass = encoder.beginRenderPass({ ...clearPass('bias', row.colour.view), depthStencilAttachment: attachment });
          pass.setVertexBuffer(0, vertices);
          CASES.forEach(([, , tilt], i) => {
            pass.setViewport(i * CELL, 0, CELL, CELL);
            pass.setPipeline(row.first);
            pass.draw(6, 1, tilt ? 12 : 0);
            pass.setPipeline(row.second[i]);
            pass.draw(6, 1, tilt ? 18 : 6);
          });
          pass.end();
          encoder.copyTextureToTexture({ texture: row.colour.texture }, { texture: out.texture, origin: [0, n * CELL] }, [CASES.length * CELL, CELL]);
        });
      },
    };
  },
};
