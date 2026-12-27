// Stencil: every operation, the comparisons, both masks, both faces, and what a failed depth test does; on both formats that
// have one. Each cell is brought to a value, tested once, and then shows green where the stencil holds what it should, asked in
// a later pass that loads what the first stored.
import { quad, loadPass } from '../kit.js';
import { coloured } from './common.js';

const FORMATS = ['depth24plus-stencil8', 'depth32float-stencil8'];
const op = (passOp, more = {}) => ({ compare: 'always', passOp, ...more });
// [name, value before, state of the test draw, reference, value after]. Extra: front/back apart, masks, depth, winding.
const CASES = [
  { name: 'keep', from: 5, face: op('keep'), ref: 9, to: 5 },
  { name: 'replace', from: 5, face: op('replace'), ref: 9, to: 9 },
  { name: 'zero', from: 5, face: op('zero'), ref: 9, to: 0 },
  { name: 'invert', from: 5, face: op('invert'), ref: 9, to: 250 },
  { name: 'increment', from: 5, face: op('increment-clamp'), to: 6 },
  { name: 'increment at the top', from: 255, face: op('increment-clamp'), to: 255 },
  { name: 'decrement', from: 5, face: op('decrement-clamp'), to: 4 },
  { name: 'decrement at the bottom', from: 0, face: op('decrement-clamp'), to: 0 },
  { name: 'increment round', from: 255, face: op('increment-wrap'), to: 0 },
  { name: 'decrement round', from: 0, face: op('decrement-wrap'), to: 255 },
  { name: 'fail', from: 5, face: { compare: 'never', failOp: 'replace' }, ref: 7, to: 7 },
  { name: 'depth fail', from: 5, face: op('keep', { depthFailOp: 'replace' }), ref: 7, to: 7, z: 0.25 },
  // The comparison is of the reference with what is stored: 4 < 5 passes, 6 < 5 does not.
  { name: 'less passes', from: 5, face: { compare: 'less', passOp: 'replace', failOp: 'zero' }, ref: 4, to: 4 },
  { name: 'less fails', from: 5, face: { compare: 'less', passOp: 'replace', failOp: 'zero' }, ref: 6, to: 0 },
  { name: 'greater passes', from: 5, face: { compare: 'greater', passOp: 'invert' }, ref: 6, to: 250 },
  { name: 'read mask', from: 0x35, face: { compare: 'equal', passOp: 'invert' }, ref: 0x05, read: 0x0f, to: 0xca },
  { name: 'write mask', from: 0xff, face: op('zero'), write: 0x0f, to: 0xf0 },
  { name: 'front face', from: 5, face: op('replace'), back: op('invert'), ref: 9, to: 9 },
  { name: 'back face', from: 5, face: op('replace'), back: op('invert'), ref: 9, to: 250, turned: true },
  // Nothing drawn here: what the clear left.
  { name: 'cleared', from: null, to: 33 },
];
// The cell after the last is asked for a value it does not hold, and must show nothing. The one after that holds 0 and is
// asked first of all in the second pass, before any reference is set there: every pass starts with a reference of 0.
const ACROSS = 5, CELL = 4, ROWS = Math.ceil((CASES.length + 2) / ACROSS);
const cell = (i, f) => [(i % ACROSS) * CELL, (f * ROWS + Math.floor(i / ACROSS)) * CELL];
const GREEN = [0, 255, 0, 255], BLACK = [0, 0, 0, 255];

export default {
  name: 'stencil',
  probes: FORMATS.flatMap((_, f) => [
    ...CASES.map((c, i) => ['out', cell(i, f)[0] + 1, cell(i, f)[1] + 2, GREEN, 0]),
    ['out', cell(CASES.length, f)[0] + 1, cell(CASES.length, f)[1] + 2, BLACK, 0],
    ['out', cell(CASES.length + 1, f)[0] + 1, cell(CASES.length + 1, f)[1] + 2, GREEN, 0],
  ]),
  build(kit) {
    const out = kit.target('stencil out', ACROSS * CELL, FORMATS.length * ROWS * CELL, 'rgba8unorm', { usage: 1 | 2 });
    const { module, buffers } = coloured(kit, true);
    const green = [0, 1, 0, 1], flat = (z) => quad(-1, -1, 1, 1, () => [z, ...green]);
    // The same square wound the other way.
    const turned = [[-1, -1], [1, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]].flatMap(([x, y]) => [x, y, 0.75, ...green]);
    const vertices = kit.vertices('stencil squares', [...flat(0.75), ...flat(0.25), ...turned]);
    const formats = FORMATS.map((format) => {
      const buffer = kit.target(`stencil ${format}`, ACROSS * CELL, ROWS * CELL, format, { usage: 16 });
      const pipeline = (label, front, back = front, more = {}, color = false) => kit.pipeline(`stencil ${format} ${label}`, module, {
        buffers, targets: [{ format: 'rgba8unorm', writeMask: color ? 15 : 0 }],
        depthStencil: { format, depthWriteEnabled: false, depthCompare: 'greater', stencilFront: front, stencilBack: back, ...more },
      });
      const set = pipeline('set', op('replace'), op('replace'), { depthCompare: 'always' });
      const show = pipeline('show', { compare: 'equal' }, { compare: 'equal' }, { depthCompare: 'always' }, true);
      const tests = CASES.map((c) => c.face && pipeline(c.name, c.face, c.back ?? c.face,
        { stencilReadMask: c.read ?? 0xff, stencilWriteMask: c.write ?? 0xff }));
      // The colour target is shared by the formats; each draws into its own rows.
      const view = kit.target(`stencil colour ${format}`, ACROSS * CELL, ROWS * CELL);
      return { buffer, view, set, show, tests };
    });
    const depthAttachment = (view, loadOp) => ({ view, depthLoadOp: loadOp, depthStoreOp: 'store', depthClearValue: 0.5,
      stencilLoadOp: loadOp, stencilStoreOp: 'store', stencilClearValue: 33 });
    return {
      outputs: { out: out.texture },
      render(encoder) {
        formats.forEach((f, n) => {
          const test = encoder.beginRenderPass({ label: 'stencil test', colorAttachments: [{ view: f.view.view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
            depthStencilAttachment: depthAttachment(f.buffer.view, 'clear') });
          test.setVertexBuffer(0, vertices);
          test.setViewport(...cell(CASES.length + 1, 0), CELL, CELL);
          test.setPipeline(f.set);
          test.setStencilReference(0);
          test.draw(6);
          CASES.forEach((c, i) => {
            if (c.from === null) return;
            test.setViewport(...cell(i, 0), CELL, CELL);
            test.setPipeline(f.set);
            test.setStencilReference(c.from);
            test.draw(6);
            test.setPipeline(f.tests[i]);
            test.setStencilReference(c.ref ?? 0);
            test.draw(6, 1, c.turned ? 12 : c.z === 0.25 ? 6 : 0);
          });
          test.end();
          const show = encoder.beginRenderPass({ ...loadPass('stencil show', f.view.view), depthStencilAttachment: depthAttachment(f.buffer.view, 'load') });
          show.setVertexBuffer(0, vertices);
          show.setPipeline(f.show);
          // The first pass ended with a reference that is not 0.
          show.setViewport(...cell(CASES.length + 1, 0), CELL, CELL);
          show.draw(6);
          [...CASES, { to: 34 }].forEach((c, i) => {
            show.setViewport(...cell(i, 0), CELL, CELL);
            show.setStencilReference(c.to);
            show.draw(6);
          });
          show.end();
          encoder.copyTextureToTexture({ texture: f.view.texture }, { texture: out.texture, origin: [0, n * ROWS * CELL] }, [ACROSS * CELL, ROWS * CELL]);
        });
      },
    };
  },
};
