// The composition root: the only place that wires the layers together.
import { isLittleEndian } from '../core/endian.js';
import { createLog, formatEntry } from '../core/log.js';
import { createPanel } from './diagnostics.js';
import { Clock, MAX_SCALE } from '../core/time.js';
import { makeSimulation } from './simulation.js';
import { createWatch } from './watch.js';
import { Recorder } from '../sim/replay.js';
import { hashState } from '../sim/state.js';
import { createLoop } from '../platform/loop.js';
import { createScheduler } from '../core/jobs/scheduler.js';
import { createInline } from '../core/jobs/inline.js';
import { workerSpawner } from '../platform/workers.js';
import { JOBS } from './jobs.js';
import { startGraphics } from './graphics.js';
import { showConformance } from './conformance/page.js';

const fault = window.ME_FAULT;
const INLINE_BUDGET_MS = 6;   // of each frame, for jobs that run on this thread
const PUMP_AFTER_FAULT_MS = 16;

// The graphics come up beside the simulation: nothing of it waits for them. -> what has been made so far: graphics, or why
// there are none, and the conformance run where one was asked for.
function graphicsFor(panel, log, query, clock) {
  const made = { graphics: null, failed: null, conformance: null }, progress = {};
  panel.set('graphics', 'starting');
  // A fault here is one of the program's: it reaches the fault screen as any other does.
  made.ready = startGraphics({ canvas: document.getElementById('screen'), panel, log, query, fault, clock, dev: __DEV__, progress }).then((graphics) => {
    made.graphics = graphics;
    if (!query.has('conformance')) return;
    made.conformance = showConformance(graphics.rhi, document.querySelector('main'));
  }, (e) => {
    made.failed = e.boot ?? { error: String(e.stack ?? e) };
    panel.set('graphics', 'none');
    fault.fatal(e.code === 'no-graphics' ? `Monster Engine cannot draw here. ${e.message}` : e);
  });
  // What the report says about the graphics, whole, so that one file explains a black screen.
  made.report = () => {
    try { return JSON.stringify(made.graphics?.describe() ?? made.failed ?? { notUp: progress }, null, 1); }
    catch (e) { return `could not be described: ${e.message}`; }
  };
  return made;
}

// Time controls: P pauses, O steps one tick while paused, [ and ] halve and double the speed.
function runSim(sim, panel, jobs, watch, clock, draw) {
  let frames = 0, shownAt = performance.now();
  const show = () => {
    panel.set('tick', sim.tick);
    panel.set('time', `${clock.paused ? 'paused' : 'running'}, speed ${clock.scale}x, ${clock.dropped} ticks dropped`);
  };
  const frame = () => {
    jobs.pump(INLINE_BUDGET_MS);
    draw();
    frames += 1;
    const now = performance.now();
    if (now - shownAt < 250) return;
    panel.set('frames per second', Math.round((frames * 1000) / (now - shownAt)));
    frames = 0;
    shownAt = now;
    watch.check();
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
  return { start: () => loop.start(), stop: () => loop.stop(), get running() { return loop.running; } };
}

// Jobs on workers, or on this thread where workers are refused or switched off with ?workers=off.
function startJobs(panel, log, off) {
  const now = () => performance.now();
  let jobs = null;
  const show = () => {
    if (!jobs) return;
    const { mode, workers, reason } = jobs.status();
    panel.set('workers', mode === 'inline' ? `inline: ${reason}` : mode === 'workers' ? `${workers} in use` : mode);
  };
  jobs = createScheduler({
    spawn: workerSpawner(__WORKER_SOURCE__),
    size: off ? 0 : Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1)),
    inline: () => createInline({ kinds: JOBS, now }),
    timers: { set: (fn, ms) => setTimeout(fn, ms), clear: (timer) => clearTimeout(timer) },
    report: (level, code, message) => log[level]('jobs', code, message),
    onChange: () => show(),
  });
  show();
  return jobs;
}

// Runs the determinism check as a job and says whether this machine got the build machine's result.
function selfCheck(jobs, panel, log) {
  panel.set('determinism', 'checking');
  jobs.run('determinism').promise.then((hash) => {
    if (hash === __PROOF_HASH__) { panel.set('determinism', 'match'); return; }
    panel.set('determinism', `MISMATCH: ${hash} here, ${__PROOF_HASH__} at the build`);
    log.error('determinism', 'mismatch', `this machine computes ${hash}, the build computed ${__PROOF_HASH__}`);
  }).catch((error) => {
    // A check that cannot run says so; it is no reason to take the game down.
    panel.set('determinism', `could not run: ${error.message}`);
    log.error('determinism', 'not-run', `the check could not run: ${error.message}`);
  });
}

function boot() {
  const status = document.getElementById('status');
  if (!isLittleEndian()) {
    status.textContent = 'Monster Engine cannot run on a big-endian processor.';
    fault.fatal(status.textContent);
    return;
  }
  const query = new URLSearchParams(location.search), verbose = query.get('log') === 'debug';
  let sim = null;
  const log = createLog({
    now: () => performance.now(),
    tick: () => sim?.tick ?? 0,
    sinkLevel: verbose ? 'debug' : 'warn',
    sink: (entry) => (console[entry.level] ?? console.log)(formatEntry(entry)),
  });
  log.info('boot', 'start', `build ${__BUILD_ID__}`);

  const panel = createPanel(document.getElementById('panel'));
  panel.set('build', __BUILD_ID__);
  panel.set('browser', navigator.userAgent);
  panel.set('keys', 'P pause, O one tick while paused, [ slower, ] faster, ` hide this panel');
  addEventListener('keydown', (e) => { if (e.code === 'Backquote' && !e.repeat) panel.toggle(); });

  sim = makeSimulation(1, { verify: __DEV__ });
  // Every run is recorded, so that a fault report can be played again (npm run replay). No hash between keyframes: a hash
  // walks the whole state, which in a large world would be a hitch.
  const recorder = new Recorder(sim, { build: __BUILD_ID__, every: 0 });
  const jobs = startJobs(panel, log, query.get('workers') === 'off');
  const watch = createWatch(sim, recorder, log);
  const clock = new Clock();
  const made = graphicsFor(panel, log, query, clock);
  const loop = runSim(sim, panel, jobs, watch, clock, () => made.graphics?.frame());
  fault.setContext(() => (watch.check(), {
    counters: JSON.stringify(watch.counters()),
    tick: sim.tick, 'state hash': hashState(sim),
    determinism: panel.get('determinism'), workers: panel.get('workers'),
    'last log lines': log.entries(50).map(formatEntry),
    graphics: made.report(),
  }), () => ({ replay: JSON.stringify(recorder.replay()) }));
  fault.onFault(() => {
    loop.stop();
    // The loop's frames pumped the inline jobs. Those asked for still finish, as they would on workers.
    setInterval(() => jobs.pump(INLINE_BUDGET_MS), PUMP_AFTER_FAULT_MS);
  });

  panel.button('Save report', () => fault.save());
  status.textContent = `Monster Engine, build ${__BUILD_ID__}`;
  window.ME = { build: __BUILD_ID__, log, panel, jobs, sim, loop, clock, graphics: made, hash: () => hashState(sim), replay: () => recorder.replay(), fault: () => fault.state(), report: () => fault.report() };
  loop.start();
  selfCheck(jobs, panel, log);
}

boot();
fault.booted();
