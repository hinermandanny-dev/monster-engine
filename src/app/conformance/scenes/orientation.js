// Which way is up: NDC y up, row 0 at the top, the first row of an upload at uv v = 0, viewport and scissor counted from the
// top left. It can draw into the surface instead of its own target, for the screen test.
import { floats, quad, clearPass, FRAGMENT } from '../kit.js';
import { coloured } from './common.js';

const RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255], BLUE = [0, 0, 255, 255], YELLOW = [255, 255, 0, 255];
const MAGENTA = [255, 0, 255, 255], CYAN = [0, 255, 255, 255], WHITE = [255, 255, 255, 255], BLACK = [0, 0, 0, 255];

export default {
  name: 'orientation',
  probes: [
    ['out', 2, 2, RED], ['out', 2, 61, [255, 255, 0, 255]], ['out', 61, 2, BLACK],
    // The 2x2 texture in the lower left, its first row on top.
    ['out', 8, 40, GREEN], ['out', 24, 40, BLUE], ['out', 8, 56, YELLOW], ['out', 24, 56, MAGENTA],
    // The viewport is the lower right quarter, exactly.
    ['out', 32, 32, CYAN], ['out', 63, 63, CYAN], ['out', 32, 31, BLACK], ['out', 31, 32, BLUE],
    // The scissor is x 40..47, y 4..15, exactly.
    ['out', 40, 4, WHITE], ['out', 47, 15, WHITE], ['out', 39, 4, BLACK], ['out', 40, 3, BLACK], ['out', 48, 15, BLACK], ['out', 47, 16, BLACK],
  ],
  build(kit) {
    // The pipelines draw in kit.format; for the surface's other byte order there is no target of its own to make.
    const out = kit.format === 'rgba8unorm' ? kit.target('orientation out', 64, 64) : null;
    const solid = coloured(kit);
    const plain = kit.pipeline('orientation plain', solid.module, { buffers: solid.buffers });
    const vertices = kit.vertices('orientation shapes', [
      -1, 1, 1, 0, 0, 1, -1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 0, 1,
      ...quad(-1, -1, 1, 1, () => [0, 1, 1, 1]),
      ...quad(-1, -1, 1, 1, () => [1, 1, 1, 1]),
    ]);
    const module = kit.shader('textured', {
      wgsl: `
@group(0) @binding(0) var t: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) p: vec2f, @location(1) uv: vec2f) -> V { return V(vec4f(p, 0.0, 1.0), uv); }
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(t, s, v.uv); }`,
      vertex: `
layout(location=0) in vec2 p;
layout(location=1) in vec2 uv;
out vec2 v_uv;
void main() { v_uv = uv; gl_Position = vec4(p, 0.0, 1.0); }`,
      fragment: `
uniform sampler2D t_s;
in vec2 v_uv;
out vec4 o;
void main() { o = texture(t_s, v_uv); }`,
      textures: { t_s: { texture: [0, 0], sampler: [0, 1] } },
    });
    const layout = kit.layout('orientation image', [{ binding: 0, visibility: FRAGMENT, texture: {} }, { binding: 1, visibility: FRAGMENT, sampler: {} }]);
    const textured = kit.pipeline('orientation textured', module, { groups: [layout], buffers: floats(2, 2) });
    const image = kit.image('orientation 2x2', 2, 2, [...GREEN, ...BLUE, ...YELLOW, ...MAGENTA]);
    const group = kit.group('orientation image', layout, [image.createView(), kit.keep(kit.rhi.createSampler({ label: 'nearest' }))]);
    const square = kit.vertices('orientation square', [-1, -1, 0, 1, 0, -1, 1, 1, 0, 0, 1, 0, -1, 0, 0, 0]);
    const indices = kit.buffer('orientation indices', 16, new Uint16Array([0, 1, 2, 0, 2, 3]), { indexFormat: 'uint16' });
    return {
      outputs: out ? { out: out.texture } : {},
      render(encoder, view = out.view) {
        const pass = encoder.beginRenderPass(clearPass('orientation', view));
        pass.setPipeline(plain);
        pass.setVertexBuffer(0, vertices);
        pass.draw(3);
        pass.setViewport(32, 32, 32, 32);
        pass.draw(6, 1, 3);
        pass.setViewport(0, 0, 64, 64);
        pass.setScissorRect(40, 4, 8, 12);
        pass.draw(6, 1, 9);
        pass.setScissorRect(0, 0, 64, 64);
        pass.setPipeline(textured);
        pass.setBindGroup(0, group);
        pass.setVertexBuffer(0, square);
        pass.setIndexBuffer(indices, 'uint16');
        pass.drawIndexed(6);
        pass.end();
      },
    };
  },
};
