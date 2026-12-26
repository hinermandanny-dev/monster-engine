// Structured logging into a fixed ring (plan.md section 12). The clock, the simulation's tick and the output are handed in,
// so this stays pure.
// Code that runs every frame only bumps counters; writing an entry is for events.
export const LEVELS = ['debug', 'info', 'warn', 'error'];
// A repeat of one of this many newest entries only raises its count, so two messages taking turns cannot flood the ring.
const REPEAT_WINDOW = 16;

export function createLog({ capacity = 2048, now = () => 0, tick = () => 0, sink = null, sinkLevel = 'warn', maxCounters = 256 } = {}) {
  const ring = new Array(capacity).fill(null);
  const counts = new Uint32Array(maxCounters), names = [];
  let written = 0;
  const floor = LEVELS.indexOf(sinkLevel);
  const newest = (back) => ring[(written - 1 - back) % capacity];

  function write(level, channel, code, message, data) {
    const rank = LEVELS.indexOf(level);
    if (rank < 0) throw new Error(`unknown log level "${level}"`);
    for (let back = 0; back < Math.min(REPEAT_WINDOW, written, capacity); back++) {
      const e = newest(back);
      if (e.level === level && e.channel === channel && e.code === code && e.message === message) {
        e.count++; e.tick = tick(); e.ms = now(); e.data = data;
        return e;
      }
    }
    const entry = { seq: written, tick: tick(), ms: now(), level, channel, code, message, data, count: 1 };
    ring[written % capacity] = entry;
    written++;
    if (sink && rank >= floor) sink(entry);
    return entry;
  }

  // Oldest first.
  function entries(last = capacity) {
    const n = Math.min(last, written, capacity), list = [];
    for (let back = n - 1; back >= 0; back--) list.push(newest(back));
    return list;
  }

  return {
    write, entries,
    debug: (channel, code, message, data) => write('debug', channel, code, message, data),
    info: (channel, code, message, data) => write('info', channel, code, message, data),
    warn: (channel, code, message, data) => write('warn', channel, code, message, data),
    error: (channel, code, message, data) => write('error', channel, code, message, data),
    // How many entries the ring no longer holds.
    lost: () => Math.max(0, written - capacity),
    counter(name) {
      let id = names.indexOf(name);
      if (id < 0) {
        if (names.length === maxCounters) throw new Error(`more than ${maxCounters} log counters`);
        id = names.push(name) - 1;
      }
      return id;
    },
    count(id) { counts[id]++; },
    counters: () => Object.fromEntries(names.map((name, id) => [name, counts[id]])),
  };
}

export function formatEntry(e) {
  const data = e.data === undefined ? '' : ` ${safeJson(e.data)}`;
  return `#${e.seq} tick ${e.tick} ${Math.round(e.ms)}ms ${e.level} ${e.channel}/${e.code}: ${e.message}${data}${e.count > 1 ? ` (x${e.count})` : ''}`;
}
// Data may hold anything; a log line must never throw.
function safeJson(data) {
  try { return String(JSON.stringify(data)); } catch { return '[cannot be shown]'; }
}
