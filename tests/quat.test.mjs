import test from 'node:test';
import assert from 'node:assert/strict';
import * as quat from '../src/core/quat.js';
import { close, randoms, rand, unit, columns, matMul, apply, eye4, rotation, quatOf, inPlace } from './linear.mjs';

const q4 = () => new Float64Array(4);
// Through the textbook: the matrix of a unit quaternion.
const matrix = ([x, y, z, w]) => {
  const s = Math.hypot(x, y, z);
  return s < 1e-12 ? eye4() : rotation([x / s, y / s, z / s], 2 * Math.atan2(s, w));
};
const random = () => { const axis = unit(3), angle = rand(-3.1, 3.1); return { axis, angle, q: quatOf([...axis], angle) }; };
test('mul applies the right-hand rotation first, and rotate agrees with the matrix', () => {
  for (let n = 0; n < 100; n++) {
    const a = random().q, b = random().q, v = randoms(3, -5, 5), out = q4(), turned = new Float64Array(3);
    quat.mul(out, 0, a, 0, b, 0);
    close(matrix(out).flat(), matMul(matrix(a), matrix(b)).flat(), 1e-9);
    inPlace((o, i, p, j) => quat.mul(o, i, p, j, b, 0), a, 4, 'mul a');
    inPlace((o, i, p, j) => quat.mul(o, i, a, 0, p, j), b, 4, 'mul b');
    quat.rotate(turned, 0, a, 0, v, 0);
    close(turned, apply(matrix(a), [...v, 0]).slice(0, 3), 1e-9);
    inPlace((o, i, p, j) => quat.rotate(o, i, a, 0, p, j), v, 3, 'rotate');
  }
});

test('axis and angle, and Euler angles in all six orders', () => {
  const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], out = q4();
  for (let n = 0; n < 40; n++) {
    const { axis, angle } = random();
    quat.fromAxisAngle(out, 0, axis, 0, Float64Array.of(9, angle), 1);
    close(matrix(out).flat(), rotation(axis, angle).flat(), 1e-9);
    const e = randoms(4, -3, 3);
    for (const order of ['XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX']) {
      quat.fromEuler(out, 0, e, 1, order);
      const want = [...order].map((c) => { const i = 'XYZ'.indexOf(c); return rotation(axes[i], e[1 + i]); }).reduce(matMul);
      close(matrix(out).flat(), want.flat(), 1e-9, order);
    }
  }
  assert.throws(() => quat.fromEuler(out, 0, out, 0, 'XXY'), /unknown Euler order/);
});

test('fromMat4 recovers the rotation, half turns included', () => {
  const out = q4(), cases = [];
  for (let n = 0; n < 200; n++) cases.push(random().q);
  for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.8, 0.6, 0], [0, 0.6, 0.8], [0.6, 0, 0.8]]) {
    for (const angle of [Math.PI, Math.PI - 1e-7, 3, 0]) cases.push(quatOf(axis, angle));
  }
  for (const q of cases) {
    quat.fromMat4(out, 0, columns(matrix(q)), 0);
    close([Math.abs(quat.dot(out, 0, q, 0))], [1], 1e-9, `${q}`);
  }
});

test('invert, conjugate and normalize', () => {
  const q = randoms(4, -3, 3), out = q4(), product = q4();
  quat.invert(out, 0, q, 0);
  quat.mul(product, 0, out, 0, q, 0);
  close(product, [0, 0, 0, 1], 1e-12);
  inPlace((o, i, p, j) => quat.invert(o, i, p, j), q, 4, 'invert');
  quat.normalize(out, 0, q, 0);
  close(out, q.map((v) => v / Math.hypot(...q)), 1e-15);
  quat.conjugate(product, 0, out, 0);
  quat.mul(product, 0, product, 0, out, 0);
  close(product, [0, 0, 0, 1], 1e-12);
  quat.normalize(out, 0, q4(), 0);
  close(out, [0, 0, 0, 1], 0);
  quat.copy(out, 0, q, 0);
  close(out, q, 0);
});

test('slerp and nlerp go the short way from one end to the other', () => {
  const out = q4(), t = new Float64Array(2), at = (u) => { t[1] = u; return t; };
  for (let n = 0; n < 60; n++) {
    const a = random().q, axis = unit(3), angle = rand(0.1, 3), turn = quatOf([...axis], angle), b = q4();
    quat.mul(b, 0, turn, 0, a, 0);
    if (n % 2) b.forEach((v, i) => { b[i] = -v; });
    for (const u of [0, 0.25, 0.5, 1]) {
      quat.slerp(out, 0, a, 0, b, 0, at(u), 1);
      // Constant speed: a fraction of the way is that fraction of the angle.
      close(matrix(out).flat(), matMul(rotation(axis, angle * u), matrix(a)).flat(), 1e-8, `slerp ${u}`);
      close([Math.hypot(...out)], [1], 1e-9);
      inPlace((o, i, p, j) => quat.slerp(o, i, p, j, b, 0, t, 1), a, 4, 'slerp');
      quat.nlerp(out, 0, a, 0, b, 0, t, 1);
      close([Math.hypot(...out)], [1], 1e-12);
      if (u !== 0.25) close(matrix(out).flat(), matMul(rotation(axis, angle * u), matrix(a)).flat(), 1e-8, `nlerp ${u}`);
    }
  }
  const a = random().q;
  quat.slerp(out, 0, a, 0, a, 0, at(0.3), 1);
  close(out, a, 1e-12);
});

test('integrate turns by the angular velocity about world axes', () => {
  const out = q4(), dt = new Float64Array(1);
  for (const speed of [0, 1e-6, 0.01, 2, 9]) {
    const start = random().q, axis = unit(3), w = axis.map((v) => v * speed);
    dt[0] = 0.25;
    quat.integrate(out, 0, start, 0, w, 0, dt, 0);
    close(matrix(out).flat(), matMul(rotation(axis, speed * 0.25), matrix(start)).flat(), 1e-12, `speed ${speed}`);
    inPlace((o, i, p, j) => quat.integrate(o, i, p, j, w, 0, dt, 0), start, 4, 'integrate');
    const many = Float64Array.from(start);
    dt[0] = 1 / 60;
    for (let i = 0; i < 600; i++) quat.integrate(many, 0, many, 0, w, 0, dt, 0);
    close(matrix(many).flat(), matMul(rotation(axis, speed * 10), matrix(start)).flat(), 1e-9, `600 steps at ${speed}`);
  }
});

test('shortestArc turns one direction onto the other, opposite ones too', () => {
  const out = q4(), turned = new Float64Array(3);
  const pairs = [];
  for (let n = 0; n < 60; n++) pairs.push([unit(3), unit(3)]);
  for (const a of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [...unit(3)]]) pairs.push([a, a.map((v) => -v)], [a, a]);
  for (const [a, b] of pairs) {
    quat.shortestArc(out, 0, a, 0, b, 0);
    close([Math.hypot(...out)], [1], 1e-12);
    quat.rotate(turned, 0, out, 0, a, 0);
    close(turned, b, 1e-7);
    // Smallest: the angle of the turn is the angle between the two.
    close([Math.abs(out[3])], [Math.sqrt((1 + Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) / 2)], 1e-7);
  }
});
