import test from 'node:test';
import assert from 'node:assert/strict';
import * as mat4 from '../src/core/mat4.js';
import { close, randoms, rand, unit, rows, columns, matMul, apply, eye4, rotation, move, stretch, quatOf, inPlace } from './linear.mjs';

const EYE = columns(eye4());
// A random transform as both a textbook matrix and the parts compose takes.
function parts(mirror = 1) {
  const t = randoms(3, -20, 20), axis = unit(3), angle = rand(-3.1, 3.1), s = randoms(3, 0.2, 3);
  s[0] *= mirror;
  return { t, s, axis, angle, r: quatOf([...axis], angle), m: matMul(move(...t), matMul(rotation(axis, angle), stretch(...s))) };
}
const composed = (p) => { const m = new Float64Array(16); mat4.compose(m, 0, p.t, 0, p.r, 0, p.s, 0); return m; };

test('mul is the matrix product, b applied first, also in place', () => {
  const a = randoms(17), b = randoms(18), out = new Float64Array(19);
  mat4.mul(out, 3, a, 1, b, 2);
  close(out.subarray(3), columns(matMul(rows(a, 1), rows(b, 2))), 1e-14);
  inPlace((o, i, p, q) => mat4.mul(o, i, p, q, b, 2), a.subarray(1), 16, 'mul a');
  inPlace((o, i, p, q) => mat4.mul(o, i, a, 1, p, q), b.subarray(2), 16, 'mul b');
  mat4.identity(out, 1);
  close(out.subarray(1, 17), EYE, 0);
});

test('compose is move times turn times scale, and transforms points and directions', () => {
  for (let n = 0; n < 50; n++) {
    const p = parts(), m = composed(p), v = randoms(4), out = new Float64Array(4);
    close(m, columns(p.m), 1e-12);
    mat4.transformPoint(out, 0, m, 0, v, 0);
    close(out.subarray(0, 3), apply(p.m, [...v.subarray(0, 3), 1]).slice(0, 3), 1e-12, 'point');
    mat4.transformDirection(out, 0, m, 0, v, 0);
    close(out.subarray(0, 3), apply(p.m, [...v.subarray(0, 3), 0]).slice(0, 3), 1e-12, 'direction');
    mat4.transformVec4(out, 0, m, 0, v, 0);
    close(out, apply(p.m, [...v]), 1e-12, 'vec4');
    inPlace((o, i, q, j) => mat4.transformPoint(o, i, m, 0, q, j), v, 3, 'point');
    inPlace((o, i, q, j) => mat4.transformDirection(o, i, m, 0, q, j), v, 3, 'direction');
    inPlace((o, i, q, j) => mat4.transformVec4(o, i, m, 0, q, j), v, 4, 'vec4');
    mat4.fromQuat(m, 0, p.r, 0);
    close(m, columns(rotation(p.axis, p.angle)), 1e-12, 'fromQuat');
  }
});

test('both inverses undo the matrix, and a singular one is refused', () => {
  const out = new Float64Array(16), product = new Float64Array(16);
  for (let n = 0; n < 50; n++) {
    const affine = composed(parts(n % 2 ? -1 : 1));
    affine[4] += 0.3;   // shear
    const general = randoms(16, -2, 2);
    for (const [name, inverse, m] of [['affine', mat4.invertAffine, affine], ['general', mat4.invert, affine], ['general', mat4.invert, general]]) {
      assert.equal(inverse(out, 0, m, 0), true);
      mat4.mul(product, 0, out, 0, m, 0);
      close(product, EYE, 1e-8, name);
      inPlace((o, i, q, j) => inverse(o, i, q, j), m, 16, name);
    }
  }
  const flat = columns(stretch(1, 0, 1));
  for (const inverse of [mat4.invert, mat4.invertAffine]) {
    out.fill(7);
    assert.equal(inverse(out, 0, flat, 0), false);
    close(out, new Array(16).fill(7), 0);
  }
});

test('decompose gives back parts that compose to the same matrix, mirrored ones too', () => {
  const t = new Float64Array(3), r = new Float64Array(4), s = new Float64Array(3), again = new Float64Array(16);
  for (let n = 0; n < 100; n++) {
    const p = parts(n % 2 ? -1 : 1), m = composed(p);
    assert.equal(mat4.decompose(t, 0, r, 0, s, 0, m, 0), true);
    mat4.compose(again, 0, t, 0, r, 0, s, 0);
    close(again, m, 1e-10);
    close(t, p.t, 0);
    close(s, p.s, 1e-10);
  }
  assert.equal(mat4.decompose(t, 0, r, 0, s, 0, columns(stretch(0, 1, 1)), 0), false);
});

test('lookAt puts the eye at the origin and the target straight ahead along -Z', () => {
  const view = new Float64Array(16), out = new Float64Array(3);
  const at = (p) => { mat4.transformPoint(out, 0, view, 0, Float64Array.from(p), 0); return out; };
  const check = (eye, target, up) => {
    mat4.lookAt(view, 0, Float64Array.from(eye), 0, Float64Array.from(target), 0, Float64Array.from(up), 0);
    close(at(eye), [0, 0, 0], 1e-9);
    const far = Math.hypot(...eye.map((v, i) => v - target[i]));
    close(at(target), [0, 0, -far], 1e-9);
    // A rotation, not a mirror: orthonormal with determinant 1.
    const m = rows(view);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) close([m[a][0] * m[b][0] + m[a][1] * m[b][1] + m[a][2] * m[b][2]], [+(a === b)], 1e-9);
    const [a, b, c] = [0, 1, 2].map((i) => m[i]);
    close([a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])], [1], 1e-9);
  };
  for (let n = 0; n < 30; n++) {
    const eye = [...randoms(3, -9, 9)], target = [...randoms(3, -9, 9)];
    check(eye, target, [0, 1, 0]);
    assert.ok(at(eye.map((v, i) => v + (i === 1)))[1] > 0, 'up is up');
  }
  check([0, 5, 0], [0, 0, 0], [0, 1, 0]);   // straight down
  check([0, 0, 0], [0, 0, 5], [0, 0, 1]);   // along an up that is z
  check([3, 0, 0], [0, 0, 0], [1, 0, 0]);
  mat4.lookAt(view, 0, Float64Array.of(1, 2, 3), 0, Float64Array.of(1, 2, 3), 0, Float64Array.of(0, 1, 0), 0);
  close(at([1, 2, 2]), [0, 0, -1], 1e-12);
});

test('projections are reversed: depth 1 at the near plane, falling with distance', () => {
  const m = new Float64Array(16), out = new Float64Array(4);
  const ndc = (x, y, z) => { mat4.transformVec4(out, 0, m, 0, Float64Array.of(x, y, z, 1), 0); return [out[0] / out[3], out[1] / out[3], out[2] / out[3]]; };
  const fov = 1.1, aspect = 1.6, near = 0.5, h = Math.tan(fov / 2) * near;
  for (const [project, end] of [[mat4.perspective, 0], [mat4.perspectiveGL, -1]]) {
    project(m, 0, Float64Array.of(fov, aspect, near), 0);
    close(ndc(h * aspect, h, -near), [1, 1, 1], 1e-12, 'near corner');
    close(ndc(-h * aspect * 8, -h * 8, -near * 8).slice(0, 2), [-1, -1], 1e-12, 'same ray');
    close([ndc(0, 0, -1e12)[2]], [end], 1e-9, 'far');
    assert.ok(ndc(0, 0, -10)[2] > ndc(0, 0, -11)[2]);
  }
  mat4.ortho(m, 0, Float64Array.of(-2, 6, 1, 5, 3, 13), 0);
  close(ndc(-2, 1, -3), [-1, -1, 1], 1e-12);
  close(ndc(6, 5, -13), [1, 1, 0], 1e-12);
});
