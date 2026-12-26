// Four samples resolved into one: inside is exact, an edge through pixel centres gives something strictly between, and what a
// discarded multisampled target held never matters.
import { quad, floats } from '../kit.js';
import { coloured } from './common.js';

const WHITE = [255, 255, 255, 255], BLACK = [0, 0, 0, 255], BETWEEN = [128, 128, 128, 255];

export default {
  name: 'msaa',
  probes: [['out', 2, 2, WHITE], ['out', 15, 15, WHITE], ['out', 29, 2, BLACK], ['out', 2, 29, BLACK],
    ['out', 16, 8, BETWEEN, 96], ['out', 8, 16, BETWEEN, 96]],
  build(kit) {
    const many = kit.keep(kit.rhi.createTexture({ label: 'msaa samples', size: [32, 32], format: 'rgba8unorm', usage: 16, sampleCount: 4 }));
    const out = kit.target('msaa out', 32, 32);
    const { module } = coloured(kit);
    const pipeline = kit.pipeline('msaa', module, { buffers: floats(2, 4), multisample: { count: 4 } });
    // From the top left to the middle of pixel 16 both ways.
    const edge = (16.5 / 32) * 2 - 1;
    const vertices = kit.vertices('msaa square', quad(-1, -edge, edge, 1, () => [1, 1, 1, 1]));
    const view = many.createView();
    return {
      outputs: { out: out.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass({ label: 'msaa', colorAttachments: [{ view, resolveTarget: out.view, loadOp: 'clear', storeOp: 'discard', clearValue: [0, 0, 0, 1] }] });
        pass.setPipeline(pipeline);
        pass.setVertexBuffer(0, vertices);
        pass.draw(6);
        pass.end();
      },
    };
  },
};
