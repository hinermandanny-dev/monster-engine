// What alloc.test measures, in Node (a child process) and in Chrome (bundled into a page). The heap must be large enough that
// no collection happens during the measurement, or garbage would vanish before it is counted.
import { proving, script, WANDERERS, PUFF } from '../../src/sim/proving/scenario.js';
import { Recorder } from '../../src/sim/replay.js';

export const SLICES = 10;
export const UPDATES = 1_000_000;
const TICKS = UPDATES / WANDERERS / SLICES;   // per slice
const WARM = 16000;                            // ticks before anything is counted: compiled code has settled, arrays have grown

const ATTEMPTS = 3;
export const isClean = (grown, baseline) => grown.every((g) => g === baseline[0]);

const nothing = () => {};

function measure(used, gc, between, body) {
  const grown = new Float64Array(SLICES);
  gc();
  for (let s = 0; s < SLICES; s++) {
    between();
    const before = used();
    body();
    grown[s] = used() - before;
  }
  return Array.from(grown);
}

export function probe(used, gc) {
  const { sim, world, queries } = proving();
  const channel = sim.channels[0];
  // As the page records: keyframes, no hashes between them. A keyframe (once in 3,600 ticks) walks the state and does
  // allocate; it spoils the attempt it falls into, which is one of the three.
  const recorder = new Recorder(sim, { build: 'probe', every: 0 });
  const seen = new Uint32Array(1);
  const see = (outbox, i) => { seen[0] += outbox.data.cell[i]; };
  // A tick as play makes it: a held stick queues a command before it, and presentation drains the outbox after it. The
  // command goes by pushAt, the form for input that comes every frame; it adds nothing to the wind (a = 0).
  const stick = new Float64Array(3);
  const step = () => {
    stick[0] = (sim.tick & 7) * 0.125 - 0.5;
    stick[2] = (sim.tick & 3) * 0.25 - 0.4;
    sim.input.pushAt(PUFF, 0, 0, stick, 0);
    sim.step();
    channel.outbox.drain(see);
  };
  const kept = new Array(64).fill(null);
  const slice = () => { for (let i = 0; i < TICKS; i++) step(); };
  const leaky = () => {
    for (let i = 0; i < TICKS; i++) {
      step();
      for (let c = 0; c < queries.still.chunks.length; c++) kept[c & 63] = { chunk: c };
    }
  };
  const gust = () => sim.input.push(PUFF, 1, 0, 0.21, 0, -0.33);
  for (let i = 0; i < WARM; i++) { script(sim); step(); }
  // The measuring code itself is warmed the same way as what it measures.
  for (let i = 0; i < 4; i++) for (const body of [nothing, slice, leaky]) measure(used, gc, gust, body);
  const died = sim.resources[1].data.died, deaths = died[0];
  const result = { baseline: measure(used, gc, gust, nothing) };
  // V8 now and then puts something of its own on the heap, once, in one slice. So the ten slices may be taken again: an
  // allocation by the program that comes back within 100,000 updates spoils every attempt.
  result.attempts = [];
  for (let a = 0; a < ATTEMPTS && !result.attempts.some((g) => isClean(g, result.baseline)); a++) result.attempts.push(measure(used, gc, gust, slice));
  result.churn = died[0] - deaths;
  result.control = measure(used, gc, gust, leaky);
  return { ...result, live: world.live, recorded: recorder.segments().reduce((n, s) => n + s.count, 0), seen: seen[0] > 0, wind: sim.resources[0].data.force[0] !== 0 };
}
