// The port against the original C (tests/golden/dmath.json, written by tools/golden/dmath.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as dm from '../src/core/dmath.js';
import { FUNCTIONS, BLOCK, inputsFor, run } from './golden/dmath-inputs.js';

const golden = JSON.parse(readFileSync(new URL('golden/dmath.json', import.meta.url), 'utf8'));
const NAMES = Object.keys(FUNCTIONS);

function check(name, got) {
  const want = golden[name];
  assert.equal(got.inputs, want.inputs, `the inputs of ${name} changed: regenerate with node tools/golden/dmath.mjs`);
  assert.equal(got.count, want.count);
  const block = want.results.findIndex((h, i) => got.results[i] !== h);
  if (block >= 0) {
    const [a, b] = inputsFor(name);
    assert.fail(`${name} differs from the C for an input between ${block * BLOCK} (${a[block * BLOCK]}${b ? `, ${b[block * BLOCK]}` : ''}) and ${(block + 1) * BLOCK}`);
  }
}

for (const name of NAMES) {
  test(`${name} matches the original C bit for bit, in both forms`, () => {
    check(name, run(dm, name));
    check(name, run(dm, name, true));
  });
}

test('the At forms read their own slots and write only their own', () => {
  for (const name of NAMES) {
    const a = new Float64Array([NaN, NaN, NaN, 0.625, NaN]), b = new Float64Array([NaN, 2.5, NaN]), out = new Float64Array(4).fill(7);
    if (FUNCTIONS[name] === 1) dm[`${name}At`](out, 2, a, 3); else dm[`${name}At`](out, 2, a, 3, b, 1);
    const want = FUNCTIONS[name] === 1 ? dm[name](0.625) : dm[name](0.625, 2.5);
    assert.ok(Number.isFinite(want), name);
    assert.deepEqual([...out], [7, 7, want, 7], name);
  }
});

// ECMAScript fixes what these give at zeros, ones, infinities and NaN; code must not notice that it moved off Math.
test('the special cases are those of Math', () => {
  const special = [0, -0, 1, -1, Infinity, -Infinity, NaN];
  for (const name of NAMES) {
    for (const x of special) {
      for (const y of FUNCTIONS[name] === 1 ? [undefined] : special) {
        const args = y === undefined ? [x] : [x, y], got = dm[name](...args), want = Math[name](...args);
        const near = Number.isFinite(want) && want !== 0 && Math.abs(got - want) <= 4.5e-16 * Math.abs(want);
        assert.ok(Object.is(got, want) || near, `${name}(${args.map((v) => (Object.is(v, -0) ? '-0' : v))}) is ${got}, Math says ${want}`);
      }
    }
  }
});
