// The churning proving scenario under the game's own loop, clock and recorder, in a page: ten simulated minutes as fast as
// the machine computes them. The screen is a host whose frames are called by hand, each a sixtieth of a second after the last.
import { Clock } from '../../src/core/time.js';
import { createLoop } from '../../src/platform/loop.js';
import { Recorder } from '../../src/sim/replay.js';
import { proving, script, PUFF } from '../../src/sim/proving/scenario.js';

export function soak() {
  const { sim, queries } = proving();
  const recorder = new Recorder(sim, { build: 'soak', every: 0 });
  const stick = new Float64Array(3);
  let next = null, now = 0, live = 0;
  const loop = createLoop({
    clock: new Clock(),
    // A held stick: a command in every tick, besides the script's puffs.
    tick: () => {
      script(sim);
      stick[0] = (sim.tick & 7) * 0.125 - 0.5;
      sim.input.pushAt(PUFF, 0, 0, stick, 0);
      sim.step();
    },
    frame: () => {},
    host: { request: (fn) => { next = fn; return 1; }, cancel: () => {}, onVisibility: () => {} },
  });
  loop.start();
  return {
    // Runs frames until the simulation reaches the tick, and says how busy the world is.
    until(tick) {
      while (sim.tick < tick) { now += 1000 / 60; next(now); }
      return { tick: sim.tick, live: queries.still.count() + queries.excited.count(), keyframe: recorder.current.start, inputs: recorder.segments().reduce((n, s) => n + s.count, 0) };
    },
  };
}
