// The caller's end (plan.md section 10): a priority queue, one job in flight per worker so that priority stays real, three
// kinds of cancel, crash recovery, and the move to inline running when no worker is left. Pure: transports and timers come in.
//   run(kind, payload, {priority, transfer, signal, timeLimit}) -> { promise, cancel({hard}), setPriority(n) }
// A higher priority runs first; equal ones in order of asking. Buffers in transfer leave the caller when the job is sent to
// a worker, which may be later than run(): the caller must not touch them after run().
// A worker can die without a word (it closes itself, or is killed for memory), and a silent one cannot be told from one busy
// in a job that does not yield. So a job on a worker has timeLimit ms to be answered, by default far longer than any job
// should take; after that the worker is taken for dead. Infinity sets no limit. Inline there is no thread to lose.
import { JobError, describeError } from '../errors.js';
import { PROTOCOL } from './protocol.js';

export const READY_TIMEOUT_MS = 5000;
export const MAX_RESPAWNS = 3;
// The ready wait is this many timers in a row. A thread too busy to hear a worker is too busy to run its timers too, so a stall
// costs one of them, however long it lasts, and a message that arrived during it is heard before the next one ends.
export const READY_SLICES = 10;
export const JOB_TIME_LIMIT_MS = 120000;
const LONGEST_TIMER_MS = 2147483647;   // a longer setTimeout fires at once

export function createScheduler({ spawn, size, inline, timers, readyTimeout = READY_TIMEOUT_MS, report = () => {}, onChange = () => {} }) {
  const heap = [], slots = [];
  let nextId = 1, respawns = 0, pumped = null, disposed = false, why = '';

  const before = (a, b) => a.priority > b.priority || (a.priority === b.priority && a.id < b.id);
  function place(job, i) { heap[i] = job; job.at = i; }
  function sift(job) {
    let i = job.at;
    while (i > 0 && before(job, heap[(i - 1) >> 1])) { place(heap[(i - 1) >> 1], i); i = (i - 1) >> 1; }
    for (;;) {
      let c = 2 * i + 1;
      if (c >= heap.length) break;
      if (c + 1 < heap.length && before(heap[c + 1], heap[c])) c += 1;
      if (!before(heap[c], job)) break;
      place(heap[c], i);
      i = c;
    }
    place(job, i);
  }
  const push = (job) => { job.at = heap.push(job) - 1; sift(job); };
  function removeQueued(job) {
    const last = heap.pop();
    if (last !== job) { place(last, job.at); sift(last); }
    job.at = -1;
  }

  // Each job is answered exactly once.
  function settle(job, error, result) {
    if (job.done) return;
    job.done = true;
    job.signal?.removeEventListener('abort', job.abort);
    if (error) job.no(error);
    else job.yes(result);
  }

  function dispatch(slot) {
    while (slot.ready && !slot.job && heap.length) {
      const job = heap[0];
      removeQueued(job);
      slot.job = job;
      try { slot.transport.post({ type: 'run', id: job.id, kind: job.kind, payload: job.payload }, job.transfer); }
      catch (e) {
        slot.job = null;
        settle(job, new JobError('clone', describeError(e).message));
      }
      // Kept with the slot, not the job: a cancelled job's worker must still be heard from.
      if (slot.job && slot.transport !== pumped && job.timeLimit <= LONGEST_TIMER_MS) {
        slot.timer = timers.set(() => crashed(slot, `no answer to a "${job.kind}" job within ${job.timeLimit} ms`), job.timeLimit);
      }
      job.payload = job.transfer = null;
    }
  }
  const pump = () => { for (const slot of slots) dispatch(slot); };

  function detach(slot) {
    timers.clear(slot.timer);
    slot.transport?.terminate();
    slot.transport = null;
    slot.ready = false;
  }
  function drop(slot, reason) {
    detach(slot);
    slots.splice(slots.indexOf(slot), 1);
    if (!slots.length) goInline(reason);
    else { report('warn', 'worker-lost', reason); onChange(); }
  }
  function goInline(reason) {
    why = reason;
    if (!inline) {
      for (const job of heap.splice(0)) settle(job, new JobError('no-worker', reason));
      return;
    }
    if (size > 0) report('warn', 'inline', `jobs run on the main thread: ${reason}`);
    pumped = inline();
    const slot = { transport: pumped, ready: false, job: null, timer: 0 };
    slots.push(slot);
    listen(slot);
    onChange();
  }

  function crashed(slot, text) {
    if (!slot.ready) { drop(slot, `a worker did not start: ${text}`); return; }
    const job = slot.job;
    slot.job = null;
    if (job) settle(job, new JobError('crashed', text));
    detach(slot);
    if (respawns < MAX_RESPAWNS) {
      respawns += 1;
      report('warn', 'worker-crashed', text);
      start(slot);
    } else drop(slot, `workers keep crashing: ${text}`);
  }

  function receive(slot, message) {
    if (message.type === 'ready') {
      if (message.protocol !== PROTOCOL) { drop(slot, `a worker speaks protocol ${message.protocol}, not ${PROTOCOL}`); return; }
      timers.clear(slot.timer);
      slot.ready = true;
      onChange();
      dispatch(slot);
      return;
    }
    const job = slot.job;
    if (!job || message.id !== job.id) return;
    slot.job = null;
    timers.clear(slot.timer);
    // A cancelled job was answered already; whatever comes back for it is dropped here.
    if (message.type === 'ok') settle(job, null, message.result);
    else if (message.type === 'err') settle(job, new JobError(message.code, message.message, message.stack));
    else settle(job, new JobError('cancelled', 'the job was cancelled'));
    dispatch(slot);
  }

  function listen(slot) {
    const transport = slot.transport;
    // A transport that was given up may still speak; nobody listens.
    transport.listen({
      message: (m) => { if (slot.transport === transport) receive(slot, m); },
      error: (text) => { if (slot.transport === transport) crashed(slot, text); },
    });
  }
  // Starts, or starts again, the worker of a slot.
  function start(slot) {
    try { slot.transport = spawn(); }
    catch (e) { drop(slot, `a worker could not be made: ${describeError(e).message}`); return; }
    awaitReady(slot, READY_SLICES);
    listen(slot);
  }
  function awaitReady(slot, left) {
    slot.timer = timers.set(() => {
      if (left > 1) awaitReady(slot, left - 1);
      else drop(slot, `a worker was not ready within ${readyTimeout} ms`);
    }, readyTimeout / READY_SLICES);
  }

  function cancel(job, hard) {
    if (job.done) return;
    settle(job, new JobError('cancelled', 'the job was cancelled'));
    if (job.at >= 0) { removeQueued(job); return; }
    const slot = slots.find((s) => s.job === job);
    if (!slot) return;
    // Inline there is no thread to end, so a hard cancel is a soft one.
    if (hard && slot.transport !== pumped) {
      slot.job = null;
      detach(slot);
      start(slot);
    } else slot.transport.post({ type: 'cancel', id: job.id }, []);
  }

  function run(kind, payload, { priority = 0, transfer = [], signal, timeLimit = JOB_TIME_LIMIT_MS } = {}) {
    if (!(timeLimit > 0)) throw new RangeError(`job "${kind}": timeLimit must be a positive number of ms, not ${timeLimit}`);
    const job = { id: nextId++, kind, payload, priority, transfer, signal, timeLimit, at: -1, done: false, yes: null, no: null, abort: null };
    const promise = new Promise((yes, no) => { job.yes = yes; job.no = no; });
    const handle = {
      promise,
      cancel: ({ hard = false } = {}) => cancel(job, hard),
      setPriority(n) {
        job.priority = n;
        if (job.at >= 0) sift(job);
      },
    };
    if (disposed || (!slots.length && !inline)) settle(job, new JobError('no-worker', disposed ? 'the jobs were shut down' : why));
    else if (signal?.aborted) settle(job, new JobError('cancelled', 'the job was cancelled'));
    else {
      job.abort = () => cancel(job, false);
      signal?.addEventListener('abort', job.abort);
      push(job);
      pump();
    }
    return handle;
  }

  // Slots exist before any starts, so that one failing at once does not look like the last.
  for (let i = 0; i < size; i++) slots.push({ transport: null, ready: false, job: null, timer: 0 });
  if (size > 0) for (const slot of [...slots]) start(slot);
  else goInline('workers are switched off');

  return {
    run,
    // Inline only: does up to budgetMs of the waiting work. With workers there is nothing to do.
    pump(budgetMs) { pumped?.pump(budgetMs); },
    status: () => ({
      mode: pumped ? 'inline' : slots.some((s) => s.ready) ? 'workers' : slots.length ? 'starting' : 'none',
      workers: pumped ? 0 : slots.length, queued: heap.length, running: slots.filter((s) => s.job).length, respawns, reason: why,
    }),
    dispose() {
      disposed = true;
      const gone = new JobError('no-worker', 'the jobs were shut down');
      for (const job of heap.splice(0)) settle(job, gone);
      for (const slot of slots.splice(0)) {
        if (slot.job) settle(slot.job, gone);
        detach(slot);
      }
    },
  };
}
