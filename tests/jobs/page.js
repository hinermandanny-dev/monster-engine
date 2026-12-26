import { createScheduler } from '../../src/core/jobs/scheduler.js';
import { createInline } from '../../src/core/jobs/inline.js';
import { workerSpawner } from '../../src/platform/workers.js';
import { KINDS } from './kinds.js';
import { suite, threadSuite } from './suite.js';

window.errors = [];
addEventListener('error', (e) => window.errors.push(e.message));

function make(size) {
  const now = () => performance.now();
  const jobs = createScheduler({
    spawn: workerSpawner(__WORKER__), size, inline: () => createInline({ kinds: KINDS, now }),
    timers: { set: (fn, ms) => setTimeout(fn, ms), clear: (timer) => clearTimeout(timer) },
  });
  const pumping = setInterval(() => jobs.pump(4), 1);
  const stop = () => { clearInterval(pumping); jobs.dispose(); };
  return { jobs, stop };
}
window.runSuite = async (size, which) => {
  const { jobs, stop } = make(size);
  const result = await (which === 'thread' ? threadSuite : suite)(jobs);
  const mode = jobs.status().mode;
  stop();
  return { mode, result, errors: window.errors };
};
