// Test jobs only, never part of the game. What they keep at module level lives in the thread that runs them.
let kept = null, started = [], finished = 0;

export const KINDS = {
  reset() { kept = null; started = []; finished = 0; },
  echo: (payload) => payload,
  note: (name) => { started.push(name); return name; },
  noted: () => started,
  sum(payload) { return new Uint8Array(payload).reduce((a, b) => a + b, 0); },
  // Gives its result buffer away and keeps hold of it, so a later job can see whether it really left.
  give(n, ctx) {
    kept = new Uint8Array(n).fill(3).buffer;
    ctx.transfer(kept);
    return kept;
  },
  keptLength: () => kept.byteLength,
  fail() { throw new RangeError('made to fail'); },
  failText() { throw 'just a string'; },
  async failLater() { throw new Error('failed later'); },
  async later(x) { return x + 1; },
  uncloneable: () => () => {},
  *count(n) {
    let i = 0;
    while (i < n) { i++; yield; }
    return i;
  },
  *endless() {
    try { for (;;) yield; } finally { finished += 1; }
  },
  finished: () => finished,
  // These four only make sense on a real worker.
  vanish() {
    self.close();
    return new Promise(() => {});
  },
  busy(ms) {
    const end = performance.now() + ms;
    while (performance.now() < end) { /* never yields */ }
    return 'done';
  },
  crash() {
    setTimeout(() => { throw new Error('made to crash'); });
    return new Promise(() => {});
  },
  spin() { for (;;) { /* never yields */ } },
};
