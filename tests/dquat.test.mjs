import test from 'node:test';
import assert from 'node:assert/strict';
import * as dquat from '../src/core/dquat.js';
import { close, randoms, rand, unit, rows, columns, matMul, apply, rotation, move, quatOf, inPlace } from './linear.mjs';

// A pose as a textbook matrix and as a dual quaternion.
function pose(axis = unit(3), angle = rand(-3, 3), t = randoms(3, -10, 10)) {
  const d = new Float64Array(8);
  dquat.fromRotationTranslation(d, 0, quatOf([...axis], angle), 0, t, 0);
  return { d, t, m: matMul(move(...t), rotation(axis, angle)) };
}
const matrixOf = (d, at = 0) => { const m = new Float64Array(16); dquat.toMat4(m, 0, d, at); return rows(m); };

test('a dual quaternion turns, then moves, like its matrix', () => {
  for (let n = 0; n < 100; n++) {
    const { d, t, m } = pose(), p = randoms(3, -5, 5), out = new Float64Array(3);
    dquat.transformPoint(out, 0, d, 0, p, 0);
    close(out, apply(m, [...p, 1]).slice(0, 3), 1e-9, 'point');
    inPlace((o, i, q, j) => dquat.transformPoint(o, i, d, 0, q, j), p, 3, 'point');
    dquat.translation(out, 0, d, 0);
    close(out, t, 1e-9, 'translation');
    close(columns(matrixOf(d)), columns(m), 1e-9, 'matrix');
    inPlace((o, i, q, j) => dquat.toMat4(o, i, q, j), d, 16, 'toMat4');
  }
  const d = new Float64Array(8);
  dquat.identity(d, 0);
  close(d, [0, 0, 0, 1, 0, 0, 0, 0], 0);
});

test('mul composes poses, the right-hand one first', () => {
  for (let n = 0; n < 60; n++) {
    const a = pose(), b = pose(), out = new Float64Array(8);
    dquat.mul(out, 0, a.d, 0, b.d, 0);
    close(columns(matrixOf(out)), columns(matMul(a.m, b.m)), 1e-9);
    inPlace((o, i, q, j) => dquat.mul(o, i, q, j, b.d, 0), a.d, 8, 'mul a');
    inPlace((o, i, q, j) => dquat.mul(o, i, a.d, 0, q, j), b.d, 8, 'mul b');
  }
});

test('normalize restores a unit real part and a dual part at right angles to it', () => {
  const { d, m } = pose(), bent = d.map((v, i) => 3 * v + (i >= 4 ? 0.2 * d[i - 4] : 0)), out = new Float64Array(8);
  dquat.normalize(out, 0, bent, 0);
  close(columns(matrixOf(out)), columns(m), 1e-9);
  close([Math.hypot(...out.subarray(0, 4)), out[0] * out[4] + out[1] * out[5] + out[2] * out[6] + out[3] * out[7]], [1, 0], 1e-12);
  inPlace((o, i, q, j) => dquat.normalize(o, i, q, j), bent, 8, 'normalize');
  dquat.normalize(out, 0, new Float64Array(8), 0);
  close(out, [0, 0, 0, 1, 0, 0, 0, 0], 0);
});

test('blend weighs poses, whatever the sign they are stored with', () => {
  const axis = unit(3), t = randoms(3), still = pose(axis, 0.2, t), turned = pose(axis, 1.4, t), quats = new Float64Array(25);
  quats.set(still.d, 1);
  quats.set(turned.d.map((v) => -v), 9);   // the same pose, stored negated
  quats.set(pose().d, 17);
  const offsets = Int32Array.of(17, 1, 9), weights = Float64Array.of(9, 0.5, 0.5), out = new Float64Array(8);
  dquat.blend(out, 0, quats, offsets, 1, weights, 1, 2);
  // Halfway between two turns about one axis through one place is the middle turn.
  close(columns(matrixOf(out)), columns(pose(axis, 0.8, t).m), 1e-9, 'halfway');
  dquat.blend(out, 0, quats, offsets, 1, Float64Array.of(1, 0), 0, 2);
  close(columns(matrixOf(out)), columns(still.m), 1e-9, 'all weight on one');
  dquat.blend(out, 0, quats, offsets, 0, Float64Array.of(2, 0, 0), 0, 3);
  close(columns(matrixOf(out)), columns(matrixOf(quats, 17)), 1e-9, 'weights need not sum to one');
});
