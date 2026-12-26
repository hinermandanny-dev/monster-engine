// One bind group, four places in its buffer: each draw moves the window with a dynamic offset, taken from the middle of a
// longer array of offsets.
import { BufferUsage as B } from '../../../rhi/types.js';
import { clearPass, BOTH } from '../kit.js';

// [x, y, width, height] in NDC, colour.
const BLOCKS = [[[-1, 0, 1, 1], [1, 0, 0, 1]], [[0, 0, 1, 1], [0, 1, 0, 1]], [[-1, -1, 1, 1], [0, 0, 1, 1]], [[0, -1, 1, 1], [1, 1, 0, 1]]];

export default {
  name: 'offsets',
  probes: [['out', 16, 16, [255, 0, 0, 255]], ['out', 48, 16, [0, 255, 0, 255]], ['out', 16, 48, [0, 0, 255, 255]], ['out', 48, 48, [255, 255, 0, 255]]],
  build(kit) {
    const out = kit.target('offsets out', 64, 64);
    const module = kit.shader('block', {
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
    const layout = kit.layout('offsets block', [{ binding: 0, visibility: BOTH, buffer: { minBindingSize: 32, hasDynamicOffset: true } }]);
    const pipeline = kit.pipeline('offsets', module, { groups: [layout], primitive: { topology: 'triangle-strip' } });
    const data = new Float32Array(BLOCKS.length * 64);
    // Kept in the buffer backwards, so that no offset is the draw's own number.
    BLOCKS.forEach(([rect, color], i) => data.set([...rect, ...color], (BLOCKS.length - 1 - i) * 64));
    const buffer = kit.buffer('offsets blocks', B.UNIFORM, data);
    const group = kit.group('offsets block', layout, [{ buffer, size: 32 }]);
    const offsets = new Uint32Array([4096, 768, 512, 256, 0, 4096]);
    return {
      outputs: { out: out.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('offsets', out.view));
        pass.setPipeline(pipeline);
        for (let i = 0; i < BLOCKS.length; i++) {
          pass.setBindGroup(0, group, offsets, 1 + i, 1);
          pass.draw(4);
        }
        pass.end();
      },
    };
  },
};
