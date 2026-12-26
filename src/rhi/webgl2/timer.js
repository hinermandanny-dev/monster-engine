// Pass times on WebGL2 (plan.md section 9): one TIME_ELAPSED query around each timed pass, asked after from a timer until the
// driver has it. A disjoint GPU (a clock change, a power state) spoils every query in flight; they are thrown away.
import { TIMED_PASSES } from '../timing.js';

// ext: EXT_disjoint_timer_query_webgl2 or null. timings: timing.js. timers: { setTimeout }.
export function createTimer(gl, ext, timings, timers) {
  const pending = [], queries = [];
  let batch = null, running = false, scheduled = false, gone = false;

  function schedule() {
    if (scheduled || !pending.length) return;
    scheduled = true;
    timers.setTimeout(poll, 1);
  }

  function drop() {
    while (pending.length) timings.give(pending.shift());
  }

  function poll() {
    scheduled = false;
    if (gone) return;
    // A lost context never answers.
    if (gl.isContextLost()) return drop();
    // Reading the flag clears it, so it is read once for everything now waiting.
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) return drop();
    while (pending.length) {
      const first = pending[0];
      // Queries are answered in the order they ended: the last one's answer means all of them.
      if (!gl.getQueryParameter(first.native[first.count - 1], gl.QUERY_RESULT_AVAILABLE)) break;
      for (let i = 0; i < first.count; i++) first.ns[i] = gl.getQueryParameter(first.native[i], gl.QUERY_RESULT);
      pending.shift();
      timings.publish(first);
      timings.give(first);
    }
    schedule();
  }

  return {
    // At the start of a pass; name is null where it is not timed.
    begin(name) {
      if (name === null || !ext) return;
      batch ??= timings.take();
      if (!batch) return;
      const slot = timings.add(batch, name);
      if (slot < 0) return;
      batch.native ??= new Array(TIMED_PASSES).fill(null);
      if (!batch.native[slot]) queries.push(batch.native[slot] = gl.createQuery());
      gl.beginQuery(ext.TIME_ELAPSED_EXT, batch.native[slot]);
      running = true;
    },
    end() {
      if (!running) return;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      running = false;
    },
    // After a command buffer: its batch waits for the driver.
    flush() {
      if (!batch) return;
      pending.push(batch);
      batch = null;
      schedule();
    },
    // The context is gone, and its queries: the batches are timing.js's to forget.
    abandon() {
      gone = true;
      pending.length = 0;
    },
    dispose() {
      pending.length = 0;
      for (const query of queries) gl.deleteQuery(query);
      queries.length = 0;
    },
  };
}
