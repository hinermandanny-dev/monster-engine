// Alpha to coverage over four samples: nothing at alpha 0, all at 1, in between as alpha says; and a multisampled target that
// is stored, loaded by a later pass and resolved only then.
import { quad, floats } from '../kit.js';
import { coloured } from './common.js';

const WHITE = [255, 255, 255, 255], BLACK = [0, 0, 0, 255], RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255];

export default {
  name: 'coverage',
  // Which samples an alpha between covers is the driver's to choose: how many is about alpha times four.
  tolerance: { out: 66 },
  probes: [
    ['out', 3, 3, BLACK, 0], ['out', 27, 3, WHITE, 0],
    // Alpha a half: a quarter to three quarters of the light, whichever pixel is asked.
    ['out', 11, 3, [128, 128, 128, 255], 66], ['out', 12, 4, [128, 128, 128, 255], 66],
    // The first pass's red is still there beside the second's green.
    ['kept', 4, 8, RED, 0], ['kept', 28, 8, GREEN, 0],
  ],
  build(kit) {
    const many = (label, height) => kit.keep(kit.rhi.createTexture({ label, size: [32, height], format: 'rgba8unorm', usage: 16, sampleCount: 4 }));
    const samples = many('coverage samples', 8), keep = many('coverage kept samples', 16);
    const out = kit.target('coverage out', 32, 8), kept = kit.target('coverage kept', 32, 16);
    const { module } = coloured(kit);
    const covered = kit.pipeline('coverage', module, { buffers: floats(2, 4), multisample: { count: 4, alphaToCoverageEnabled: true } });
    const plain = kit.pipeline('coverage plain', module, { buffers: floats(2, 4), multisample: { count: 4 } });
    // Four squares, white, of alpha 0, a half, three quarters and 1; then a red half and a green half.
    const alphas = [0, 0.5, 0.75, 1];
    const vertices = kit.vertices('coverage squares', [...alphas.flatMap((a, i) => quad(i * 0.5 - 1, -1, i * 0.5 - 0.5, 1, () => [1, 1, 1, a])),
      ...quad(-1, -1, 0, 1, () => [1, 0, 0, 1]), ...quad(0, -1, 1, 1, () => [0, 1, 0, 1])]);
    const samplesView = samples.createView(), keepView = keep.createView();
    return {
      outputs: { out: out.texture, kept: kept.texture },
      render(encoder) {
        const attach = (view, loadOp, storeOp, resolveTarget) => ({ view, loadOp, storeOp, clearValue: [0, 0, 0, 1], ...(resolveTarget && { resolveTarget }) });
        const draw = (label, attachment, pipeline, count, first) => {
          const pass = encoder.beginRenderPass({ label, colorAttachments: [attachment] });
          pass.setPipeline(pipeline);
          pass.setVertexBuffer(0, vertices);
          pass.draw(count, 1, first);
          pass.end();
        };
        draw('coverage', attach(samplesView, 'clear', 'discard', out.view), covered, 24, 0);
        draw('coverage first', attach(keepView, 'clear', 'store'), plain, 6, 24);
        draw('coverage second', attach(keepView, 'load', 'discard', kept.view), plain, 6, 30);
      },
    };
  },
};
