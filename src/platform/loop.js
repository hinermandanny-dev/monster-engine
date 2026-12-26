// Drives the clock from the screen (plan.md section 6): each drawn frame asks the clock how many ticks are due, runs them, and
// draws at the clock's alpha. It stops asking for frames once stopped, so a fault can end it.

export function browserHost() {
  return {
    request: (fn) => requestAnimationFrame(fn),
    cancel: (handle) => cancelAnimationFrame(handle),
    onVisibility: (fn) => document.addEventListener('visibilitychange', fn),
  };
}

const SAMPLES = 30;

// tick(): one simulation step. frame(alpha, steps): draw; alpha[0] is how far between the last two ticks.
export function createLoop({ clock, tick, frame, host = browserHost() }) {
  const dt = new Float64Array(1), alpha = new Float64Array(1);
  const last = new Float64Array(1);   // the previous frame's time in ms, NaN when there is none to count from
  let running = false, handle = 0, samples = 0, whole = 0;
  last[0] = NaN;

  // A clock that only ever moves in whole milliseconds is a coarse one.
  function judge(ms) {
    samples += 1;
    if (Math.abs(ms - Math.round(ms)) < 1e-6) whole += 1;
    if (samples < SAMPLES) return;
    clock.setCoarse(whole === samples);
    samples = 0;
    whole = 0;
  }

  function run(now) {
    if (!running) return;
    const since = now - last[0];
    last[0] = now;
    dt[0] = since > 0 ? since / 1000 : 0;
    if (since > 0) judge(since);
    const steps = clock.advance(dt, 0);
    for (let i = 0; i < steps && running; i++) tick();
    if (!running) return;
    clock.alphaInto(alpha, 0);
    frame(alpha, steps);
    // Asked for last: a frame that threw asks for no other.
    if (running) handle = host.request(run);
  }

  // A hidden tab gets no frames. Coming back, it does not try to catch up.
  host.onVisibility(() => {
    last[0] = NaN;
    clock.reset();
  });

  return {
    get running() { return running; },
    start() {
      if (running) return;
      running = true;
      last[0] = NaN;
      handle = host.request(run);
    },
    stop() {
      if (!running) return;
      running = false;
      host.cancel(handle);
    },
  };
}
