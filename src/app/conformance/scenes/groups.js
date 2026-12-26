// Bind groups by rate: the frame's group is set once and stays through changes of the higher groups and of the pipeline,
// including a pipeline whose layout differs from group 2 up.
import { BufferUsage as B } from '../../../rhi/types.js';
import { clearPass, BOTH, FRAGMENT } from '../kit.js';

const TINT = [1, 1, 0.2, 1];
const RECTS = [[-1, 0, 1, 1], [0, 0, 1, 1], [-1, -1, 1, 1], [0, -1, 1, 1]];
const HEAD = `
struct Frame { tint: vec4f };
struct Object { rect: vec4f };
@group(0) @binding(0) var<uniform> frame: Frame;
@group(3) @binding(0) var<uniform> object: Object;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(object.rect.xy + object.rect.zw * vec2f(f32(i & 1u), f32(i >> 1u)), 0.0, 1.0);
}`;
const VERTEX = `
layout(std140) uniform Object_block_0 { vec4 rect; };
void main() { gl_Position = vec4(rect.xy + rect.zw * vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)), 0.0, 1.0); }`;

export default {
  name: 'groups',
  probes: [['out', 16, 16, [255, 255, 51, 255]], ['out', 48, 16, [0, 255, 51, 255]], ['out', 16, 48, [255, 0, 51, 255]], ['out', 48, 48, [255, 255, 51, 255]]],
  build(kit) {
    const out = kit.target('groups out', 64, 64);
    const frameLayout = kit.layout('groups frame', [{ binding: 0, visibility: FRAGMENT, buffer: { minBindingSize: 16 } }]);
    const viewLayout = kit.layout('groups view, empty', []);
    const imageLayout = kit.layout('groups image', [{ binding: 0, visibility: FRAGMENT, texture: {} }, { binding: 1, visibility: FRAGMENT, sampler: {} }]);
    const flatLayout = kit.layout('groups flat', [{ binding: 0, visibility: FRAGMENT, buffer: { minBindingSize: 16 } }]);
    const objectLayout = kit.layout('groups object', [{ binding: 0, visibility: BOTH, buffer: { minBindingSize: 16 } }]);
    const textured = kit.shader('groups textured', {
      wgsl: `${HEAD}
@group(2) @binding(0) var t: texture_2d<f32>;
@group(2) @binding(1) var s: sampler;
@fragment fn fs() -> @location(0) vec4f { return textureSample(t, s, vec2f(0.5, 0.5)) * frame.tint; }`,
      vertex: VERTEX,
      fragment: `
layout(std140) uniform Frame_block_0 { vec4 tint; };
uniform sampler2D t_s;
out vec4 o;
void main() { o = texture(t_s, vec2(0.5, 0.5)) * tint; }`,
      blocks: { Frame_block_0: [0, 0], Object_block_0: [3, 0] },
      textures: { t_s: { texture: [2, 0], sampler: [2, 1] } },
      usesVertexIndex: true,
    });
    const flat = kit.shader('groups flat', {
      wgsl: `${HEAD}
struct Flat { color: vec4f };
@group(2) @binding(0) var<uniform> material: Flat;
@fragment fn fs() -> @location(0) vec4f { return material.color * frame.tint; }`,
      vertex: VERTEX,
      fragment: `
layout(std140) uniform Frame_block_0 { vec4 tint; };
layout(std140) uniform Flat_block_1 { vec4 color; };
out vec4 o;
void main() { o = color * tint; }`,
      blocks: { Frame_block_0: [0, 0], Flat_block_1: [2, 0], Object_block_0: [3, 0] },
      usesVertexIndex: true,
    });
    const strip = { topology: 'triangle-strip' };
    const first = kit.pipeline('groups textured', textured, { groups: [frameLayout, viewLayout, imageLayout, objectLayout], primitive: strip });
    const second = kit.pipeline('groups flat', flat, { groups: [frameLayout, viewLayout, flatLayout, objectLayout], primitive: strip });
    const uniform = (label, numbers) => kit.buffer(label, B.UNIFORM, new Float32Array(numbers));
    const frame = kit.group('groups frame', frameLayout, [{ buffer: uniform('groups tint', TINT) }]);
    const view = kit.group('groups view', viewLayout, []);
    const sampler = kit.keep(kit.rhi.createSampler({ label: 'nearest' }));
    const image = (label, rgba) => kit.group(label, imageLayout, [kit.image(label, 1, 1, rgba).createView(), sampler]);
    const white = image('groups white', [255, 255, 255, 255]), cyan = image('groups cyan', [0, 255, 255, 255]);
    const magenta = kit.group('groups magenta', flatLayout, [{ buffer: uniform('groups magenta', [1, 0, 1, 1]) }]);
    const rects = new Float32Array(RECTS.length * 64);
    RECTS.forEach((rect, i) => rects.set(rect, i * 64));
    const buffer = kit.buffer('groups objects', B.UNIFORM, rects);
    const objects = RECTS.map((_, i) => kit.group(`groups object ${i}`, objectLayout, [{ buffer, offset: i * 256, size: 16 }]));
    return {
      outputs: { out: out.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('groups', out.view));
        pass.setPipeline(first);
        pass.setBindGroup(0, frame);
        pass.setBindGroup(1, view);
        pass.setBindGroup(2, white);
        pass.setBindGroup(3, objects[0]);
        pass.draw(4);
        pass.setBindGroup(2, cyan);
        pass.setBindGroup(3, objects[1]);
        pass.draw(4);
        pass.setPipeline(second);
        pass.setBindGroup(2, magenta);
        pass.setBindGroup(3, objects[2]);
        pass.draw(4);
        pass.setPipeline(first);
        pass.setBindGroup(2, white);
        pass.setBindGroup(3, objects[3]);
        pass.draw(4);
        pass.end();
      },
    };
  },
};
