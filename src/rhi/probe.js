// The boot self-check (plan.md section 10): before the game uses a backend it draws with it and reads back what came out. A
// driver that accepts everything and shows black is found here, by name, on hardware nobody here has.
// Drawn: a clear, an indexed textured triangle pair whose uniform is at a dynamic offset, a depth test; into a target of our
// own, then into the surface, whose canvas is read as the screen gets it.
import { RhiError, BufferUsage as B, TextureUsage as T, ShaderStage as S } from './types.js';

export const PROBE_SIZE = 16;
export const PROBE_TIMEOUT_MS = 30_000;

// What is drawn: a yellow quad in the top left quarter, then a green half on the left that is farther away, so that the depth
// test keeps the yellow, over a blue clear. Nothing is symmetric: a picture turned or mirrored is wrong.
const BLUE = [0, 0, 255, 255], GREEN = [0, 255, 0, 255], YELLOW = [255, 255, 0, 255];
const PLACES = [['clear', 12, 8, BLUE], ['textured triangle, uniform at a dynamic offset', 4, 12, GREEN], ['depth test', 4, 4, YELLOW]];

const WGSL = `
struct Tint { color: vec4f };
@group(0) @binding(0) var<uniform> u: Tint;
@group(0) @binding(1) var t: texture_2d<f32>;
@group(0) @binding(2) var s: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) p: vec3f, @location(1) uv: vec2f) -> V { return V(vec4f(p, 1.0), uv); }
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(t, s, v.uv) * u.color; }`;
const VERTEX = `#version 300 es
layout(location=0) in vec3 p;
layout(location=1) in vec2 uv;
out vec2 v_uv;
void main() { v_uv = uv; gl_Position = vec4(p, 1.0); }`;
const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(std140) uniform Tint_block_0 { vec4 color; };
uniform sampler2D t_s;
in vec2 v_uv;
out vec4 o;
void main() { o = texture(t_s, v_uv) * color; }`;

// Two quads of x, y, z, u, v; counter-clockwise. The first samples the white texel, the second the green one.
const VERTICES = new Float32Array([
  -1, 0, 0.25, 0.25, 0.5, 0, 0, 0.25, 0.25, 0.5, 0, 1, 0.25, 0.25, 0.5, -1, 1, 0.25, 0.25, 0.5,
  -1, -1, 0.75, 0.75, 0.5, 0, -1, 0.75, 0.75, 0.5, 0, 1, 0.75, 0.75, 0.5, -1, 1, 0.75, 0.75, 0.5,
]);
const INDICES = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);

// The red, green, blue and alpha of a texel of a read, whatever the order its format keeps them in.
function texel({ data, bytesPerRow, format }, x, y) {
  const at = y * bytesPerRow + x * 4, out = [data[at], data[at + 1], data[at + 2], data[at + 3]];
  if (format.startsWith('bgra')) [out[0], out[2]] = [out[2], out[0]];
  return out;
}

// -> [{ name, expected, got, ok }]. Throws where the drawing itself cannot be done. Leaves nothing behind.
async function draw(rhi) {
  const made = [];
  const keep = (object) => (made.push(object), object);
  try {
    const surface = rhi.surface;
    surface.resize(PROBE_SIZE, PROBE_SIZE);
    const vertices = keep(rhi.createBuffer({ label: 'probe vertices', size: VERTICES.byteLength, usage: B.VERTEX | B.COPY_DST }));
    const indices = keep(rhi.createBuffer({ label: 'probe indices', size: INDICES.byteLength, usage: B.INDEX | B.COPY_DST, indexFormat: 'uint16' }));
    // The tint in use is the second: at the first there is black.
    const tints = keep(rhi.createBuffer({ label: 'probe tints', size: 512, usage: B.UNIFORM | B.COPY_DST }));
    const image = keep(rhi.createTexture({ label: 'probe texels', size: [2, 1], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST }));
    rhi.queue.writeBuffer(vertices, 0, VERTICES);
    rhi.queue.writeBuffer(indices, 0, INDICES);
    rhi.queue.writeBuffer(tints, 256, new Float32Array([1, 1, 0, 1]));
    rhi.queue.writeTexture({ texture: image }, new Uint8Array([255, 255, 255, 255, 0, 255, 0, 255]), { bytesPerRow: 8 }, [2, 1]);
    const module = keep(rhi.createShaderModule({ label: 'probe shader', wgsl: WGSL, glsl: { vertex: VERTEX, fragment: FRAGMENT },
      gl: { blocks: { Tint_block_0: [0, 0] }, textures: { t_s: { texture: [0, 1], sampler: [0, 2] } }, firstInstance: null } }));
    const layout = keep(rhi.createBindGroupLayout({ label: 'probe bindings', entries: [
      { binding: 0, visibility: S.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: 16 } },
      { binding: 1, visibility: S.FRAGMENT, texture: {} }, { binding: 2, visibility: S.FRAGMENT, sampler: {} }] }));
    const group = keep(rhi.createBindGroup({ label: 'probe group', layout, entries: [{ binding: 0, resource: { buffer: tints, size: 16 } },
      { binding: 1, resource: image.createView() }, { binding: 2, resource: keep(rhi.createSampler({ label: 'probe sampler' })) }] }));
    const pipelineLayout = keep(rhi.createPipelineLayout({ label: 'probe layout', bindGroupLayouts: [layout] }));
    const pipeline = (label, format) => keep(rhi.createRenderPipeline({ label, layout: pipelineLayout,
      vertex: { module, buffers: [{ arrayStride: 20, attributes: [{ format: 'float32x3', offset: 0, shaderLocation: 0 },
        { format: 'float32x2', offset: 12, shaderLocation: 1 }] }] },
      fragment: { module, targets: [{ format }] }, primitive: { cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' } }));
    const target = keep(rhi.createTexture({ label: 'probe target', size: [PROBE_SIZE, PROBE_SIZE], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT | T.COPY_SRC }));
    const depth = keep(rhi.createTexture({ label: 'probe depth', size: [PROBE_SIZE, PROBE_SIZE], format: 'depth32float', usage: T.RENDER_ATTACHMENT }));
    const offscreen = pipeline('probe pipeline', 'rgba8unorm'), onscreen = pipeline('probe surface pipeline', surface.format);
    const { failed } = await rhi.pipelinesReady();
    if (failed) throw new RhiError('probe', `${failed} of the self-check's pipelines could not be built`);

    const offsets = new Uint32Array([256]);
    const encoder = rhi.createCommandEncoder('probe');
    for (const [view, drawn] of [[target.createView(), offscreen], [surface.getCurrentTexture().createView(), onscreen]]) {
      const pass = encoder.beginRenderPass({ label: 'probe', colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 1, 1] }],
        depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1 } });
      pass.setPipeline(drawn);
      pass.setBindGroup(0, group, offsets);
      pass.setVertexBuffer(0, vertices);
      pass.setIndexBuffer(indices, 'uint16');
      pass.drawIndexed(6);
      pass.drawIndexed(6, 1, 6);
      pass.end();
    }
    rhi.queue.submit([encoder.finish()]);
    // Both asked for in this task: a canvas has its picture no longer than that.
    const reads = [rhi.readTexture(target), rhi.readCanvas()];
    const [own, shown] = await Promise.all(reads);

    const steps = [];
    const step = (name, expected, got) => steps.push({ name, expected, got, ok: got.every((v, i) => Math.abs(v - expected[i]) <= 2) });
    for (const [name, x, y, expected] of PLACES) step(name, expected, texel(own, x, y));
    for (const [name, x, y, expected] of PLACES) step(`on the canvas: ${name}`, expected, texel(shown, x, y));
    return steps;
  } finally {
    for (let i = made.length - 1; i >= 0; i--) made[i].destroy();
  }
}

// -> the steps. A device lost on the way is waited for and everything is drawn again. A driver that never answers is one
// that does not work.
export async function runProbe(rhi, { timers = globalThis, timeout = PROBE_TIMEOUT_MS } = {}) {
  const errors = rhi.diag.errors;
  let timer = null;
  const late = new Promise((_, no) => { timer = timers.setTimeout(() => no(new RhiError('probe', `the self-check had no answer in ${timeout / 1000} s`)), timeout); });
  const drawn = async () => {
    for (;;) {
      await rhi.whenReady();
      try {
        const steps = await draw(rhi);
        // The check asks: without `validate` nothing else may have looked yet.
        await rhi.drainErrors();
        return steps;
      }
      catch (e) { if (e.code !== 'lost') throw e; }
    }
  };
  try {
    const steps = await Promise.race([drawn(), late]);
    const raised = rhi.diag.errors - errors;
    steps.push({ name: 'no error from the driver', expected: [0], got: [raised], ok: raised === 0 });
    return steps;
  } finally { timers.clearTimeout(timer); }
}
