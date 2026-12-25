import test from 'node:test';
import assert from 'node:assert/strict';
import { bezier, bezierDerivative, hermite, hermiteDerivative, hermiteToBezier, catmullRom, arcLengthTable, arcLengthParam,
  monotoneTangents, monotoneAt, ease, EASE } from '../src/core/curves.js';
import { close, randoms, rand } from './linear.mjs';

const F = (...v) => Float64Array.from(v);
const point = (p, i, dim) => [...p.subarray(i * dim, (i + 1) * dim)];
const mix = (a, b, ta, tb, t) => a.map((v, i) => (v * (tb - t) + b[i] * (t - ta)) / (tb - ta));
const run = (f, p, dim, t) => { const out = new Float64Array(dim + 1); f(out, 1, p, 0, dim, F(0, t), 1); return out.subarray(1); };
const slope = (f, p, dim, t, h = 1e-6) => { const a = [...run(f, p, dim, t - h)], b = run(f, p, dim, t + h); return a.map((v, i) => (b[i] - v) / (2 * h)); };

test('Bezier segments follow de Casteljau, and their derivative is the slope', () => {
  for (const dim of [2, 3, 4]) {
    for (let n = 0; n < 30; n++) {
      const p = randoms(4 * dim, -5, 5), t = rand(0, 1);
      let level = [0, 1, 2, 3].map((i) => point(p, i, dim));
      while (level.length > 1) level = level.slice(1).map((b, i) => mix(level[i], b, 0, 1, t));
      close(run(bezier, p, dim, t), level[0], 1e-12);
      close(run(bezierDerivative, p, dim, t), slope(bezier, p, dim, t), 1e-6);
    }
  }
});

test('Hermite segments meet their ends and tangents, and convert to Bezier', () => {
  for (const dim of [2, 3, 4]) {
    const p = randoms(4 * dim, -5, 5), b = p.slice();
    hermiteToBezier(b, 0, b, 0, dim);
    for (const [t, at, tangent] of [[0, 0, 1], [1, 2, 3]]) {
      close(run(hermite, p, dim, t), point(p, at, dim), 1e-12);
      close(run(hermiteDerivative, p, dim, t), point(p, tangent, dim), 1e-12);
    }
    for (let t = 0.05; t < 1; t += 0.1) {
      close(run(bezier, b, dim, t), run(hermite, p, dim, t), 1e-12);
      close(run(hermiteDerivative, p, dim, t), slope(hermite, p, dim, t), 1e-6);
    }
  }
});

// Barry and Goldman's pyramid with centripetal knots, written out.
function pyramid([p0, p1, p2, p3], u) {
  const gap = (a, b) => Math.sqrt(Math.hypot(...a.map((v, i) => v - b[i])));
  const t1 = gap(p0, p1), t2 = t1 + gap(p1, p2), t3 = t2 + gap(p2, p3), t = t1 + u * (t2 - t1);
  const a1 = mix(p0, p1, 0, t1, t), a2 = mix(p1, p2, t1, t2, t), a3 = mix(p2, p3, t2, t3, t);
  return mix(mix(a1, a2, 0, t2, t), mix(a2, a3, t1, t3, t), t1, t2, t);
}

test('Catmull-Rom is the centripetal pyramid, also with points that coincide', () => {
  const segment = new Float64Array(12);
  const make = (p) => { catmullRom(segment, 0, p, 0, 3); assert.ok(segment.every(Number.isFinite), 'finite'); return segment; };
  const four = (p) => [0, 1, 2, 3].map((i) => point(p, i, 3));
  for (let n = 0; n < 60; n++) {
    const p = randoms(12, -5, 5);
    for (let u = 0; u <= 1; u += 0.125) close(run(hermite, make(p), 3, u), pyramid(four(p), u), 1e-9);
  }
  const p = randoms(12, -5, 5), a = point(p, 1, 3), b = point(p, 2, 3), c = point(p, 3, 3);
  const mirror = (end, other) => end.map((v, i) => 2 * v - other[i]);
  // Missing neighbours are mirror images.
  for (const [given, meant] of [[[a, a, b, c], [mirror(a, b), a, b, c]], [[c, a, b, b], [c, a, b, mirror(b, a)]]]) {
    const seg = make(F(...given.flat()));
    for (let u = 0; u <= 1; u += 0.25) close(run(hermite, seg, 3, u), pyramid(meant, u), 1e-9);
  }
  const still = make(F(...[point(p, 0, 3), a, a, c].flat()));
  for (let u = 0; u <= 1; u += 0.25) close(run(hermite, still, 3, u), a, 1e-12);
  make(new Float64Array(12).fill(2));
});

test('arc length matches fine subdivision, and the lookup walks at even speed', () => {
  const count = 64, table = new Float64Array(count + 2), out = new Float64Array(1);
  for (let n = 0; n < 20; n++) {
    const dim = 2 + (n % 3), p = randoms(4 * dim, -5, 5);
    arcLengthTable(table, 1, p, 0, dim, count);
    // Length to each t by summing 20000 chords.
    const fine = [0];
    let last = [...run(bezier, p, dim, 0)];
    for (let i = 1; i <= 20000; i++) {
      const at = [...run(bezier, p, dim, i / 20000)];
      fine.push(fine[i - 1] + Math.hypot(...at.map((v, k) => v - last[k])));
      last = at;
    }
    const total = fine[20000];
    for (const s of [16, 32, 64]) close([table[1 + s]], [fine[(20000 * s) / 64]], 1e-4 * total);
    let previous = 0;
    for (let k = 0; k <= 50; k++) {
      const want = (total * k) / 50;
      arcLengthParam(out, 0, table, 1, count, F(want), 0);
      assert.ok(out[0] >= previous && out[0] <= 1, 'rises');
      previous = out[0];
      const at = out[0] * 20000, i = Math.min(19999, Math.floor(at));
      close([fine[i] + (fine[i + 1] - fine[i]) * (at - i)], [want], 2e-3 * total);
    }
    for (const [s, t] of [[-1, 0], [NaN, 0], [total * 2, 1]]) { arcLengthParam(out, 0, table, 1, count, F(s), 0); assert.equal(out[0], t); }
  }
});

test('monotone keys pass through every key and never overshoot between two', () => {
  const out = new Float64Array(1);
  for (let n = 0; n < 100; n++) {
    const count = 2 + (n % 7), x = new Float64Array(count), y = new Float64Array(count), m = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      x[i] = (i ? x[i - 1] : 0) + rand(0.1, 2);
      // Flats and jumps as well as noise.
      y[i] = n % 2 ? randoms(1, -5, 5)[0] : (i ? y[i - 1] : 0) + [0, 0.01, 9][Math.floor(rand(0, 2.999))];
    }
    monotoneTangents(m, 0, x, 0, y, 0, count);
    const at = (t) => { monotoneAt(out, 0, x, 0, y, 0, m, 0, count, F(t), 0); return out[0]; };
    for (let i = 0; i < count; i++) close([at(x[i])], [y[i]], 1e-9);
    assert.equal(at(x[0] - 3), y[0]);
    assert.equal(at(x[count - 1] + 3), y[count - 1]);
    for (let i = 0; i + 1 < count; i++) {
      let last = y[i];
      for (let k = 1; k <= 100; k++) {
        const v = at(x[i] + ((x[i + 1] - x[i]) * k) / 100), way = Math.sign(y[i + 1] - y[i]);
        assert.ok((v - last) * way >= -1e-9 && (way !== 0 || Math.abs(v - y[i]) < 1e-9), `between keys ${i} and ${i + 1}: ${last} then ${v}`);
        last = v;
      }
    }
  }
  // On a straight line it is the line.
  const x = F(0, 1, 3), y = F(0, 2, 6), m = new Float64Array(3);
  monotoneTangents(m, 0, x, 0, y, 0, 3);
  monotoneAt(out, 0, x, 0, y, 0, m, 0, 3, F(2), 0);
  close(out, [4], 1e-12);
  assert.throws(() => monotoneTangents(m, 0, F(0, 1, 1), 0, y, 0, 3), /must rise/);
  monotoneTangents(m, 0, x, 0, y, 0, 1);
  monotoneAt(out, 0, F(2), 0, F(7), 0, m, 0, 1, F(99), 0);
  assert.equal(out[0], 7);
});

test('eases are the known curves, start at 0, end at 1, and mirror each other', () => {
  const out = new Float64Array(1);
  const at = (kind, t) => { ease(out, 0, kind, F(t), 0); return out[0]; };
  const c = 1.70158, bounce = (u) => {
    const k = 7.5625, d = 2.75;
    if (u < 1 / d) return k * u * u;
    if (u < 2 / d) return k * (u - 1.5 / d) ** 2 + 0.75;
    if (u < 2.5 / d) return k * (u - 2.25 / d) ** 2 + 0.9375;
    return k * (u - 2.625 / d) ** 2 + 0.984375;
  };
  const curves = {
    Quad: (u) => u ** 2, Cubic: (u) => u ** 3, Quart: (u) => u ** 4, Quint: (u) => u ** 5,
    Sine: (u) => 1 - Math.cos((u * Math.PI) / 2), Expo: (u) => 2 ** (10 * u - 10), Circ: (u) => 1 - Math.sqrt(1 - u * u),
    Back: (u) => (c + 1) * u ** 3 - c * u * u,
    Elastic: (u) => -(2 ** (10 * u - 10)) * Math.sin((u * 10 - 10.75) * ((2 * Math.PI) / 3)),
    Bounce: (u) => 1 - bounce(1 - u),
  };
  assert.equal(Object.keys(EASE).length, 3 + 3 * Object.keys(curves).length);
  for (const [name, kind] of Object.entries(EASE)) {
    assert.equal(at(kind, 0), 0, name);
    assert.equal(at(kind, 1), 1, name);
    assert.equal(at(kind, -2), 0, name);
    assert.equal(at(kind, 3), 1, name);
  }
  for (let i = 1; i < 100; i++) {
    const t = i / 100;
    close([at(EASE.linear, t), at(EASE.smooth, t), at(EASE.smoother, t)], [t, t * t * (3 - 2 * t), t ** 3 * (10 - 15 * t + 6 * t * t)], 1e-12);
    for (const [name, f] of Object.entries(curves)) {
      const half = t < 0.5 ? f(2 * t) / 2 : 1 - f(2 - 2 * t) / 2;
      close([at(EASE[`in${name}`], t), at(EASE[`out${name}`], t), at(EASE[`inOut${name}`], t)], [f(t), 1 - f(1 - t), half], 1e-12, `${name} at ${t}`);
    }
  }
  assert.throws(() => at(99, 0.5), /unknown ease/);
  assert.throws(() => at(-1, 0.5), /unknown ease/);
});
