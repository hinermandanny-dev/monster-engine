// Run inside a browser (bundled by leak.test.mjs): everything the rhi can make, made and destroyed in a random order, with
// the browser's own create and delete methods wrapped from outside, so that what is counted does not rest on what the rhi
// says of itself (plan.md section 14, "Leaks").
import { SCENES, lacks, drawScene } from '../src/app/conformance/run.js';
import { createKit, clearPass, floats } from '../src/app/conformance/kit.js';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../src/rhi/types.js';
import { Rng } from '../src/core/rng.js';
import { rhi, open } from './conformance-page.js';

// Every native object that has to be given back, by kind, while it has not been.
const live = new Map();
const of = (kind) => live.get(kind) ?? live.set(kind, new Set()).get(kind);
function wrap(prototype, name, after) {
  const real = prototype?.[name];
  if (!real) return;
  prototype[name] = function (...args) {
    const got = real.apply(this, args);
    after(this, got, args);
    return got;
  };
}
for (const kind of ['Buffer', 'Texture', 'Renderbuffer', 'Sampler', 'Shader', 'Program', 'VertexArray', 'Framebuffer', 'Query']) {
  wrap(WebGL2RenderingContext.prototype, `create${kind}`, (gl, made) => { if (made) of(kind).add(made); });
  wrap(WebGL2RenderingContext.prototype, `delete${kind}`, (gl, none, [gone]) => of(kind).delete(gone));
}
wrap(WebGL2RenderingContext.prototype, 'fenceSync', (gl, made) => { if (made) of('Sync').add(made); });
wrap(WebGL2RenderingContext.prototype, 'deleteSync', (gl, none, [gone]) => of('Sync').delete(gone));
// What WebGPU lets a caller give back. Views, groups, samplers and pipelines it collects itself: the heap answers for them.
for (const kind of ['Buffer', 'Texture', 'QuerySet']) {
  wrap(globalThis.GPUDevice?.prototype, `create${kind}`, (device, made) => of(`GPU${kind}`).add(made));
  wrap(globalThis[`GPU${kind}`]?.prototype, 'destroy', (object) => of(`GPU${kind}`).delete(object));
}

// The devices asked for, and how many the browser still holds: after collecting the garbage, a thrown away one is not.
const devices = [];
const request = globalThis.GPUAdapter?.prototype.requestDevice;
if (request) {
  globalThis.GPUAdapter.prototype.requestDevice = async function (...args) {
    const device = await request.apply(this, args);
    devices.push(new WeakRef(device));
    return device;
  };
}
export const devicesHeld = () => ({ made: devices.length, held: devices.filter((d) => d.deref()).length });

export const counts = () => Object.fromEntries([...live].filter(([, set]) => set.size).map(([kind, set]) => [kind, set.size]).sort());

const WGSL = `
@group(0) @binding(0) var<uniform> tint: vec4f;
@vertex fn vs(@location(0) p: vec2f) -> @builtin(position) vec4f { return vec4f(p, 0.0, 1.0); }
@fragment fn fs() -> @location(0) vec4f { return tint; }`;
const GLSL = {
  vertex: 'layout(location = 0) in vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }\n',
  fragment: 'layout(std140) uniform Tint { vec4 tint; };\nout vec4 o;\nvoid main() { o = tint; }\n',
};

// A module that outlives everything made with it: what a backend keeps under it must not grow as layouts come and go.
let lasting = null, rng = null;

// One of each thing the scenes do not do: streams, uploads cancelled and finished, pipelines destroyed while they compile,
// reads of every kind, the canvas at changing sizes, timed passes.
async function turnover(kit, i) {
  const layout = kit.layout(`tint ${i}`, [{ binding: 0, visibility: S.FRAGMENT, buffer: { type: 'uniform', minBindingSize: 16 * (1 + (i % 3)) } }]);
  const uniform = kit.buffer(`tint ${i}`, B.UNIFORM, new Float32Array(16).fill(0.5));
  const group = kit.group(`tint ${i}`, layout, [{ buffer: uniform }]);
  const pipeline = kit.pipeline(`tint ${i}`, lasting, { groups: [layout], buffers: floats(2), primitive: { cullMode: i & 1 ? 'back' : 'none' } });
  // Destroyed before it was built.
  rhi.createRenderPipeline({ label: `dropped ${i}`, layout: kit.keep(rhi.createPipelineLayout({ label: 'dropped', bindGroupLayouts: [layout] })),
    vertex: { module: lasting, buffers: floats(2) }, fragment: { module: lasting, targets: [{ format: 'r8unorm' }] } }).destroy();
  await rhi.pipelinesReady();

  const stream = rhi.stream(B.VERTEX, { label: `stream ${i}` });
  const vertices = kit.buffer(`vertices ${i}`, B.VERTEX | B.COPY_SRC, new Float32Array([-1, -1, 3, -1, -1, 3]));
  const indices = kit.buffer(`indices ${i}`, B.INDEX | B.COPY_SRC, new Uint16Array([0, 1, 2, 0]), { indexFormat: 'uint16' });
  const target = kit.target(`out ${i}`, 8 + rng.intBelow(8), 8);
  const many = kit.target(`many ${i}`, 8, 8, 'rgba8unorm', { sampleCount: 4, usage: T.RENDER_ATTACHMENT });
  const single = kit.target(`resolved ${i}`, 8, 8);
  const copied = kit.keep(rhi.createBuffer({ label: `copied ${i}`, size: 24, usage: B.COPY_SRC | B.COPY_DST }));
  const late = rhi.createBuffer({ label: `late ${i}`, size: 4096, usage: B.COPY_DST });
  const cancelled = rhi.uploads.buffer(late, 0, new Uint8Array(4096)).promise.then(() => 'written', (e) => e.code);
  late.destroy();
  const uploaded = rhi.uploads.buffer(copied, 0, new Uint8Array(24));

  rhi.canvas.width = 32 + 16 * (i % 3);
  rhi.beginFrame();
  const at = stream.alloc(24);
  stream.f32.set([-1, -1, 3, -1, -1, 3], at / 4);
  const encoder = rhi.createCommandEncoder(`turnover ${i}`);
  for (const view of [target.view, rhi.surface.getCurrentTexture().createView()]) {
    const format = view === target.view ? 'rgba8unorm' : rhi.surface.format;
    if (format !== 'rgba8unorm') continue;   // WebGPU's canvas has its own format: the clear below is its pass
    const pass = encoder.beginRenderPass({ ...clearPass('draw', view), timer: 'turnover' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.setVertexBuffer(0, stream.buffer, at);
    pass.draw(3);
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint16');
    pass.drawIndexed(3);
    pass.end();
  }
  encoder.beginRenderPass(clearPass('screen', rhi.surface.getCurrentTexture().createView())).end();
  encoder.beginRenderPass({ label: 'resolve', colorAttachments: [{ view: many.view, resolveTarget: single.view, loadOp: 'clear', storeOp: 'discard' }] }).end();
  encoder.copyBufferToBuffer(vertices, 0, copied, 0, 24);
  rhi.queue.submit([encoder.finish()]);
  const reads = [rhi.readTexture(single.texture), rhi.readBuffer(copied), rhi.readBuffer(indices), rhi.readTexture(rhi.surface.getCurrentTexture())];
  rhi.endFrame();
  await Promise.all(reads);
  await uploaded.promise;
  stream.destroy();
  return cancelled;
}

// Everything at once, in a random order, a few alive at a time; then nothing. -> { made, cancelled }
async function round(n, turns) {
  const units = [...SCENES.filter((s) => !lacks(rhi, s).length), ...Array.from({ length: turns }, (_, i) => i)];
  for (let i = units.length - 1; i > 0; i--) {
    const j = rng.intBelow(i + 1);
    [units[i], units[j]] = [units[j], units[i]];
  }
  const alive = [], cancelled = new Set();
  let made = 0;
  const count = () => rhi.report().count;
  for (const unit of units) {
    const kit = createKit(rhi), before = count();
    if (typeof unit === 'number') cancelled.add(await turnover(kit, n * 100 + unit));
    else {
      const built = unit.build(kit);
      await rhi.pipelinesReady();
      // A frame of its own, so that the ring's pages are used again; some scenes begin theirs in render.
      if (rhi.beginFrame()) rhi.endFrame();
      const encoder = rhi.createCommandEncoder(unit.name);
      built.render(encoder);
      rhi.queue.submit([encoder.finish()]);
      const output = Object.values(built.outputs)[0];
      const read = rhi.readTexture(output.texture ?? output, { mipLevel: output.mipLevel ?? 0 });
      await read;
    }
    made += count() - before;
    alive.push(kit);
    while (alive.length > rng.intBelow(4)) alive.splice(rng.intBelow(alive.length), 1)[0].destroy();
  }
  while (alive.length) alive.splice(rng.intBelow(alive.length), 1)[0].destroy();
  await rhi.pipelinesReady();
  return { made, cancelled: [...cancelled] };
}

// The ring keeps the most pages a frame ever took, in the set of that frame: given more than any scene takes, in all three
// sets, its number is settled before anything is measured, whatever order the scenes come in.
function warmRing() {
  for (let n = 0; n < 3; n++) {
    rhi.beginFrame();
    for (let i = 0; i < 8; i++) rhi.uniforms.alloc(256 * 1024);
    rhi.endFrame();
  }
}

export async function start(backend) {
  // No number of forced losses is to end in dead.
  await open(backend, {}, { lossLimit: { count: 1e9, window: 1 } });
  // What was made on a lost device is gone with it, and nothing will give it back.
  rhi.onLost(() => live.clear());
  rng = new Rng('leak', 1);
  lasting = rhi.createShaderModule({ label: 'lasting', wgsl: WGSL, glsl: { vertex: `#version 300 es\n${GLSL.vertex}`,
    fragment: `#version 300 es\nprecision highp float;\n${GLSL.fragment}` }, gl: { blocks: { Tint: [0, 0] }, textures: {}, firstInstance: null } });
  warmRing();
}

// -> what there is after a round: the natives not given back, and what the rhi counts.
export async function churn(n, turns) {
  const done = await round(n, turns);
  // A fence is waited for by a timer: the last reads' answers may still be on their way.
  for (let i = 0; i < 50 && live.get('Sync')?.size; i++) await new Promise((yes) => setTimeout(yes, 10));
  const report = rhi.report();
  return { ...done, natives: counts(), count: report.count, internal: report.internal, errors: rhi.diag.entries() };
}

// A long run of drawing with the device taken away, at a random operation of a build or a draw and now and then again while
// it comes back. A few scenes stay built across the losses and are drawn again. -> { drawn, lost, wrong, count, errors }
export async function soak(turns) {
  warmRing();
  const scenes = SCENES.filter((s) => !lacks(rhi, s).length), alive = [], wrong = [], before = rhi.describe().losses.length;
  let drawn = 0, left = 0;
  // Once armed it fires once: a scene of thousands of operations would never end if it were lost every few hundred.
  const arm = () => { left = 1 + rng.intBelow(60); };
  rhi.debug.onOp(() => {
    if (left && !--left) {
      rhi.debug.lose();
      if (!rng.intBelow(4)) arm();
    }
  });
  const draw = async ({ scene, built }) => {
    await rhi.whenReady();
    // A frame of its own, so that the ring's pages are used again.
    if (rhi.beginFrame()) rhi.endFrame();
    arm();
    const got = await drawScene(rhi, scene, built);
    drawn++;
    if (got.wrong.length) wrong.push({ name: scene.name, wrong: got.wrong });
  };
  for (let i = 0; i < turns && wrong.length < 3; i++) {
    const scene = scenes[rng.intBelow(scenes.length)], kit = createKit(rhi);
    await rhi.whenReady();
    arm();
    alive.push({ scene, kit, built: scene.build(kit) });
    await draw(alive.at(-1));
    await draw(alive[rng.intBelow(alive.length)]);
    while (alive.length > 3) alive.splice(rng.intBelow(alive.length), 1)[0].kit.destroy();
  }
  left = 0;
  while (alive.length) alive.pop().kit.destroy();
  rhi.debug.onOp(null);
  await rhi.pipelinesReady();
  await rhi.whenReady();
  return { drawn, lost: rhi.describe().losses.length - before, wrong, count: rhi.report().count, errors: rhi.diag.entries().filter((e) => e.level === 'error') };
}

export function dispose() {
  rhi.dispose();
  return counts();
}
