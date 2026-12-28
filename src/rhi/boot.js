// Which backend the game runs on (plan.md section 10): WebGPU if it opens and passes the self-check, otherwise WebGL2 on a
// fresh canvas, and why is kept. Asked for by name, only that one is tried. rhi.describe().boot holds what happened.
import { createRhi } from './rhi.js';
import { runProbe } from './probe.js';
import { swapCanvas } from './canvas.js';
import { RhiError } from './types.js';

// progress: where given, it is filled while the boot goes on, so that a report made before there is an answer says what is
// being waited for. It becomes rhi.describe().boot.
export async function bootRhi({ backend = 'auto', canvas, replaceCanvas = swapCanvas, log = null, timers = globalThis, probeTimeout, progress = {}, ...options } = {}) {
  if (!['auto', 'webgpu', 'webgl2'].includes(backend)) throw new RhiError('backend', `there is no backend "${backend}"`);
  // tried: the backends given up, each with why, its self-check and its log. steps: the self-check of the one in use.
  // doing: the call the browser has not answered yet. trying: what is known of the hardware of the backend being tried
  // (info, supported, features, limits, caps, the canvas format), filled as it is learned; a backend given up keeps it.
  const boot = Object.assign(progress, { asked: backend, doing: null, tried: [], steps: [] });
  for (const name of backend === 'auto' ? ['webgpu', 'webgl2'] : [backend]) {
    // A canvas that has given one kind of context never gives another.
    if (boot.tried.length) canvas = replaceCanvas(canvas) ?? canvas;
    const reason = boot.tried.length ? `WebGPU: ${boot.tried[0].error}` : backend === 'auto' ? 'WebGPU is there' : 'asked for';
    let rhi = null, steps = [];
    const found = boot.trying = { backend: name };
    try {
      rhi = await createRhi({ ...options, backend: name, canvas, replaceCanvas, log, timers, reason, boot, readableSurface: true,
        found, onStep: (what) => { boot.doing = what; } });
      boot.doing = `${name}: the self-check`;
      steps = await runProbe(rhi, { timers, timeout: probeTimeout });
      const bad = steps.find((s) => !s.ok);
      if (bad) throw new RhiError('probe', `the self-check failed at "${bad.name}": expected ${bad.expected}, got ${bad.got}`);
      boot.steps = steps;
      boot.doing = null;
      delete boot.trying;   // the one in use says all of it itself
      return rhi;
    } catch (e) {
      boot.tried.push({ ...found, code: e.code ?? 'threw', error: e.message, steps, log: rhi?.diag.entries() ?? [] });
      rhi?.dispose();
      delete boot.trying;
      // A browser without WebGPU is an ordinary thing; anything else that sends us away from a backend is not.
      log?.write(e.code === 'no-webgpu' ? 'info' : 'warn', 'rhi', 'backend-refused', `${name}: ${e.message}`);
    }
  }
  boot.doing = null;
  const error = new RhiError('no-graphics', boot.tried.map((t) => `${t.backend === 'webgpu' ? 'WebGPU' : 'WebGL2'}: ${t.error}`).join('; '));
  error.boot = boot;
  throw error;
}
