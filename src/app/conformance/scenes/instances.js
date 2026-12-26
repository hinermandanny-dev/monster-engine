// Instancing, first vertex, first instance, first index and base vertex, with 16 and 32 bit indices. Each draw fills a row
// of cells. A cell's red says which vertices were read, its green which instance's attributes, its blue the instance index
// the shader was given. WebGL2 has neither a base vertex nor a first instance, so the backend points attributes further on:
// the draws go back and forth, so that a pointer left where an earlier draw put it shows.
import { BufferUsage as B } from '../../../rhi/types.js';
import { clearPass } from '../kit.js';

const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]];
const INSTANCES = 24;
// row, instances drawn, the group of six vertices read, where the first instance's attributes are, the index it is given.
const ROWS = [[0, 4, 0, 0, 0], [1, 3, 1, 4, 4], [2, 4, 2, 7, 7], [3, 2, 3, 11, 11], [4, 2, 0, 13, 13], [5, 2, 2, 15, 0], [6, 3, 1, 17, 17]];
const red = (group) => (group + 1) / 4;
const green = (i) => (((i * 7) % 32) + 0.5) / 32;
const byte = (v) => Math.round(v * 255);

const probes = ROWS.flatMap(([row, count, group, attributes, index]) => [
  ...Array.from({ length: count }, (_, k) => ['out', k * 8 + 4, row * 8 + 4, [byte(red(group)), byte(green(attributes + k)), byte((index + k) / 32), 255], 1]),
  ['out', count * 8 + 4, row * 8 + 4, [0, 0, 0, 255], 0],
]);

export default {
  name: 'instances',
  probes,
  build(kit) {
    const out = kit.target('instances out', 64, 64);
    const module = kit.shader('instances', {
      wgsl: `
struct V { @builtin(position) pos: vec4f, @location(0) color: vec4f };
@vertex fn vs(@builtin(instance_index) n: u32, @location(0) corner: vec2f, @location(1) red: f32, @location(2) cell: vec2f,
    @location(3) green: f32) -> V {
  let at = (cell + corner) / 8.0;
  return V(vec4f(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0), vec4f(red, green, f32(n) / 32.0, 1.0));
}
@fragment fn fs(v: V) -> @location(0) vec4f { return v.color; }`,
      vertex: `
uniform uint naga_vs_first_instance;
layout(location=0) in vec2 corner;
layout(location=1) in float red;
layout(location=2) in vec2 cell;
layout(location=3) in float green;
out vec4 v_color;
void main() {
  vec2 at = (cell + corner) / 8.0;
  v_color = vec4(red, green, float(uint(gl_InstanceID) + naga_vs_first_instance) / 32.0, 1.0);
  gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}`,
      fragment: `
in vec4 v_color;
out vec4 o;
void main() { o = v_color; }`,
      firstInstance: 'naga_vs_first_instance',
    });
    const pipeline = kit.pipeline('instances', module, {
      buffers: [
        { arrayStride: 12, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }, { format: 'float32', offset: 8, shaderLocation: 1 }] },
        { arrayStride: 16, stepMode: 'instance', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 2 }, { format: 'float32', offset: 8, shaderLocation: 3 }] },
      ],
    });
    const vertices = kit.vertices('instances corners', [0, 1, 2, 3].flatMap((group) => CORNERS.flatMap(([x, y]) => [x, y, red(group)])));
    const table = new Float32Array(INSTANCES * 4);
    // Instances no draw should read stay outside the picture.
    for (let i = 0; i < INSTANCES; i++) table.set([20, 20, green(i)], i * 4);
    for (const [row, count, , first] of ROWS) for (let k = 0; k < count; k++) table.set([k, row, green(first + k)], (first + k) * 4);
    const instances = kit.buffer('instances table', B.VERTEX, table);
    // Before the six indices of a quad lie some that would draw nothing, for firstIndex to pass over.
    const short = kit.buffer('instances indices 16', B.INDEX, Uint16Array.of(23, 23, 23, 0, 1, 2, 3, 4, 5, 0), { indexFormat: 'uint16' });
    const long = kit.buffer('instances indices 32', B.INDEX, Uint32Array.of(23, 23, 23, 23, 23, 23, 0, 1, 2, 3, 4, 5), { indexFormat: 'uint32' });
    return {
      outputs: { out: out.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('instances', out.view));
        pass.setPipeline(pipeline);
        pass.setVertexBuffer(0, vertices);
        pass.setVertexBuffer(1, instances);
        pass.draw(6, 4);
        pass.draw(6, 3, 6, 4);
        pass.setIndexBuffer(short, 'uint16');
        pass.drawIndexed(6, 4, 3, 12, 7);
        pass.setIndexBuffer(long, 'uint32');
        pass.drawIndexed(6, 2, 6, 18, 11);
        pass.setIndexBuffer(short, 'uint16');
        pass.drawIndexed(6, 2, 3, 0, 13);
        pass.setVertexBuffer(1, instances, 15 * 16);
        pass.draw(6, 2, 12);
        pass.setVertexBuffer(1, instances);
        pass.draw(6, 3, 6, 17);
        pass.end();
      },
    };
  },
};
