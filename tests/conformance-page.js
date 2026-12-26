// Run inside a browser (bundled by conformance.test.mjs): the suite, and the orientation scene on the canvas.
import { createRhi } from '../src/rhi/rhi.js';
import { SCENES, runScene, picture, probe } from '../src/app/conformance/run.js';
import { createKit } from '../src/app/conformance/kit.js';

let rhi = null;

export async function open(backend, force = {}) {
  const canvas = document.body.appendChild(document.createElement('canvas'));
  canvas.width = canvas.height = 64;
  rhi = await createRhi({ backend, canvas, gpu: navigator.gpu, validate: true, readableSurface: true, force });
}

export const names = () => SCENES.map((s) => s.name);

export async function scene(name) {
  const before = rhi.diag.errors;
  const got = await runScene(rhi, SCENES.find((s) => s.name === name));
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
