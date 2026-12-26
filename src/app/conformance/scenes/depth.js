// Reversed depth on a 32 bit float buffer: 1 is near, the clear is 0, the nearer fragment wins in either order, two depths
// a ten-millionth apart next to the far plane are told apart, writes can be off, and a later pass can load what was there.
import { quad, clearPass, loadPass } from '../kit.js';
import { coloured } from './common.js';

const RED = [1, 0, 0, 1], GREEN = [0, 1, 0, 1], BLUE = [0, 0, 1, 1], YELLOW = [1, 1, 0, 1], MAGENTA = [1, 0, 1, 1];
const bytes = (c) => c.map((v) => v * 255);
const at = (d) => [d, d, d, 1];
// Without EXT_clip_control WebGL2 rebuilds window depth around 0.5, where 32 bit floats are 6e-8 apart (plan.md 7.1).
const FINE = 7e-8;
// Cells of 28 texels with a gap of 8 between: [x, y] of each.
const CELLS = [[0, 0], [36, 0], [0, 36], [36, 36]];

export default {
  name: 'depth',
  tolerance: { depth: FINE },
  probes: [
    ['depth', 14, 14, at(0.9), 1e-6], ['depth', 50, 14, at(0.9), 1e-6], ['depth', 31, 31, at(0), 0], ['depth', 57, 57, at(0.5), 1e-6],
    ['depth', 7, 50, at(2e-7), FINE], ['depth', 21, 50, at(2e-7), FINE],
    ['out', 14, 14, bytes(RED)],         // near, then far
    ['out', 50, 14, bytes(BLUE)],        // far, then near
    ['out', 7, 50, bytes(RED)],          // 2e-7, then 1e-7 behind it
    ['out', 21, 50, bytes(GREEN)],       // 1e-7, then 2e-7 before it
    ['out', 43, 50, bytes(GREEN)],       // nearer without a write, then farther
    ['out', 57, 43, bytes(GREEN)],       // the same depth again under greater
    ['out', 57, 57, bytes(BLUE)],        // and under greater-equal
    ['out', 31, 31, bytes(MAGENTA)],     // the gap, still at the far plane when a second pass loads it
  ],
  build(kit) {
    const out = kit.target('depth out', 64, 64);
    const depth = kit.target('depth buffer', 64, 64, 'depth32float');
    const { module, buffers } = coloured(kit, true);
    const state = (depthCompare, depthWriteEnabled) => kit.pipeline(`depth ${depthCompare} write ${depthWriteEnabled}`, module,
      { buffers, depthStencil: { format: 'depth32float', depthWriteEnabled, depthCompare } });
    const greater = state('greater', true), unwritten = state('greater', false), equal = state('greater-equal', true);
    const numbers = [];
    const rect = (x0, y0, x1, y1, z, color) => {
      const first = numbers.length / 7;
      numbers.push(...quad(x0, y0, x1, y1, () => [z, ...color]));
      return first;
    };
    // [cell, pipeline, first vertex]
    const draws = [
      [0, greater, rect(-1, -1, 1, 1, 0.9, RED)], [0, greater, rect(-1, -1, 1, 1, 0.1, GREEN)],
      [1, greater, rect(-1, -1, 1, 1, 0.1, GREEN)], [1, greater, rect(-1, -1, 1, 1, 0.9, BLUE)],
      [2, greater, rect(-1, -1, 0, 1, 2e-7, RED)], [2, greater, rect(-1, -1, 0, 1, 1e-7, GREEN)],
      [2, greater, rect(0, -1, 1, 1, 1e-7, RED)], [2, greater, rect(0, -1, 1, 1, 2e-7, GREEN)],
      [3, unwritten, rect(-1, -1, 0, 1, 0.9, RED)], [3, greater, rect(-1, -1, 0, 1, 0.5, GREEN)],
      [3, greater, rect(0, -1, 1, 1, 0.5, GREEN)],
      [3, greater, rect(0, 0, 1, 1, 0.5, YELLOW)], [3, equal, rect(0, -1, 1, 0, 0.5, BLUE)],
    ];
    // Behind everything that was drawn, so it shows only where the clear still is.
    const behind = rect(-1, -1, 1, 1, 5e-8, MAGENTA);
    const vertices = kit.vertices('depth rects', numbers);
    const attach = (depthLoadOp) => ({ view: depth.view, depthLoadOp, depthStoreOp: 'store', depthClearValue: 0 });
    return {
      outputs: { out: out.texture, depth: depth.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass({ ...clearPass('depth', out.view), depthStencilAttachment: attach('clear') });
        pass.setVertexBuffer(0, vertices);
        for (const [cell, pipeline, first] of draws) {
          pass.setViewport(...CELLS[cell], 28, 28);
          pass.setPipeline(pipeline);
          pass.draw(6, 1, first);
        }
        pass.end();
        const after = encoder.beginRenderPass({ ...loadPass('depth loaded', out.view), depthStencilAttachment: attach('load') });
        after.setPipeline(unwritten);
        after.setVertexBuffer(0, vertices);
        after.draw(6, 1, behind);
        after.end();
      },
    };
  },
};
