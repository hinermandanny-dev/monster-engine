import test from 'node:test';
import assert from 'node:assert/strict';
import * as mat4 from '../src/core/mat4.js';
import { FRUSTUM_SIZE, ALL_PLANES, OUTSIDE, fromViewProjection, fromViewProjectionGL, testAabb, testSphere } from '../src/core/frustum.js';
import { aabb } from '../src/core/bounds.js';
import { rand, randoms, rows, apply } from './linear.mjs';

const F = (...v) => Float64Array.from(v);
// Cameras as view-projection matrices, with what clip space allows in z for each.
function cameras() {
  const out = [];
  const view = new Float64Array(16), proj = new Float64Array(16);
  for (let n = 0; n < 12; n++) {
    const eye = randoms(3, -5, 5), target = randoms(3, -5, 5);
    mat4.lookAt(view, 0, eye, 0, target, 0, F(0, 1, 0), 0);
    const kind = n % 3;
    if (kind === 0) mat4.perspective(proj, 0, F(rand(0.5, 1.8), rand(0.6, 2), rand(0.1, 2)), 0);
    if (kind === 1) mat4.perspectiveGL(proj, 0, F(rand(0.5, 1.8), rand(0.6, 2), rand(0.1, 2)), 0);
    if (kind === 2) mat4.ortho(proj, 0, F(-4, 6, -3, 2, 1, 14), 0);
    const vp = new Float64Array(16), f = new Float64Array(FRUSTUM_SIZE + 2);
    mat4.mul(vp, 0, proj, 0, view, 0);
    // ortho makes depth 1 -> 0, so it goes with the first form.
    (kind === 1 ? fromViewProjectionGL : fromViewProjection)(f, 2, vp, 0);
    const m = rows(vp);
    // The six inequalities of clip space, each >= 0 inside.
    const clip = (p) => { const [x, y, z, w] = apply(m, [p[0], p[1], p[2], 1]); return [w + x, w - x, w + y, w - y, w - z, kind === 1 ? w + z : z]; };
    out.push({ f, clip, kind, m, vp });
  }
  return out;
}
const corners = (b) => Array.from({ length: 8 }, (_, n) => [0, 1, 2].map((i) => b[i + (n & (1 << i) ? 3 : 0)]));

test('a point is in the frustum exactly when clip space says so', () => {
  let inside = 0, outside = 0;
  for (const { f, clip } of cameras()) {
    for (let n = 0; n < 2000; n++) {
      const p = randoms(3, -20, 20), want = clip(p).every((v) => v >= 0);
      const got = testSphere(f, 2, F(...p, 0), 0, ALL_PLANES);
      assert.equal(got !== OUTSIDE, want);
      if (want) { assert.equal(got, 0); inside++; } else outside++;
    }
  }
  assert.ok(inside > 500 && outside > 500);
});

test('a box is outside, inside, or crossing exactly the planes its corners cross', () => {
  const seen = { out: 0, in: 0, cross: 0 };
  for (const { f, clip } of cameras()) {
    for (let n = 0; n < 1500; n++) {
      const c = randoms(3, -15, 15), h = randoms(3, 0, n % 2 ? 0.5 : 6);
      const b = F(9, ...c.map((v, i) => v - h[i]), ...c.map((v, i) => v + h[i]));
      const values = corners(b.subarray(1)).map(clip);
      const gone = [0, 1, 2, 3, 4, 5].some((i) => values.every((v) => v[i] < 0));
      const crossed = [0, 1, 2, 3, 4, 5].reduce((mask, i) => mask | (values.some((v) => v[i] < 0) ? 1 << i : 0), 0);
      const got = testAabb(f, 2, b, 1, ALL_PLANES);
      assert.equal(got, gone ? OUTSIDE : crossed);
      seen[gone ? 'out' : crossed ? 'cross' : 'in']++;
    }
  }
  assert.ok(seen.out > 100 && seen.in > 100 && seen.cross > 100, JSON.stringify(seen));
});

test('a sphere is judged by its distance to each plane', () => {
  for (const { f, m, kind } of cameras()) {
    // Each inequality is linear in the point: a . p + d, so (a . p + d) / |a| is the distance.
    const w = m[3], sum = (row, sign, ww = 1) => w.map((v, i) => ww * v + sign * m[row][i]);
    const planes = [sum(0, 1), sum(0, -1), sum(1, 1), sum(1, -1), sum(2, -1), sum(2, 1, kind === 1 ? 1 : 0)];
    for (let n = 0; n < 1500; n++) {
      const s = F(...randoms(3, -15, 15), rand(0, 6));
      let gone = false, mask = 0;
      planes.forEach(([a, b, c, d], i) => {
        const len = Math.hypot(a, b, c);
        if (len < 1e-12) return;
        const at = (a * s[0] + b * s[1] + c * s[2] + d) / len;
        if (at < -s[3]) gone = true; else if (at < s[3]) mask |= 1 << i;
      });
      assert.equal(testSphere(f, 2, s, 0, ALL_PLANES), gone ? OUTSIDE : mask);
    }
  }
});

test('planes already passed are skipped, a far end at infinity has no plane, and nothing is outside', () => {
  const [perspective, gl, ortho] = cameras();
  assert.equal(perspective.f[2 + 24], 31);
  assert.equal(gl.f[2 + 24], 31);
  assert.equal(ortho.f[2 + 24], 63);
  const far = F(1e3, 1e3, 1e3, 1001, 1001, 1001), empty = new Float64Array(6);
  aabb.empty(empty, 0);
  for (const { f } of [perspective, gl, ortho]) {
    assert.equal(testAabb(f, 2, far, 0, 0), 0, 'no planes asked for');
    assert.equal(testSphere(f, 2, F(1e3, 1e3, 1e3, 1), 0, 0), 0);
    assert.equal(testAabb(f, 2, empty, 0, ALL_PLANES), OUTSIDE);
    assert.equal(testSphere(f, 2, F(0, 0, 0, -1), 0, ALL_PLANES), OUTSIDE);
  }
});
