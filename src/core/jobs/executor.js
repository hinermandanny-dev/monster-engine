// The worker's end: runs jobs from a registry of kinds. The same code runs inside a worker and inline on the main thread.
// A job is run(payload, ctx). It returns its result, a promise of it, or is a generator that yields between slices; only a
// generator can be stopped half way. ctx.transfer(...buffers) hands buffers of the result over instead of copying them.
import { PROTOCOL } from './protocol.js';
import { describeError } from '../errors.js';

export const SLICE_MS = 4;

// post(message, transfer) sends to the scheduler; defer(fn) runs fn after messages that are waiting; now() is in ms.
export function createExecutor({ kinds, post, defer, now, slice = SLICE_MS }) {
  const running = new Map();   // id -> { cancelled }

  function fail(id, code, error) {
    running.delete(id);
    post({ type: 'err', id, code, ...describeError(error) }, []);
  }
  function finish(id, state, result) {
    running.delete(id);
    if (state.cancelled) { post({ type: 'cancelled', id }, []); return; }
    try { post({ type: 'ok', id, result }, state.transfer); }
    catch (e) { fail(id, 'clone', e); }
  }
  // Runs a generator for one slice, then lets waiting messages in, so that a cancel can arrive.
  function advance(id, state, job) {
    try {
      if (state.cancelled) {
        job.return();
        finish(id, state);
        return;
      }
      const start = now();
      let step;
      do { step = job.next(); } while (!step.done && now() - start < slice);
      if (step.done) finish(id, state, step.value);
      else defer(() => advance(id, state, job));
    } catch (e) { fail(id, 'threw', e); }
  }

  function run({ id, kind, payload }) {
    if (!Object.hasOwn(kinds, kind)) { fail(id, 'unknown-kind', `no job is called "${kind}"`); return; }
    const state = { cancelled: false, transfer: [] };
    running.set(id, state);
    try {
      const out = kinds[kind](payload, { transfer: (...buffers) => { state.transfer.push(...buffers); } });
      if (typeof out?.next === 'function') advance(id, state, out);
      else if (typeof out?.then === 'function') out.then((result) => finish(id, state, result), (e) => fail(id, 'threw', e));
      else finish(id, state, out);
    } catch (e) { fail(id, 'threw', e); }
  }

  post({ type: 'ready', protocol: PROTOCOL, kinds: Object.keys(kinds) }, []);
  return {
    receive(message) {
      if (message.type === 'run') run(message);
      else if (message.type === 'cancel') {
        const state = running.get(message.id);
        if (state) state.cancelled = true;
      }
    },
  };
}
