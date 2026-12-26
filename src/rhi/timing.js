// GPU times by pass name (plan.md section 9), the part both backends share. The timed passes of one command buffer are a batch:
// a backend hangs its queries on `native`, fills `ns` when the driver answers, frames later, and publishes it. There are
// few batches and each holds few passes, so a driver that never answers costs a bounded amount: what does not fit is
// counted and not timed.
export const TIMED_BATCHES = 8, TIMED_PASSES = 16;

// stats: { untimedPasses }, the rhi's.
export function createTimings(stats) {
  const values = {};
  const free = [], sums = new Map();
  // Batches from before a loss belong to queries that are gone.
  let made = 0, epoch = 0;

  return {
    // name: milliseconds, the latest.
    values,
    // -> an empty batch, or null where all are still with the driver.
    take() {
      if (free.length) return free.pop();
      if (made === TIMED_BATCHES) { stats.untimedPasses++; return null; }
      made++;
      return { names: new Array(TIMED_PASSES).fill(''), ns: new Float64Array(TIMED_PASSES), count: 0, native: null, epoch };
    },
    // -> the pass's place in the batch, or -1 where it is full.
    add(batch, name) {
      if (batch.count === TIMED_PASSES) { stats.untimedPasses++; return -1; }
      batch.names[batch.count] = name;
      return batch.count++;
    },
    // Passes of one name in a command buffer are one time: their sum. A negative time (a counter that was reset) is no time.
    publish(batch) {
      if (batch.epoch !== epoch) return;
      sums.clear();
      for (let i = 0; i < batch.count; i++) {
        if (batch.ns[i] >= 0) sums.set(batch.names[i], (sums.get(batch.names[i]) ?? 0) + batch.ns[i]);
      }
      for (const [name, ns] of sums) values[name] = ns / 1e6;
    },
    give(batch) {
      if (batch.epoch !== epoch) return;
      batch.count = 0;
      free.push(batch);
    },
    // The device was lost: every batch and its queries are gone, those still with the driver too.
    reset() {
      epoch++;
      free.length = 0;
      made = 0;
    },
  };
}
