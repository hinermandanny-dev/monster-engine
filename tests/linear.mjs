// Plain-array math for the tests to compare against: written the textbook way, sharing nothing with src/core.
import assert from 'node:assert/strict';

let seed = 1;
export const rand = (lo = -1, hi = 1) => { seed = (seed * 48271) % 2147483647; return lo + ((hi - lo) * seed) / 2147483647; };
export const randoms = (n, lo, hi) => Float64Array.from({ length: n }, () => rand(lo, hi));
export const unit = (n) => { const v = randoms(n), len = Math.hypot(...v); return v.map((x) => x / len); };

export function close(got, want, eps = 1e-9, what = '') {
  assert.equal(got.length, want.length, what);
  for (let i = 0; i < want.length; i++) assert.ok(Math.abs(got[i] - want[i]) <= eps, `${what} [${i}] is ${got[i]}, expected ${want[i]}`);
}
// Rows of rows: M[r][c].
export const matMul = (a, b) => a.map((row) => b[0].map((_, c) => row.reduce((s, v, k) => s + v * b[k][c], 0)));
export const apply = (m, v) => m.map((row) => row.reduce((s, x, k) => s + x * v[k], 0));
export const rows = (columnMajor, at = 0) => [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => columnMajor[at + c * 4 + r]));
export const columns = (m) => Float64Array.from({ length: 16 }, (_, i) => m[i % 4][Math.floor(i / 4)]);
export const eye4 = () => [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => +(r === c)));
// Rodrigues' rotation formula.
export function rotation([x, y, z], angle) {
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [[t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0], [t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0], [0, 0, 0, 1]];
}
export const move = (x, y, z) => [[1, 0, 0, x], [0, 1, 0, y], [0, 0, 1, z], [0, 0, 0, 1]];
export const stretch = (x, y, z) => [[x, 0, 0, 0], [0, y, 0, 0], [0, 0, z, 0], [0, 0, 0, 1]];
export const quatOf = (axis, angle) => Float64Array.of(...axis.map((v) => v * Math.sin(angle / 2)), Math.cos(angle / 2));

// Calls run(out, o, a, ao) once into a fresh buffer and once over its own input: the results must be the same.
export function inPlace(run, a, size, what) {
  const apart = new Float64Array(size + 2);
  run(apart, 1, a, 0);
  const own = new Float64Array(Math.max(a.length, size) + 2);
  own.set(a, 1);
  run(own, 1, own, 1);
  close(own.subarray(1, 1 + size), apart.subarray(1, 1 + size), 0, `${what} in place`);
}
