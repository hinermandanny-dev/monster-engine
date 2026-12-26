// Run inside a browser (bundled by conformance.test.mjs): the suite, and the orientation scene on the canvas.
import { createRhi } from '../src/rhi/rhi.js';
import { SCENES, runScene, picture, probe } from '../src/app/conformance/run.js';
import { createKit } from '../src/app/conformance/kit.js';

let rhi = null;

export async function open(backend) {
  const canvas = document.body.appendChild(document.createElement('canvas'));
  canvas.width = canvas.height = 64;
  rhi = await createRhi({ backend, canvas, gpu: navigator.gpu, validate: true, readableSurface: true });
}

export const names = () => SCENES.map((s) => s.name);

export async function scene(name) {
  const before = rhi.diag.errors;
  const got = await runScene(rhi, SCENES.find((s) => s.name === name));
  return { ...got, errors: rhi.diag.errors === before ? [] : rhi.diag.entries(), skipped: rhi.stats.skippedDraws, left: rhi.report().count };
}

// Builds every scene and waits for its pipelines: the hand-written GLSL compiles and links. -> what failed
export async function links() {
  const failed = [];
  let pipelines = 0;
  for (const s of SCENES) {
    const kit = createKit(rhi);
    s.build(kit);
    const got = await rhi.pipelinesReady();
    pipelines += got.ready;
    failed.push(...rhi.describe().pipelines.failed);
    kit.destroy();
  }
  return { failed, pipelines, errors: rhi.diag.entries(), left: rhi.report().count };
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
