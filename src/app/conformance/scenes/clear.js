// Clear values arrive as given (linear, so an sRGB target encodes them), values above 1 and below 0 survive a float target,
// and a later pass that loads keeps what an earlier one left.
import { floats, quad, clearPass, loadPass } from '../kit.js';
import { coloured } from './common.js';

export default {
  name: 'clear',
  probes: [
    ['ldr', 4, 4, [255, 0, 0, 255]], ['ldr', 15, 31, [255, 0, 0, 255]], ['ldr', 16, 0, [51, 102, 153, 255]], ['ldr', 31, 31, [51, 102, 153, 255]],
    // 0.2 and 0.05 linear are 124 and 63 in sRGB; alpha is not encoded.
    ['srgb', 3, 3, [124, 63, 255, 153]],
    ['hdr', 3, 3, [4.5, 0.5, -2, 1]],
  ],
  build(kit) {
    const ldr = kit.target('clear ldr', 32, 32);
    const srgb = kit.target('clear srgb', 8, 8, 'rgba8unorm-srgb');
    const hdr = kit.target('clear hdr', 8, 8, 'rgba16float');
    const { module } = coloured(kit);
    const pipeline = kit.pipeline('clear over', module, { buffers: floats(2, 4) });
    const left = kit.vertices('clear left half', quad(-1, -1, 0, 1, () => [1, 0, 0, 1]));
    return {
      outputs: { ldr: ldr.texture, srgb: srgb.texture, hdr: hdr.texture },
      render(encoder) {
        encoder.beginRenderPass(clearPass('clear ldr', ldr.view, [0.2, 0.4, 0.6, 1])).end();
        const pass = encoder.beginRenderPass(loadPass('clear load', ldr.view));
        pass.setPipeline(pipeline);
        pass.setVertexBuffer(0, left);
        pass.draw(6);
        pass.end();
        encoder.beginRenderPass(clearPass('clear srgb', srgb.view, { r: 0.2, g: 0.05, b: 1, a: 0.6 })).end();
        encoder.beginRenderPass(clearPass('clear hdr', hdr.view, [4.5, 0.5, -2, 1])).end();
      },
    };
  },
};
