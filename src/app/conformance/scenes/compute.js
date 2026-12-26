// WebGPU only: what the GPU computes is what it draws. One kernel writes the arguments the next are run with; the second,
// dispatched from them, writes the quads; they are drawn from them too, plain and indexed, with a base vertex and a first
// instance that only the buffer knows. A third writes a storage texture.
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../../../rhi/types.js';
import { clearPass } from '../kit.js';

const COMPUTE = S.COMPUTE;
// Quads at top left, top right and bottom left; the fourth picture is the first again, moved by its instance.
const probes = [
  ['out', 16, 16, [255, 0, 0, 255]], ['out', 48, 16, [0, 255, 0, 255]], ['out', 16, 48, [0, 0, 255, 255]], ['out', 48, 48, [255, 0, 0, 255]],
  ['stored', 0, 0, [0, 0, 51, 255]], ['stored', 15, 0, [255, 0, 51, 255]], ['stored', 0, 15, [0, 255, 51, 255]], ['stored', 5, 10, [85, 170, 51, 255]],
];

export default {
  name: 'compute',
  needs: ['compute', 'storageBuffers', 'storageTextures', 'indirect', 'indirectFirstInstance'],
  probes,
  build(kit) {
    const { rhi } = kit;
    const out = kit.target('compute out', 64, 64);
    const stored = kit.keep(rhi.createTexture({ label: 'compute stored', size: [16, 16], format: 'rgba8unorm', usage: T.STORAGE_BINDING | T.COPY_SRC }));
    const buffer = (label, size, usage) => kit.keep(rhi.createBuffer({ label, size, usage }));
    // Words 0 to 2: the dispatch. 4 to 7: a draw. 8 to 12: an indexed draw. 13 to 16: a draw of another instance.
    const args = buffer('compute args', 80, B.STORAGE | B.INDIRECT);
    // Three quads of six corners: position and colour, four numbers each.
    const quads = buffer('compute quads', 3 * 6 * 32, B.STORAGE | B.VERTEX);
    // The tint the second kernel reads is at the dynamic offset; the one at the start would halve every colour.
    const tints = new Float32Array(128);
    tints.set([0.5, 0.5, 0.5, 1], 0);
    tints.set([1, 1, 1, 1], 64);
    const tint = kit.buffer('compute tint', B.UNIFORM, tints);
    const shift = kit.buffer('compute shift', B.STORAGE, Float32Array.of(0, 0, 0, 0, 1, -1, 0, 0));
    const indices = kit.buffer('compute indices', B.INDEX, Uint16Array.of(9, 9, 0, 1, 2, 3, 4, 5), { indexFormat: 'uint16' });

    const kernel = (label, wgsl, entries, resources) => {
      const module = kit.shader(label, { wgsl });
      const layout = kit.layout(label, entries.map((entry, binding) => ({ binding, visibility: COMPUTE, ...entry })));
      return { pipeline: kit.computePipeline(label, module, [layout]), group: kit.group(label, layout, resources) };
    };
    const storage = { buffer: { type: 'storage' } };

    const plan = kernel('compute plan', `
@group(0) @binding(0) var<storage, read_write> a: array<u32>;
@compute @workgroup_size(1) fn cs() {
  a[0] = 3u; a[1] = 1u; a[2] = 1u;
  a[4] = 6u; a[5] = 1u; a[6] = 0u; a[7] = 0u;
  a[8] = 6u; a[9] = 1u; a[10] = 2u; a[11] = 6u; a[12] = 0u;
  a[13] = 6u; a[14] = 1u; a[15] = 0u; a[16] = 1u;
}`, [storage], [{ buffer: args }]);

    const make = kernel('compute make', `
struct Corner { at: vec4f, color: vec4f };
@group(0) @binding(0) var<storage, read_write> q: array<Corner>;
@group(0) @binding(1) var<uniform> tint: vec4f;
@compute @workgroup_size(1) fn cs(@builtin(global_invocation_id) id: vec3u) {
  var corners = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(1, 1), vec2f(0, 0), vec2f(1, 1), vec2f(0, 1));
  var origins = array<vec2f, 3>(vec2f(-1, 0), vec2f(0, 0), vec2f(-1, -1));
  var colors = array<vec4f, 3>(vec4f(1, 0, 0, 1), vec4f(0, 1, 0, 1), vec4f(0, 0, 1, 1));
  for (var i = 0u; i < 6u; i++) {
    q[id.x * 6u + i] = Corner(vec4f(origins[id.x] + corners[i], 0.0, 1.0), colors[id.x] * tint);
  }
}`, [storage, { buffer: { type: 'uniform', minBindingSize: 16, hasDynamicOffset: true } }], [{ buffer: quads }, { buffer: tint, size: 16 }]);

    const paint = kernel('compute paint', `
@group(0) @binding(0) var image: texture_storage_2d<rgba8unorm, write>;
@compute @workgroup_size(8, 8) fn cs(@builtin(global_invocation_id) id: vec3u) {
  textureStore(image, id.xy, vec4f(f32(id.x) / 15.0, f32(id.y) / 15.0, 0.2, 1.0));
}`, [{ storageTexture: { format: 'rgba8unorm' } }], [stored.createView()]);

    const module = kit.shader('compute draw', { wgsl: `
struct V { @builtin(position) pos: vec4f, @location(0) color: vec4f };
@group(0) @binding(0) var<storage, read> shift: array<vec4f>;
@vertex fn vs(@builtin(instance_index) n: u32, @location(0) at: vec4f, @location(1) color: vec4f) -> V {
  return V(vec4f(at.xy + shift[n].xy, at.zw), color);
}
@fragment fn fs(v: V) -> @location(0) vec4f { return v.color; }` });
    const layout = kit.layout('compute draw', [{ binding: 0, visibility: S.VERTEX, buffer: { type: 'read-only-storage' } }]);
    const draw = kit.pipeline('compute draw', module, { groups: [layout], buffers: [{ arrayStride: 32, attributes: [
      { format: 'float32x4', offset: 0, shaderLocation: 0 }, { format: 'float32x4', offset: 16, shaderLocation: 1 }] }] });
    const group = kit.group('compute draw', layout, [{ buffer: shift }]);
    const offsets = new Uint32Array([256]);

    return {
      outputs: { out: out.texture, stored },
      render(encoder) {
        const first = encoder.beginComputePass({ label: 'compute plan' });
        first.setPipeline(plan.pipeline);
        first.setBindGroup(0, plan.group);
        first.dispatchWorkgroups(1);
        first.end();
        const work = encoder.beginComputePass({ label: 'compute work' });
        work.setPipeline(make.pipeline);
        work.setBindGroup(0, make.group, offsets);
        work.dispatchWorkgroupsIndirect(args, 0);
        work.setPipeline(paint.pipeline);
        work.setBindGroup(0, paint.group);
        work.dispatchWorkgroups(2, 2);
        work.end();
        const pass = encoder.beginRenderPass(clearPass('compute', out.view));
        pass.setPipeline(draw);
        pass.setBindGroup(0, group);
        pass.setVertexBuffer(0, quads);
        pass.setIndexBuffer(indices, 'uint16');
        pass.drawIndirect(args, 16);
        pass.drawIndexedIndirect(args, 32);
        pass.drawIndirect(args, 52);
        // The third quad, written by the kernel as well, drawn with numbers known here.
        pass.draw(6, 1, 12);
        pass.end();
      },
    };
  },
};
