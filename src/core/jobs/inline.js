// The fallback when workers are refused: the same executor on this thread, pumped with a time budget. Messages are
// structured-cloned both ways, so buffers detach and uncloneable values fail exactly as they would with a worker.
import { createExecutor, SLICE_MS } from './executor.js';

export function createInline({ kinds, now, slice = SLICE_MS }) {
  let handlers = null, dead = false;
  const tasks = [];
  const send = (deliver) => (message, transfer) => {
    const copy = structuredClone(message, { transfer });
    tasks.push(() => deliver(copy));
  };
  const executor = createExecutor({ kinds, post: send((m) => handlers?.message(m)), defer: (fn) => tasks.push(fn), now, slice });
  const toExecutor = send((m) => executor.receive(m));
  return {
    post: toExecutor,
    listen(h) { handlers = h; },
    terminate() { dead = true; tasks.length = 0; },
    // Runs waiting work until the budget is spent; always at least one task, so a tiny budget still ends. Returns the rest.
    pump(budgetMs) {
      const start = now();
      while (tasks.length && !dead) {
        tasks.shift()();
        if (now() - start >= budgetMs) break;
      }
      return tasks.length;
    },
  };
}
