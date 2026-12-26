import test from 'node:test';
import assert from 'node:assert/strict';
import { vec2, vec3, vec4 } from '../src/core/vec.js';
import { close, randoms, inPlace } from './linear.mjs';

const SIZES = [[2, vec2], [3, vec3], [4, vec4]];

test('component operations match array arithmetic at any offset, also in place', () => {
  for (const [n, v] of SIZES) {
    const a = randoms(n + 3), b = randoms(n + 1), s = 1.75, t = 0.3;
    const x = [...a.subarray(3)], y = [...b.subarray(1)];
    const cases = {
      copy: [(o, i, p, q) => v.copy(o, i, p, q), x],
      add: [(o, i, p, q) => v.add(o, i, p, q, b, 1), x.map((q, k) => q + y[k])],
      sub: [(o, i, p, q) => v.sub(o, i, p, q, b, 1), x.map((q, k) => q - y[k])],
      mul: [(o, i, p, q) => v.mul(o, i, p, q, b, 1), x.map((q, k) => q * y[k])],
      scale: [(o, i, p, q) => v.scale(o, i, p, q, Float64Array.of(s), 0), x.map((q) => q * s)],
      madd: [(o, i, p, q) => v.madd(o, i, p, q, b, 1, Float64Array.of(s), 0), x.map((q, k) => q + y[k] * s)],
      lerp: [(o, i, p, q) => v.lerp(o, i, p, q, b, 1, Float64Array.of(t), 0), x.map((q, k) => q * (1 - t) + y[k] * t)],
    };
    for (const [name, [run, want]] of Object.entries(cases)) {
      const out = new Float64Array(n + 2).fill(7);
      run(out, 1, a, 3);
      close(out, [7, ...want, 7], 1e-15, `vec${n}.${name}`);
      inPlace(run, a.subarray(3), n, `vec${n}.${name}`);
    }
    const set = new Float64Array(n);
    v.set(set, 0, ...x);
    close(set, x, 0);
  }
});

test('dot, length, distance and normalize; zero stays zero', () => {
  for (const [n, v] of SIZES) {
    const a = randoms(n + 2), b = randoms(n + 1), x = [...a.subarray(2)], y = [...b.subarray(1)];
    close([v.dot(a, 2, b, 1)], [x.reduce((s, q, k) => s + q * y[k], 0)], 1e-15);
    close([v.length(a, 2)], [Math.hypot(...x)], 1e-15);
    close([v.distance(a, 2, b, 1)], [Math.hypot(...x.map((q, k) => q - y[k]))], 1e-15);
    const out = new Float64Array(n);
    v.normalize(out, 0, a, 2);
    close(out, x.map((q) => q / Math.hypot(...x)), 1e-15);
    inPlace((o, i, p, q) => v.normalize(o, i, p, q), a.subarray(2), n, 'normalize');
    v.normalize(out, 0, new Float64Array(n), 0);
    close(out, new Array(n).fill(0), 0);
  }
});

test('cross products are right-handed', () => {
  const axes = Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1), out = new Float64Array(3);
  vec3.cross(out, 0, axes, 0, axes, 3);
  close(out, [0, 0, 1], 0);
  assert.equal(vec2.cross(axes, 0, axes, 3), 1);
  assert.equal(vec2.cross(axes, 3, axes, 0), -1);
  const a = randoms(3), b = randoms(3);
  vec3.cross(out, 0, a, 0, b, 0);
  close(out, [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], 1e-15);
  inPlace((o, i, p, q) => vec3.cross(o, i, p, q, b, 0), a, 3, 'cross');
});
