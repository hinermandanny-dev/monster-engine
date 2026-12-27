// A sampler destroyed while a bind group holds it: the group goes on sampling with it, also on a device that had to be made
// again. Sampled at u = 0 between a red and a green texel, only a nearest, clamping sampler gives pure red.
import { clearPass } from '../kit.js';
import { over } from './common.js';

export default {
  name: 'held',
  probes: [['out', 2, 2, [255, 0, 0, 255]], ['out', 13, 13, [255, 0, 0, 255]]],
  build(kit) {
    const out = kit.target('held out', 16, 16);
    const texels = kit.image('held texels', 2, 1, [255, 0, 0, 255, 0, 255, 0, 255]);
    const drawn = over(kit, 'held', {
      declare: ['@group(0) @binding(0) var t: texture_2d<f32>;\n@group(0) @binding(1) var s: sampler;', 'uniform sampler2D t_s;'],
      wgsl: 'return textureSampleLevel(t, s, vec2f(0.0, 0.5), 0.0);',
      glsl: 'o = textureLod(t_s, vec2(0.0, 0.5), 0.0);',
      entries: [{ texture: {} }, { sampler: {} }],
      pairs: { t_s: [0, 1] },
    });
    // Not through the kit: it is destroyed here, and the group is all that holds it.
    const sampler = kit.rhi.createSampler({ label: 'held sampler' });
    const group = drawn.group('held', [texels.createView(), sampler]);
    sampler.destroy();
    return {
      outputs: { out: out.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('held', out.view));
        drawn.draw(pass, group, [0, 0, 16, 16]);
        pass.end();
      },
    };
  },
};
