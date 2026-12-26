// Data made in the frame it is drawn: eleven hundred uniform blocks from the ring, more than its first page holds, each
// colouring one pixel; and vertices and indices from two streams, the second quad's lying on a second page.
import { BufferUsage as B } from '../../../rhi/types.js';
import { PAGE_BYTES } from '../../../rhi/ring.js';
import { clearPass, floats, BOTH } from '../kit.js';
import { coloured } from './common.js';

const BLOCKS = 1100;
const colorOf = (i) => [i % 256, Math.floor(i / 256) * 60, 255, 255];
// Quads in pixels: [x0, y0, x1, y1] and a colour.
const QUADS = [[[0, 40, 16, 56], [1, 0, 0, 1]], [[32, 40, 48, 56], [0, 1, 0, 1]]];

export default {
  name: 'ring',
  probes: [
    ...[0, 1, 63, 64, 1023, 1024, 1099].map((i) => ['out', i % 64, Math.floor(i / 64), colorOf(i), 0]),
    ['out', 1100 % 64, Math.floor(1100 / 64), [0, 0, 0, 255], 0],
    ['out', 8, 48, [255, 0, 0, 255], 0], ['out', 40, 48, [0, 255, 0, 255], 0], ['out', 24, 48, [0, 0, 0, 255], 0],
  ],
  build(kit) {
    const rhi = kit.rhi, out = kit.target('ring out', 64, 64);
    const module = kit.shader('ring block', {
      wgsl: `
struct Block { rect: vec4f, color: vec4f };
@group(0) @binding(0) var<uniform> u: Block;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(u.rect.xy + u.rect.zw * vec2f(f32(i & 1u), f32(i >> 1u)), 0.0, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return u.color; }`,
      vertex: `
layout(std140) uniform Block_block_0 { vec4 rect; vec4 color; };
void main() { gl_Position = vec4(rect.xy + rect.zw * vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)), 0.0, 1.0); }`,
      fragment: `
layout(std140) uniform Block_block_0 { vec4 rect; vec4 color; };
out vec4 o;
void main() { o = color; }`,
      blocks: { Block_block_0: [0, 0] },
      usesVertexIndex: true,
    });
    const layout = kit.layout('ring block', [{ binding: 0, visibility: BOTH, buffer: { minBindingSize: 32, hasDynamicOffset: true } }]);
    const blocks = kit.pipeline('ring blocks', module, { groups: [layout], primitive: { topology: 'triangle-strip' } });
    const quads = kit.pipeline('ring quads', coloured(kit).module, { buffers: floats(2, 4) });
    const vertices = kit.keep(rhi.stream(B.VERTEX, { label: 'ring vertices' }));
    const indices = kit.keep(rhi.stream(B.INDEX, { indexFormat: 'uint16', label: 'ring indices' }));
    const offsets = new Uint32Array(1);
    return {
      outputs: { out: out.texture },
      render(encoder) {
        rhi.beginFrame();
        const pass = encoder.beginRenderPass(clearPass('ring', out.view));
        pass.setPipeline(blocks);
        for (let i = 0; i < BLOCKS; i++) {
          offsets[0] = rhi.uniforms.alloc(32);
          const at = offsets[0] / 4, f32 = rhi.uniforms.f32;
          f32[at] = (i % 64) / 32 - 1;
          f32[at + 1] = 1 - (Math.floor(i / 64) + 1) / 32;
          f32[at + 2] = 1 / 32;
          f32[at + 3] = 1 / 32;
          const color = colorOf(i);
          for (let c = 0; c < 4; c++) f32[at + 4 + c] = color[c] / 255;
          pass.setBindGroup(0, rhi.uniforms.bindGroup(layout), offsets);
          pass.draw(4);
        }
        pass.setPipeline(quads);
        QUADS.forEach(([[x0, y0, x1, y1], color], n) => {
          // All but a few bytes of the first page are taken, so that the second quad starts a page.
          if (n) vertices.alloc(PAGE_BYTES - 128);
          const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
          const at = vertices.alloc(4 * 24);
          corners.forEach(([x, y], i) => vertices.f32.set([x / 32 - 1, 1 - y / 32, ...color], at / 4 + i * 6));
          pass.setVertexBuffer(0, vertices.buffer, at);
          const first = indices.alloc(12);
          indices.u16.set([0, 3, 2, 0, 2, 1], first / 2);
          pass.setIndexBuffer(indices.buffer, 'uint16', first);
          pass.drawIndexed(6);
        });
        pass.end();
        rhi.endFrame();
      },
    };
  },
};
