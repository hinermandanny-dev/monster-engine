// Counter-clockwise in NDC is front facing under frontFace 'ccw': six cells of culling and front face, each with one triangle
// of either winding, green where the shader is told it is the front and red where the back.
import { clearPass, floats } from '../kit.js';

const FRONT = [0, 255, 0, 255], BACK = [255, 0, 0, 255], NONE = [0, 0, 0, 255];
// [frontFace, cullMode, what the counter-clockwise triangle shows, what the clockwise one shows]
const CELLS = [['ccw', 'none', FRONT, BACK], ['ccw', 'back', FRONT, NONE], ['ccw', 'front', NONE, BACK],
  ['cw', 'none', BACK, FRONT], ['cw', 'back', NONE, FRONT], ['cw', 'front', BACK, NONE]];
const at = (i) => [(i % 3) * 32, Math.floor(i / 3) * 32];

export default {
  name: 'winding',
  probes: CELLS.flatMap(([, , ccw, cw], i) => {
    const [x, y] = at(i);
    return [['out', x + 8, y + 20, ccw], ['out', x + 24, y + 20, cw]];
  }),
  build(kit) {
    const out = kit.target('winding out', 96, 64);
    const module = kit.shader('facing', {
      wgsl: `
@vertex fn vs(@location(0) p: vec2f) -> @builtin(position) vec4f { return vec4f(p, 0.0, 1.0); }
@fragment fn fs(@builtin(front_facing) front: bool) -> @location(0) vec4f { return select(vec4f(1.0, 0.0, 0.0, 1.0), vec4f(0.0, 1.0, 0.0, 1.0), front); }`,
      vertex: `
layout(location=0) in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`,
      fragment: `
out vec4 o;
void main() { o = gl_FrontFacing ? vec4(0.0, 1.0, 0.0, 1.0) : vec4(1.0, 0.0, 0.0, 1.0); }`,
    });
    const pipelines = CELLS.map(([frontFace, cullMode]) =>
      kit.pipeline(`winding ${frontFace} cull ${cullMode}`, module, { buffers: floats(2), primitive: { frontFace, cullMode } }));
    const vertices = kit.vertices('winding triangles', [-0.9, -0.8, -0.1, -0.8, -0.5, 0.8, 0.1, -0.8, 0.5, 0.8, 0.9, -0.8]);
    return {
      outputs: { out: out.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('winding', out.view));
        pass.setVertexBuffer(0, vertices);
        pipelines.forEach((pipeline, i) => {
          pass.setPipeline(pipeline);
          pass.setViewport(...at(i), 32, 32);
          pass.draw(6);
        });
        pass.end();
      },
    };
  },
};
