// The fragment's position counts texels from the top left, and both derivatives of it are positive.
import { clearPass, floats, quad } from '../kit.js';

export default {
  name: 'position',
  probes: [[0, 0], [63, 0], [0, 63], [63, 63], [10, 50], [41, 7]].map(([x, y]) => ['out', x, y, [x, y, 255, 255]]),
  build(kit) {
    const out = kit.target('position out', 64, 64);
    const module = kit.shader('position', {
      wgsl: `
@vertex fn vs(@location(0) p: vec2f) -> @builtin(position) vec4f { return vec4f(p, 0.0, 1.0); }
@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
  return vec4f(floor(at.x) / 255.0, floor(at.y) / 255.0, step(0.5, dpdy(at.y)), step(0.5, dpdx(at.x)));
}`,
      vertex: `
layout(location=0) in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`,
      fragment: `
out vec4 o;
void main() { o = vec4(floor(gl_FragCoord.x) / 255.0, floor(gl_FragCoord.y) / 255.0, step(0.5, dFdy(gl_FragCoord.y)), step(0.5, dFdx(gl_FragCoord.x))); }`,
    });
    const pipeline = kit.pipeline('position', module, { buffers: floats(2) });
    const vertices = kit.vertices('position quad', quad(-1, -1, 1, 1));
    return {
      outputs: { out: out.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('position', out.view));
        pass.setPipeline(pipeline);
        pass.setVertexBuffer(0, vertices);
        pass.draw(6);
        pass.end();
      },
    };
  },
};
