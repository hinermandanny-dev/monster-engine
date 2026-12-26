// Shaders several scenes draw with.
import { floats, FRAGMENT } from '../kit.js';

// Position (xy, or xyz for depth) and a colour from the vertex buffer.
export function coloured(kit, depth = false) {
  const p = depth ? 'vec3' : 'vec2', xyz = depth ? 'p' : 'vec3f(p, 0.0)', glXyz = depth ? 'p' : 'vec3(p, 0.0)';
  const module = kit.shader(depth ? 'coloured with depth' : 'coloured', {
    wgsl: `
struct V { @builtin(position) pos: vec4f, @location(0) color: vec4f };
@vertex fn vs(@location(0) p: ${p}f, @location(1) color: vec4f) -> V { return V(vec4f(${xyz}, 1.0), color); }
@fragment fn fs(v: V) -> @location(0) vec4f { return v.color; }`,
    vertex: `
layout(location=0) in ${p} p;
layout(location=1) in vec4 color;
out vec4 v_color;
void main() { v_color = color; gl_Position = vec4(${glXyz}, 1.0); }`,
    fragment: `
in vec4 v_color;
out vec4 o;
void main() { o = v_color; }`,
  });
  return { module, buffers: floats(depth ? 3 : 2, 4) };
}

// A fragment shader over the whole viewport, with one group of bindings. `wgsl` is the body of the fragment stage and `glsl`
// that of main(); both have `at`, the texel of the target being drawn. declare: [wgsl, glsl] outside the body. entries: the
// layout's entries, numbered in order. pairs: { glslName: [textureBinding, samplerBinding | null] }. blocks: { name: binding }.
export function over(kit, label, { declare, wgsl, glsl, entries = [], pairs = {}, blocks = {}, target = 'rgba8unorm' }) {
  const module = kit.shader(label, {
    wgsl: `${declare[0]}
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let at = vec2u(position.xy);
  ${wgsl}
}`,
    vertex: 'void main() { gl_Position = vec4(vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0, 0.0, 1.0); }',
    fragment: `${declare[1]}
out vec4 o;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  ${glsl}
}`,
    blocks: Object.fromEntries(Object.entries(blocks).map(([name, binding]) => [name, [0, binding]])),
    textures: Object.fromEntries(Object.entries(pairs).map(([name, [t, s]]) => [name, { texture: [0, t], sampler: s === null ? null : [0, s] }])),
    usesVertexIndex: true,
  });
  const layout = kit.layout(label, entries.map((entry, binding) => ({ binding, visibility: FRAGMENT, ...entry })));
  const pipeline = kit.pipeline(label, module, { groups: [layout], targets: [target] });
  return {
    group: (name, resources) => kit.group(name, layout, resources),
    // Draws into the rectangle [x, y, width, height] of the pass.
    draw(pass, group, [x, y, width, height]) {
      pass.setViewport(x, y, width, height);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
    },
  };
}

// A CPU copy of the texels of one level, to probe against: texels of `channels` values, rows from the top, layer after layer.
export function image(width, height, layers = 1) {
  const texels = Array.from({ length: width * height * layers }, () => [0, 0, 0, 0]);
  const at = (x, y, z = 0) => (z * height + y) * width + x;
  return {
    width, height, layers, texels,
    get: (x, y, z) => texels[at(x, y, z)],
    set(x, y, z, value) { texels[at(x, y, z)] = value; },
    // Every texel as a probe of the output `name`, whose layers follow one another downwards.
    probes: (name, tolerance) => texels.map((value, i) => [name, i % width, Math.floor(i / width), value, tolerance]),
  };
}
export const srgbToLinear = (byte) => {
  const c = byte / 255;
  return Math.round(255 * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
};
