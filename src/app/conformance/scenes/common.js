// Shaders several scenes draw with.
import { floats } from '../kit.js';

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
