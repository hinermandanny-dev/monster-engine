// The composition root: the only place that wires the layers together.
import { isLittleEndian } from '../core/endian.js';
import { createLog, formatEntry } from '../core/log.js';
import { createPanel } from './diagnostics.js';
import { Clock, MAX_SCALE } from '../core/time.js';
import { Schema } from '../sim/ecs/schema.js';
import { World } from '../sim/ecs/world.js';
import { Sim } from '../sim/sim.js';
import { Recorder } from '../sim/replay.js';
import { hashState } from '../sim/state.js';
import { createLoop } from '../platform/loop.js';
import { createCheck } from '../sim/proving/check.js';

const fault = window.ME_FAULT;

// Time controls: P pauses, O steps one tick while paused, [ and ] halve and double the speed.
function runSim(sim, panel) {
  const clock = new Clock();
  let frames = 0, shownAt = performance.now();
  const show = () => {
    panel.set('tick', sim.tick);
    panel.set('time', `${clock.paused ? 'paused' : 'running'}, speed ${clock.scale}x, ${clock.dropped} ticks dropped`);
  };
  const frame = () => {
    frames += 1;
    const now = performance.now();
    if (now - shownAt < 250) return;
    panel.set('frames per second', Math.round((frames * 1000) / (now - shownAt)));
    frames = 0;
    shownAt = now;
    show();
  };
  const loop = createLoop({ clock, tick: () => sim.step(), frame });
  const keys = {
    KeyP: () => clock.setPaused(!clock.paused),
    KeyO: () => clock.step(),
    BracketLeft: () => clock.setScale(Math.max(0.25, clock.scale / 2)),
    BracketRight: () => clock.setScale(Math.min(MAX_SCALE, clock.scale * 2)),
  };
  addEventListener('keydown', (e) => {
    if (!keys[e.code] || e.repeat) return;
    keys[e.code]();
    show();
  });
  show();
  return { clock, start: () => loop.start(), stop: () => loop.stop(), get running() { return loop.running; } };
}

const CHECK_SLICE = 20;   // ticks of the determinism check between two chances for the page to do something else

// Runs the determinism check on timers, a slice at a time, and says whether this machine got the build machine's result.
function selfCheck(panel, log) {
  let advance = null;
  const slice = () => {
    advance ??= createCheck();
    const hash = advance(CHECK_SLICE);
    if (hash === null) { setTimeout(slice); return; }
    advance = null;
    if (hash === __PROOF_HASH__) { panel.set('determinism', 'match'); return; }
    panel.set('determinism', `MISMATCH: ${hash} here, ${__PROOF_HASH__} at the build`);
    log.error('determinism', 'mismatch', `this machine computes ${hash}, the build computed ${__PROOF_HASH__}`);
  };
  panel.set('determinism', 'checking');
  setTimeout(slice);
}

function boot() {
  const status = document.getElementById('status');
  if (!isLittleEndian()) {
    status.textContent = 'Monster Engine cannot run on a big-endian processor.';
    fault.fatal(status.textContent);
    return;
  }
  const verbose = new URLSearchParams(location.search).get('log') === 'debug';
  const log = createLog({
    now: () => performance.now(),
    sinkLevel: verbose ? 'debug' : 'warn',
    sink: (entry) => (console[entry.level] ?? console.log)(formatEntry(entry)),
  });
  log.info('boot', 'start', `build ${__BUILD_ID__}`);

  const panel = createPanel(document.getElementById('panel'));
  panel.set('build', __BUILD_ID__);
  panel.set('browser', navigator.userAgent);
  addEventListener('keydown', (e) => { if (e.code === 'Backquote' && !e.repeat) panel.toggle(); });

  // The world has nothing in it yet: what later passes add becomes components and systems of this simulation.
  const sim = new Sim(new World(new Schema()), { seed: 1, verify: __DEV__ }).build();
  // Every run is recorded from its first tick, so that a fault report can be played again.
  const recorder = new Recorder(sim, { build: __BUILD_ID__ });
  const loop = runSim(sim, panel);
  fault.setContext(() => ({
    tick: sim.tick, 'state hash': hashState(sim), replay: JSON.stringify(recorder.replay()),
    'last log lines': log.entries(50).map(formatEntry),
  }));
  fault.onFault(() => loop.stop());

  status.textContent = `Monster Engine, build ${__BUILD_ID__}`;
  window.ME = { build: __BUILD_ID__, log, panel, sim, loop, clock: loop.clock, hash: () => hashState(sim), replay: () => recorder.replay(), fault: () => fault.state(), report: () => fault.report() };
  loop.start();
  selfCheck(panel, log);
}

boot();
fault.booted();
