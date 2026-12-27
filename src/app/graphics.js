// The graphics of the running page (plan.md section 11): the rhi on the window's canvas, the asset registry that fills it,
// and each frame. The picture itself is a cleared screen: what is drawn in it is the renderer's (pass 4).
import { bootRhi } from '../rhi/boot.js';
import { LIMITS } from '../rhi/types.js';
import { createRegistry } from '../assets/registry.js';
import { registerGpuAssets } from '../assets/gpu.js';
import { createSurfaceSize } from '../platform/surface.js';

// The page's own background, so that the panel stands on one colour while there is nothing else to see.
export const CLEAR = Object.freeze([16 / 255, 20 / 255, 28 / 255, 1]);

// clock: stopped while there is no device, so that the game does not run where nobody sees it.
// -> { rhi, registry, frame(), describe() }
export async function startGraphics({ canvas, panel, log, query, fault, clock, dev, progress }) {
  const rhi = await bootRhi({ backend: query.get('backend') ?? 'auto', canvas, gpu: navigator.gpu, log,
    validate: dev || query.has('validate'), progress });
  const registry = createRegistry({ report: (level, code, message) => log[level]('assets', code, message) });
  registerGpuAssets(registry, rhi);
  const size = createSurfaceSize({ max: LIMITS.textureSize2d });
  size.watch(rhi.canvas);

  panel.set('graphics', `${rhi.backend === 'webgpu' ? 'WebGPU' : 'WebGL2'} (${rhi.reason})`);
  const { info } = rhi;
  panel.set('adapter', `${info.renderer ?? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ')}${info.software ? ' (software)' : ''}`);
  const state = (text) => panel.set('graphics state', text);
  state('ready');

  // What the clock was before the device went: a second loss before the first is over must not overwrite it.
  let paused = null;
  rhi.onLost(({ reason }) => {
    paused ??= clock.paused;
    clock.setPaused(true);
    state(`lost (${reason}), bringing it back`);
  });
  rhi.onRestore(() => {
    clock.setPaused(paused);
    paused = null;
    state('ready');
  });
  rhi.onDead((why) => {
    state('gone');
    const links = [{ label: 'Reload the page', href: location.href }];
    // The other backend may hold up where this one did not.
    if (rhi.backend === 'webgpu') {
      const other = new URLSearchParams(location.search);
      other.set('backend', 'webgl2');
      links.push({ label: 'Reload with WebGL2', href: `?${other}` });
    }
    fault.fatal(`The graphics cannot be brought back: ${why}. Load the page again.`, links);
  });

  const attachment = { view: null, loadOp: 'clear', storeOp: 'store', clearValue: CLEAR };
  const pass = { label: 'frame', colorAttachments: [attachment] };
  const list = [null];
  let shown = false;
  function frame() {
    registry.update();
    size.watch(rhi.canvas);   // another one after a context that did not come back
    const next = size.take();
    if (next) {
      rhi.surface.resize(next.width, next.height);
      panel.set('picture', `${next.width}x${next.height}`);
    }
    if (size.hidden || !rhi.beginFrame()) return;
    const encoder = rhi.createCommandEncoder('frame');
    attachment.view = rhi.surface.getCurrentTexture().createView();
    encoder.beginRenderPass(pass).end();
    list[0] = encoder.finish();
    rhi.queue.submit(list);
    rhi.endFrame();
    // Out of sight until it has the game's picture: the self-check drew on it.
    if (!shown) {
      rhi.canvas.style.visibility = '';
      shown = true;
    }
  }

  return { rhi, registry, frame, describe: () => ({ pixelRatio: devicePixelRatio, ...rhi.describe() }) };
}
