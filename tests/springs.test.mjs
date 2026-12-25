import test from 'node:test';
import assert from 'node:assert/strict';
import { SPRING_SIZE, springCoefficients, criticalCoefficients, springStep, angleSpringStep, quatSpringStep, damp } from '../src/core/springs.js';
import { close, randoms, rand, unit, quatOf } from './linear.mjs';

const F = (...v) => Float64Array.from(v);
const coefficients = (frequency, ratio, dt) => { const k = new Float64Array(SPRING_SIZE); springCoefficients(k, 0, F(frequency, ratio), 0, F(dt), 0); return k; };
const critical = (halflife, dt) => { const k = new Float64Array(SPRING_SIZE); criticalCoefficients(k, 0, F(halflife), 0, F(dt), 0); return k; };
// x'' = -w^2 (x - g) - 2 z w x', integrated in very small steps (Runge-Kutta).
function integrate(x, v, goal, w, z, t, steps = 4000) {
  const h = t / steps, f = (x, v) => [v, -w * w * (x - goal) - 2 * z * w * v];
  for (let i = 0; i < steps; i++) {
    const a = f(x, v), b = f(x + (a[0] * h) / 2, v + (a[1] * h) / 2), c = f(x + (b[0] * h) / 2, v + (b[1] * h) / 2), d = f(x + c[0] * h, v + c[1] * h);
    x += ((a[0] + 2 * b[0] + 2 * c[0] + d[0]) * h) / 6;
    v += ((a[1] + 2 * b[1] + 2 * c[1] + d[1]) * h) / 6;
  }
  return [x, v];
}
const RATIOS = [0, 0.3, 0.999, 1, 1.001, 2.5];

test('springs obey the equation of a damped spring, under, at and over critical', () => {
  for (const ratio of RATIOS) {
    for (const frequency of [0, 0.5, 3]) {
      const x = F(9, 2, -1, 4), v = F(9, 9, 1, 0, -3), goal = F(0.5, 1, 1), dt = 0.21;
      const want = [0, 1, 2].map((i) => integrate(x[1 + i], v[2 + i], goal[i], 2 * Math.PI * frequency, ratio, dt));
      springStep(x, 1, v, 2, goal, 0, 3, coefficients(frequency, ratio, dt), 0);
      close(x.subarray(1), want.map((w) => w[0]), 1e-7, `ratio ${ratio} at ${frequency} Hz`);
      close(v.subarray(2), want.map((w) => w[1]), 1e-6, `ratio ${ratio} at ${frequency} Hz, velocity`);
      assert.equal(x[0], 9); assert.equal(v[1], 9);
    }
  }
});

test('one step of dt lands where ten steps of a tenth do', () => {
  const goal = F(2);
  for (const make of [...RATIOS.map((z) => (dt) => coefficients(2.5, z, dt)), (dt) => critical(0.1, dt), (dt) => coefficients(0, 1, dt)]) {
    for (const dt of [1 / 30, 0.25]) {
      const x = F(-1), v = F(5), y = F(-1), u = F(5), small = make(dt / 10);
      springStep(x, 0, v, 0, goal, 0, 1, make(dt), 0);
      for (let i = 0; i < 10; i++) springStep(y, 0, u, 0, goal, 0, 1, small, 0);
      close(x, y, 1e-9);
      close(v, u, 1e-9);
    }
  }
});

test('the half-life spring is critical: it arrives without passing the goal', () => {
  const x = F(1), v = F(0), goal = F(0), halflife = 0.2;
  const k = critical(halflife, 0.01), w = (2 * Math.LN2) / halflife;
  close(k, coefficients(w / (2 * Math.PI), 1, 0.01), 1e-12);
  let last = 1;
  for (let i = 1; i <= 200; i++) {
    springStep(x, 0, v, 0, goal, 0, 1, k, 0);
    assert.ok(x[0] > 0 && x[0] < last);
    last = x[0];
    close(x, [(1 + w * i * 0.01) * Math.exp(-w * i * 0.01)], 1e-9);
  }
  assert.ok(critical(0, 0.01).every(Number.isFinite), 'a half-life of nothing is at the goal, not NaN');
});

test('angle springs go the short way round', () => {
  const k = critical(0.1, 1 / 60), x = F(3), v = F(0), goal = F(-3);
  let travelled = 0, last = 3 - 2 * Math.PI;
  for (let i = 0; i < 120; i++) {
    angleSpringStep(x, 0, v, 0, goal, 0, 1, k, 0);
    assert.ok(x[0] >= last - 1e-12 && x[0] <= -3 + 1e-12, `at ${x[0]}`);
    travelled += x[0] - last;
    last = x[0];
  }
  close([travelled, x[0]], [2 * Math.PI - 6, -3], 1e-6);
});

test('quaternion springs turn like angle springs, the short way, at any frame rate', () => {
  const k = coefficients(1.5, 0.6, 1 / 30), small = coefficients(1.5, 0.6, 1 / 300);
  for (let n = 0; n < 40; n++) {
    const axis = unit(3), from = rand(-1.4, 1.4), to = rand(-1.4, 1.4), speed = rand(-4, 4);
    const goal = quatOf([...axis], to), q = quatOf([...axis], from), v = F(...axis.map((a) => a * speed));
    const x = F(from), s = F(speed);
    // The same turn written with the other sign is the same orientation.
    const other = q.map((c) => -c), v2 = v.slice(), v10 = v.slice(), q10 = q.slice();
    quatSpringStep(q, 0, v, 0, goal, 0, k, 0);
    angleSpringStep(x, 0, s, 0, F(to), 0, 1, k, 0);
    close(q, quatOf([...axis], x[0]), 1e-9, 'one axis');
    close(v, [...axis].map((a) => a * s[0]), 1e-9);
    quatSpringStep(other, 0, v2, 0, goal, 0, k, 0);
    close(other.map(Math.abs), q.map(Math.abs), 1e-12, 'sign');
    close(v2, v, 1e-12);
    for (let i = 0; i < 10; i++) quatSpringStep(q10, 0, v10, 0, goal, 0, small, 0);
    close(q10, q, 1e-9, 'ten small steps');
  }
  // From anywhere, with a sideways velocity, it comes to rest on the goal and stays a unit quaternion.
  for (let n = 0; n < 20; n++) {
    const q = quatOf([...unit(3)], rand(-3, 3)), goal = quatOf([...unit(3)], rand(-3, 3)), v = randoms(3, -9, 9);
    for (let i = 0; i < 300; i++) {
      quatSpringStep(q, 0, v, 0, goal, 0, k, 0);
      close([Math.hypot(...q)], [1], 1e-12);
    }
    close([Math.abs(q.reduce((s, c, i) => s + c * goal[i], 0))], [1], 1e-9);
    close(v, [0, 0, 0], 1e-6);
  }
});

test('damp leaves half the distance after one half-life', () => {
  const x = F(10, -4), goal = F(2, 2);
  damp(x, 0, goal, 0, 2, F(0.5), 0, F(0.5), 0);
  close(x, [6, -1], 1e-12);
  for (let i = 0; i < 10; i++) damp(x, 0, goal, 0, 2, F(0.5), 0, F(0.05), 0);
  close(x, [4, 0.5], 1e-12);
});
