// What one command leaves behind must not reach the next: write masks and the scissor do not limit a later clear (colour or
// depth), a new pass starts with the whole target again, drawing A, B, A gives A again, and a buffer written after a draw was
// recorded, but before it was submitted, is what the draw sees.
import { clearPass, loadPass, quad } from '../kit.js';
import { coloured } from './common.js';

const RED = [1, 0, 0, 1], GREEN = [0, 1, 0, 1], WHITE = [1, 1, 1, 1], BLUE = [0, 0, 1, 1];
const PAINT = [51, 102, 153, 255], BLACK = [0, 0, 0, 255];
const red = [255, 0, 0, 255], green = [0, 255, 0, 255], white = [255, 255, 255, 255], blue = [0, 0, 255, 255];

export default {
  name: 'state',
  probes: [
    // Only red is written through a mask of red.
    ['masked', 4, 16, red], ['masked', 28, 16, BLACK],
    ['cleared', 2, 2, PAINT], ['cleared', 29, 29, PAINT],
    // The depth was cleared to 0.5: what is farther is hidden, what is nearer shows.
    ['deep', 4, 16, BLACK], ['deep', 28, 16, green],
    ['aba', 4, 16, red], ['aba', 16, 16, [255, 255, 255, 255]], ['aba', 28, 16, red],
    // The second pass draws everywhere, whatever the first narrowed.
    ['reset', 2, 2, blue], ['reset', 29, 29, blue],
    ['late', 4, 16, BLACK], ['late', 28, 16, white],
  ],
  build(kit) {
    const target = (name) => kit.target(`state ${name}`, 32, 32);
    const out = { masked: target('masked'), cleared: target('cleared'), deep: target('deep'), aba: target('aba'), reset: target('reset'), late: target('late') };
    const depth = kit.target('state depth', 32, 32, 'depth32float');
    const flat = coloured(kit), deep = coloured(kit, true);
    const plain = kit.pipeline('state plain', flat.module, { buffers: flat.buffers });
    const redOnly = kit.pipeline('state red only', flat.module, { buffers: flat.buffers, targets: [{ format: 'rgba8unorm', writeMask: 1 }] });
    const nothing = kit.pipeline('state nothing', flat.module, { buffers: flat.buffers, targets: [{ format: 'rgba8unorm', writeMask: 0 }] });
    const added = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } };
    const other = kit.pipeline('state other', flat.module, { buffers: flat.buffers, targets: [{ format: 'rgba8unorm', blend: added }],
      primitive: { frontFace: 'cw', cullMode: 'back' } });
    const depthState = (label, depthWriteEnabled, depthCompare) => kit.pipeline(label, deep.module,
      { buffers: deep.buffers, depthStencil: { format: 'depth32float', depthWriteEnabled, depthCompare } });
    const tested = depthState('state tested', true, 'greater'), unwritten = depthState('state unwritten', false, 'always');

    // Position and colour of a rectangle from x0 to x1, over the whole height.
    const rect = (x0, x1, color) => quad(x0, -1, x1, 1, () => color);
    const flats = kit.vertices('state shapes', [...rect(-1, 0, WHITE), ...rect(-1, 1, WHITE), ...rect(-1, -0.5, RED), ...rect(-0.5, 0.5, GREEN),
      ...rect(0.5, 1, RED), ...rect(-1, 1, BLUE), ...rect(-0.5, 0.5, WHITE)]);
    const deeps = kit.vertices('state depths', [...quad(-1, -1, 0, 1, () => [0.4, ...GREEN]), ...quad(0, -1, 1, 1, () => [0.6, ...GREEN])]);
    const before = new Float32Array(rect(-1, 0, WHITE)), after = new Float32Array(rect(0, 1, WHITE));
    const late = kit.vertices('state late', before);
    const half = 0, full = 6, leftRed = 12, middle = 18, rightRed = 24, allBlue = 30, middleWhite = 36;
    const attach = (depthLoadOp, depthClearValue) => ({ view: depth.view, depthLoadOp, depthStoreOp: 'store', depthClearValue });

    return {
      outputs: Object.fromEntries(Object.entries(out).map(([name, t]) => [name, t.texture])),
      render(encoder) {
        const draw = (desc, pipeline, buffer, ...firsts) => {
          const pass = encoder.beginRenderPass(desc);
          pass.setPipeline(pipeline);
          pass.setVertexBuffer(0, buffer);
          for (const first of firsts) pass.draw(6, 1, first);
          return pass;
        };
        draw(clearPass('state masked', out.masked.view), redOnly, flats, half).end();

        // Everything narrowed and masked, then a clear.
        const narrow = draw({ ...clearPass('state narrow', out.cleared.view), depthStencilAttachment: attach('clear', 0) }, unwritten, deeps, 0);
        narrow.setScissorRect(0, 0, 4, 4);
        narrow.end();
        const masked = draw(loadPass('state mask', out.cleared.view), nothing, flats, full);
        masked.setScissorRect(0, 0, 4, 4);
        masked.setViewport(0, 0, 4, 4);
        masked.end();
        encoder.beginRenderPass(clearPass('state cleared', out.cleared.view, [0.2, 0.4, 0.6, 1])).end();
        draw({ ...clearPass('state deep', out.deep.view), depthStencilAttachment: attach('clear', 0.5) }, tested, deeps, 0, 6).end();

        const aba = draw(clearPass('state aba', out.aba.view), plain, flats, leftRed);
        // Added to black, and clockwise is front: the counter-clockwise quad is a back face and is culled.
        aba.setPipeline(other);
        aba.draw(6, 1, middle);
        aba.setPipeline(plain);
        aba.draw(6, 1, middleWhite);
        aba.draw(6, 1, rightRed);
        aba.end();

        const first = draw(clearPass('state reset', out.reset.view), plain, flats, half);
        first.setViewport(0, 0, 8, 8);
        first.setScissorRect(0, 0, 8, 8);
        first.draw(6, 1, half);
        first.end();
        draw(loadPass('state reset again', out.reset.view), plain, flats, allBlue).end();

        kit.rhi.queue.writeBuffer(late, 0, before);
        draw(clearPass('state late', out.late.view), plain, late, 0).end();
        kit.rhi.queue.writeBuffer(late, 0, after);
      },
    };
  },
};
