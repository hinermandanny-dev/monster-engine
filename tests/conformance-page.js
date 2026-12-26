// Run inside a browser (bundled by conformance.test.mjs): the suite, and the orientation scene on the canvas.
import { createRhi } from '../src/rhi/rhi.js';
import { BufferUsage, ShaderStage } from '../src/rhi/types.js';
import { SCENES, runScene, picture, probe, lacks } from '../src/app/conformance/run.js';
import { createKit, clearPass } from '../src/app/conformance/kit.js';

export let rhi = null;

export async function open(backend, force = {}, options = {}) {
  const canvas = document.body.appendChild(document.createElement('canvas'));
  canvas.width = canvas.height = 64;
  rhi = await createRhi({ backend, canvas, gpu: navigator.gpu, validate: true, readableSurface: true, force, ...options });
}

export const names = () => SCENES.map((s) => s.name);

export async function scene(name) {
  const before = rhi.diag.errors, asked = SCENES.find((s) => s.name === name), missing = lacks(rhi, asked);
  if (missing.length) return { missing };
  const got = await runScene(rhi, asked);
  return { ...got, errors: rhi.diag.errors === before ? [] : rhi.diag.entries(), skipped: rhi.stats.skippedDraws, left: rhi.report().count };
}

// Draws the orientation scene to the screen on `frames` successive frames, and reads the surface in the task of the last.
export async function screen(frames) {
  const orientation = SCENES.find((s) => s.name === 'orientation');
  const kit = createKit(rhi, rhi.surface.format);
  const built = orientation.build(kit);
  await rhi.pipelinesReady();
  let read;
  for (let i = 0; i < frames; i++) {
    await new Promise(requestAnimationFrame);
    const encoder = rhi.createCommandEncoder('screen');
    built.render(encoder, rhi.surface.getCurrentTexture().createView());
    rhi.queue.submit([encoder.finish()]);
    if (i === frames - 1) read = rhi.readTexture(rhi.surface.getCurrentTexture());
  }
  const shown = picture(await read);
  // The canvas keeps the last frame; the kit is not freed, so nothing is drawn over it.
  return { wrong: probe({ out: shown }, orientation.probes), errors: rhi.diag.entries(), format: rhi.surface.format };
}

// A surface starts every frame empty: what one frame drew is not there for the next to load. -> the two frames' pictures.
export async function fresh() {
  const read = async (loadOp) => {
    await new Promise(requestAnimationFrame);
    rhi.beginFrame();
    const view = rhi.surface.getCurrentTexture().createView();
    const encoder = rhi.createCommandEncoder('fresh');
    encoder.beginRenderPass({ label: 'fresh', colorAttachments: [{ view, loadOp, storeOp: 'store', clearValue: [1, 1, 1, 1] }] }).end();
    rhi.queue.submit([encoder.finish()]);
    const got = rhi.readTexture(rhi.surface.getCurrentTexture());
    rhi.endFrame();
    return picture(await got).values.slice(0, 4);
  };
  return { drawn: await read('clear'), loaded: await read('load'), errors: rhi.diag.entries() };
}

// A compute pass and a render pass with enough work to take time, and the times the rhi then has for them.
export async function timings() {
  const kit = createKit(rhi);
  // The sum is kept, so that no compiler can drop the loop.
  let layout = null, group = null;
  if (rhi.caps.compute) {
    const sum = kit.keep(rhi.createBuffer({ label: 'spin sum', size: 4, usage: BufferUsage.STORAGE }));
    layout = kit.layout('spin', [{ binding: 0, visibility: ShaderStage.COMPUTE, buffer: { type: 'storage' } }]);
    group = kit.group('spin', layout, [{ buffer: sum }]);
  }
  const spin = rhi.caps.compute ? kit.computePipeline('spin', kit.shader('spin', { wgsl: `
@group(0) @binding(0) var<storage, read_write> sum: array<atomic<u32>>;
@compute @workgroup_size(64) fn cs(@builtin(global_invocation_id) id: vec3u) {
  var x = id.x;
  for (var i = 0u; i < 20000u; i++) { x = x * 1664525u + 1013904223u; }
  atomicAdd(&sum[0], x);
}` }), [layout]) : null;
  const out = kit.target('timed out', 1024, 1024);
  await rhi.pipelinesReady();
  const encoder = rhi.createCommandEncoder('timed');
  if (spin) {
    const work = encoder.beginComputePass({ label: 'spin', timer: 'spin' });
    work.setPipeline(spin);
    work.setBindGroup(0, group);
    work.dispatchWorkgroups(64);
    work.end();
  }
  for (let i = 0; i < 4; i++) encoder.beginRenderPass({ ...clearPass('fill', out.view), timer: 'fill' }).end();
  rhi.queue.submit([encoder.finish()]);
  // The work has ended once a read after it answers; the times are a few tasks behind.
  await rhi.readTexture(out.texture, { size: [1, 1] });
  for (let i = 0; i < 100 && rhi.caps.timestamps && !('fill' in rhi.timings); i++) await new Promise((done) => setTimeout(done, 20));
  kit.destroy();
  return { flag: rhi.caps.timestamps, timings: { ...rhi.timings }, errors: rhi.diag.entries() };
}
