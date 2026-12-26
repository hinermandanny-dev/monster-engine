import test from 'node:test';
import assert from 'node:assert/strict';
import { aabb, sphere, plane, rayAabb, raySphere, rayTriangle, rayPlane } from '../src/core/bounds.js';
import { close, rand, randoms, rows, columns, matMul, rotation, move, stretch, unit, inPlace } from './linear.mjs';

const F = (...v) => Float64Array.from(v);
const box = () => { const a = randoms(3, -5, 5), b = randoms(3, -5, 5); return F(...a.map((v, i) => Math.min(v, b[i])), ...a.map((v, i) => Math.max(v, b[i]))); };
const inBox = (b, p) => [0, 1, 2].every((i) => p[i] >= b[i] - 1e-9 && p[i] <= b[i + 3] + 1e-9);
const corners = (b) => Array.from({ length: 8 }, (_, n) => [0, 1, 2].map((i) => b[i + (n & (1 << i) ? 3 : 0)]));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const ball = () => F(...randoms(3, -4, 4), rand(0, 3));
const EMPTY = F(0, 0, 0, 0, 0, 0); aabb.empty(EMPTY, 0);

test('boxes grow, join, hold and overlap, and the empty box is nothing', () => {
  const out = new Float64Array(6), points = randoms(2 + 5 * 4, -9, 9);
  aabb.fromPoints(out, 0, points, 2, 5, 4);
  const got = [0, 1, 2, 3, 4].map((n) => [...points.subarray(2 + n * 4, 5 + n * 4)]);
  close(out, [0, 1, 2].map((i) => Math.min(...got.map((p) => p[i]))).concat([0, 1, 2].map((i) => Math.max(...got.map((p) => p[i])))), 0);
  assert.equal(aabb.isEmpty(EMPTY, 0), true);
  for (let n = 0; n < 500; n++) {
    const a = box(), b = box(), p = randoms(3, -5, 5);
    aabb.union(out, 0, a, 0, b, 0);
    close(out, a.map((v, i) => (i < 3 ? Math.min(v, b[i]) : Math.max(v, b[i]))), 0);
    inPlace((o, i, q, j) => aabb.union(o, i, q, j, b, 0), a, 6, 'union');
    assert.equal(aabb.contains(a, 0, b, 0), corners(b).every((c) => inBox(a, c)));
    assert.equal(aabb.containsPoint(a, 0, p, 0), inBox(a, p));
    assert.equal(aabb.overlaps(a, 0, b, 0), [0, 1, 2].every((i) => a[i] <= b[i + 3] && b[i] <= a[i + 3]));
    assert.equal(aabb.contains(a, 0, EMPTY, 0), true);
    assert.equal(aabb.overlaps(a, 0, EMPTY, 0), false);
  }
  const unitBox = F(0, 0, 0, 1, 1, 1);
  assert.equal(aabb.overlaps(unitBox, 0, F(1, 0, 0, 2, 1, 1), 0), true, 'touching');
});

test('a moved box is the box of its eight moved corners', () => {
  const out = new Float64Array(6), want = new Float64Array(6);
  for (let n = 0; n < 200; n++) {
    const m = matMul(move(...randoms(3, -9, 9)), matMul(rotation(unit(3), rand(-3, 3)), stretch(rand(-2, 2), 1.5, 0.3)));
    m[0][1] += rand();   // shear
    const a = box(), moved = corners(a).flatMap((c) => [0, 1, 2].map((r) => m[r][0] * c[0] + m[r][1] * c[1] + m[r][2] * c[2] + m[r][3]));
    aabb.fromPoints(want, 0, F(...moved), 0, 8, 3);
    aabb.transform(out, 0, columns(m), 0, a, 0);
    close(out, want, 1e-12);
    inPlace((o, i, q, j) => aabb.transform(o, i, columns(m), 0, q, j), a, 6, 'transform');
  }
  aabb.transform(out, 0, columns(move(1, 2, 3)), 0, EMPTY, 0);
  assert.deepEqual([...out], [...EMPTY], 'empty stays empty, without NaN');
});

test('spheres join tightly, hold, overlap, and stay outside of nothing when moved', () => {
  const out = new Float64Array(4);
  for (let n = 0; n < 500; n++) {
    const a = ball(), b = ball(), d = dist(a, b), p = randoms(3, -5, 5), bx = box();
    sphere.union(out, 0, a, 0, b, 0);
    for (const s of [a, b]) assert.ok(dist(out, s) + s[3] <= out[3] + 1e-9, 'holds both');
    close([out[3]], [Math.max(a[3], b[3], (d + a[3] + b[3]) / 2)], 1e-9, 'no larger than needed');
    inPlace((o, i, q, j) => sphere.union(o, i, q, j, b, 0), a, 4, 'union');
    assert.equal(sphere.contains(a, 0, b, 0), d + b[3] <= a[3]);
    assert.equal(sphere.containsPoint(a, 0, p, 0), dist(a, p) <= a[3]);
    assert.equal(sphere.overlaps(a, 0, b, 0), d <= a[3] + b[3]);
    assert.equal(sphere.overlapsAabb(a, 0, bx, 0), dist(a, [0, 1, 2].map((i) => Math.min(Math.max(a[i], bx[i]), bx[i + 3]))) <= a[3]);
    sphere.fromAabb(out, 0, bx, 0);
    for (const c of corners(bx)) close([dist(out, c)], [out[3]], 1e-9, 'corners on the sphere');

    const turn = rotation(unit(3), rand(-3, 3)), scales = [rand(0.2, 3), rand(0.2, 3), rand(0.2, 3)];
    const m = matMul(move(1, 2, 3), matMul(turn, stretch(...scales)));
    sphere.transform(out, 0, columns(m), 0, a, 0);
    close([out[3]], [a[3] * Math.max(...scales)], 1e-9, 'exact for turns and scales');
    m[0][1] += rand(-2, 2); m[2][0] += rand(-2, 2);
    sphere.transform(out, 0, columns(m), 0, a, 0);
    for (let k = 0; k < 20; k++) {
      const u = unit(3), q = [0, 1, 2].map((i) => a[i] + u[i] * a[3]);
      const moved = [0, 1, 2].map((r) => m[r][0] * q[0] + m[r][1] * q[1] + m[r][2] * q[2] + m[r][3]);
      assert.ok(dist(out, moved) <= out[3] + 1e-9, 'sheared points stay inside');
    }
  }
  sphere.empty(out, 0);
  assert.equal(sphere.overlaps(out, 0, F(0, 0, 0, 9), 0), false);
  assert.equal(sphere.containsPoint(out, 0, F(0, 0, 0), 0), false);
  sphere.union(out, 0, out, 0, F(1, 1, 1, 2), 0);
  assert.deepEqual([...out], [1, 1, 1, 2]);
});

// The first of many points along the ray that is inside, to compare a ray test with.
function march(ray, inside) {
  for (let t = 0; t <= 40; t += 0.01) if (inside([0, 1, 2].map((i) => ray[i] + t * ray[i + 3]))) return t;
  return null;
}

test('rays find the first point of a box and a sphere', () => {
  const out = new Float64Array(1);
  let hits = 0;
  for (let n = 0; n < 600; n++) {
    const from = randoms(3, -8, 8), at = randoms(3, -3, 3);
    const ray = F(...from, ...at.map((v, i) => (v - from[i]) * 0.5));
    for (const [test_, volume, inside] of [[rayAabb, box(), null], [raySphere, ball(), null]].map(([f, v]) => [f, v,
      f === rayAabb ? (p) => inBox(v, p) : (p) => dist(v, p) <= v[3]])) {
      const hit = test_(out, 0, ray, 0, volume, 0), seen = march(ray, inside);
      if (seen !== null) assert.equal(hit, true);
      if (!hit) continue;
      hits++;
      const point = [0, 1, 2].map((i) => ray[i] + out[0] * ray[i + 3]);
      assert.ok(inside(point) || (test_ === raySphere && dist(volume, point) <= volume[3] + 1e-9), 'the hit is on it');
      if (seen !== null) assert.ok(out[0] <= seen + 1e-9 && out[0] >= seen - 0.0101, `first at ${out[0]}, marched ${seen}`);
      if (inside(from)) assert.equal(out[0], 0);
    }
  }
  assert.ok(hits > 100);
  const cube = F(0, 0, 0, 1, 1, 1);
  assert.equal(rayAabb(out, 0, F(-1, 0, 0.5, 1, 0, 0), 0, cube, 0), true, 'along a face');
  assert.equal(out[0], 1);
  assert.equal(rayAabb(out, 0, F(-1, 2, 0.5, 1, 0, 0), 0, cube, 0), false, 'beside it');
  assert.equal(rayAabb(out, 0, F(2, 0.5, 0.5, 1, 0, 0), 0, cube, 0), false, 'behind');
  assert.equal(rayAabb(out, 0, F(0, 0, 0, 1, 1, 1), 0, EMPTY, 0), false);
  assert.equal(raySphere(out, 0, F(5, 0, 0, 1, 0, 0), 0, F(0, 0, 0, 1), 0), false, 'behind');
});

test('rays cross triangles and planes where the weights and the equation say', () => {
  const out = new Float64Array(3);
  for (let n = 0; n < 500; n++) {
    const tri = randoms(9, -4, 4), u = rand(-0.5, 1.2), v = rand(-0.5, 1.2), t = rand(-2, 4);
    const at = [0, 1, 2].map((i) => tri[i] * (1 - u - v) + tri[3 + i] * u + tri[6 + i] * v), d = unit(3);
    const ray = F(...at.map((x, i) => x - t * d[i]), ...d);
    const want = u >= 0 && v >= 0 && u + v <= 1 && t >= 0;
    assert.equal(rayTriangle(out, 0, ray, 0, tri, 0), want);
    if (want) close(out, [t, u, v], 1e-6);

    const p = new Float64Array(4), normal = F(...d.map((x) => x * 3)), on = randoms(3, -4, 4);
    plane.fromPointNormal(p, 0, on, 0, normal, 0);
    close([Math.hypot(p[0], p[1], p[2])], [1], 1e-12);
    const q = randoms(3, -9, 9), side = [0, 1, 2].reduce((s, i) => s + d[i] * (q[i] - on[i]), 0);
    plane.distanceInto(out, 0, p, 0, q, 0);
    close([out[0]], [side], 1e-9);
    const dir = unit(3), facing = dir[0] * d[0] + dir[1] * d[1] + dir[2] * d[2];
    const hit = rayPlane(out, 0, F(...q, ...dir), 0, p, 0);
    assert.equal(hit, -side / facing >= 0);
    if (hit) close([out[0]], [-side / facing], 1e-6);
  }
  const flat = F(0, 0, 0, 1, 0, 0, 0, 1, 0), p = F(0, 0, 1, 0);
  assert.equal(rayTriangle(out, 0, F(-1, 0.2, 0, 1, 0, 0), 0, flat, 0), false, 'edge on');
  assert.equal(rayPlane(out, 0, F(0, 0, 0, 1, 0, 0), 0, p, 0), false, 'along it');
});
