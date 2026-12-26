// The fixed 60 Hz clock (plan.md section 6). The simulation always steps by exactly TICK; the clock only decides how many
// steps a drawn frame gets and how far between the last two the drawing is (alpha). It reads no time itself: the platform
// hands it the seconds since the previous frame.
export const HZ = 60;
export const TICK = 1 / HZ;
export const MAX_SCALE = 8;

const MAX_DELTA = 0.25;
const WINDOW = 31;
const RATES = Float64Array.from([30, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240, 360]);
// Where each number lives in `state`.
const ACC = 0, SCALE = 1, PAUSED = 2, PENDING = 3, DROPPED = 4, TICKS = 5, OWED = 6, PERIOD = 7, COUNT = 8, HEAD = 9, COARSE = 10;
const RAW = 11, DELTA = 12;

export class Clock {
  constructor() {
    this.state = new Float64Array(13);
    this.state[SCALE] = 1;
    this.seen = new Float64Array(WINDOW);     // the last raw frame times
    this.sorted = new Float64Array(WINDOW);
  }

  // Cold readers.
  get tick() { return this.state[TICKS]; }
  get dropped() { return this.state[DROPPED]; }
  get scale() { return this.state[SCALE]; }
  get paused() { return this.state[PAUSED] === 1; }
  get alpha() { return this.state[ACC]; }
  get period() { return this.state[PERIOD]; }   // the display's frame time once recognised, else 0
  alphaInto(out, o) { out[o] = this.state[ACC]; }

  setScale(scale) { if (scale >= 0) this.state[SCALE] = Math.min(MAX_SCALE, scale); }
  setPaused(paused) {
    this.state[PAUSED] = paused ? 1 : 0;
    if (!paused) this.state[PENDING] = 0;
  }
  // While paused: the next frame runs one tick.
  step() { if (this.state[PAUSED] === 1) this.state[PENDING] += 1; }
  // A platform whose clock moves in steps of a millisecond or so needs a wider match.
  setCoarse(coarse) { this.state[COARSE] = coarse ? 1 : 0; }
  // Forget the display's rhythm and the part tick (after a hidden tab or a new screen). Ticks and settings stay.
  reset() {
    const s = this.state;
    s[ACC] = 0; s[OWED] = 0; s[PERIOD] = 0; s[COUNT] = 0; s[HEAD] = 0;
  }

  // Frame times on a steady display jitter around one period. Fed straight to the accumulator that gives frames with no
  // step and frames with two. So once the period is recognised, a frame time near a whole number of periods is taken to
  // be exactly that, and the difference is remembered and paid back once it passes half a tick: game time cannot drift.
  snap() {
    const s = this.state, seen = this.seen, sorted = this.sorted;
    const raw = s[RAW];
    seen[s[HEAD]] = raw;
    s[HEAD] = (s[HEAD] + 1) % WINDOW;
    if (s[COUNT] < WINDOW) s[COUNT] += 1;
    const n = s[COUNT];
    for (let i = 0; i < n; i++) {
      const v = seen[i];
      let j = i;
      for (; j > 0 && sorted[j - 1] > v; j--) sorted[j] = sorted[j - 1];
      sorted[j] = v;
    }
    // The period is the mean of the frames near the median. The mean, because a coarse clock makes every single frame
    // time wrong while their average stays right; near the median, to leave out missed frames and stalls.
    const median = sorted[n >> 1];
    let sum = 0, used = 0;
    // A coarse clock's readings of a fast screen are far apart in proportion (2 and 3 ms at 360 Hz): keep both.
    const near = Math.max(0.25 * median, s[COARSE] === 1 ? 0.0012 : 0);
    for (let i = 0; i < n; i++) {
      if (Math.abs(sorted[i] - median) <= near) { sum += sorted[i]; used += 1; }
    }
    s[PERIOD] = 0;
    if (n >= 5) {
      const mean = sum / used;
      let best = 0.01;
      for (let i = 0; i < RATES.length; i++) {
        const off = Math.abs(mean * RATES[i] - 1);
        if (off <= best) { best = off; s[PERIOD] = 1 / RATES[i]; }
      }
    }
    const period = s[PERIOD];
    s[DELTA] = raw;
    if (period === 0) return;
    const k = Math.round(raw / period);
    if (k >= 1 && k <= 4 && Math.abs(raw - k * period) <= (s[COARSE] === 1 ? 0.0015 : 0.0005)) s[DELTA] = k * period;
    s[OWED] += raw - s[DELTA];
    const limit = TICK / 2;
    if (s[OWED] > limit) { s[DELTA] += s[OWED] - limit; s[OWED] = limit; }
    else if (s[OWED] < -limit) { s[DELTA] += s[OWED] + limit; s[OWED] = -limit; }
  }

  // dt[o] = seconds since the last frame. Returns how many ticks to simulate now.
  advance(dt, o) {
    const s = this.state;
    const given = dt[o];
    if (!(given > 0)) return this.run(0);
    s[RAW] = Math.min(given, MAX_DELTA);
    // Time beyond the clamp is lost on purpose; it is still counted.
    if (given > MAX_DELTA && s[PAUSED] === 0) s[DROPPED] += Math.floor((given - MAX_DELTA) * HZ * s[SCALE]);
    this.snap();
    return this.run(1);
  }

  run(timed) {
    const s = this.state;
    if (s[PAUSED] === 1) {
      if (s[PENDING] < 1) return 0;
      s[PENDING] -= 1;
      s[TICKS] += 1;
      return 1;
    }
    if (!timed) return 0;
    s[ACC] += s[DELTA] * HZ * s[SCALE];
    let n = Math.floor(s[ACC] + 1e-6);
    s[ACC] = Math.max(0, s[ACC] - n);
    const cap = Math.min(40, Math.ceil(5 * Math.max(1, s[SCALE])));
    if (n > cap) { s[DROPPED] += n - cap; n = cap; }
    s[TICKS] += n;
    return n;
  }
}
