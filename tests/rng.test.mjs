// The random streams: xoshiro128** against its authors' code, and what the game asks of a stream.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Rng, createStreams } from '../src/core/rng.js';
import { xxh32 } from '../src/core/hash.js';

const golden = JSON.parse(readFileSync(new URL('golden/rng.json', import.meta.url), 'utf8'));
const draw = (rng, n) => Array.from({ length: n }, () => rng.u32());

test('the generator is xoshiro128** as published', () => {
  for (const { state, first, at100000 } of golden.xoshiro) {
    const rng = new Rng('x', 0);
    rng.state.set(state);
    assert.deepEqual(draw(rng, 48), first);
    const out = new Uint32Array(2);
    for (let i = 48; i < 100000; i++) rng.u32Into(out, 1);
    assert.equal(out[1], at100000);
    assert.equal(out[0], 0);
  }
});

test('a stream is seeded from its name and the seed', () => {
  const rng = new Rng('wander', 12);
  assert.deepEqual([...rng.state], [0, 1, 2, 3].map((k) => xxh32(Buffer.from('wander'), 12 ^ k)));
  assert.deepEqual(draw(new Rng('wander', 12), 4), draw(rng, 4));
  assert.notDeepEqual(draw(new Rng('wander', 13), 4), draw(new Rng('wander', 12), 4));
  assert.throws(() => new Rng('wandér', 1), /ASCII/);
});

test('drawing from one stream never shifts another', () => {
  const quiet = createStreams(7), busy = createStreams(7);
  const want = draw(quiet.stream('weather'), 8);
  draw(busy.stream('battle'), 100);
  busy.stream('battle').fork('crit').u32();
  assert.deepEqual(draw(busy.stream('weather'), 8), want);
  assert.equal(busy.stream('weather'), busy.stream('weather'));
  assert.notDeepEqual(draw(createStreams(7).stream('battle'), 8), want);
  assert.deepEqual(busy.names(), ['battle', 'battle/crit', 'weather']);
  // A simulation's fork is kept and goes on: the state walk must be able to find it.
  assert.equal(busy.stream('battle').fork('crit'), busy.stream('battle').fork('crit'));
  assert.equal(busy.stream('battle').fork('crit').fork('deep'), busy.stream('battle/crit').fork('deep'));
  assert.throws(() => busy.stream('a/b'), /names a fork/);
});

test('a fork depends on the names and the seed, not on what was drawn', () => {
  const a = new Rng('ai', 3), b = new Rng('ai', 3);
  draw(b, 17);
  assert.deepEqual(draw(a.fork('herd'), 6), draw(b.fork('herd'), 6));
  assert.notDeepEqual(draw(a.fork('herd'), 6), draw(a.fork('lone'), 6));
  assert.throws(() => a.fork('x/y'), /may not contain/);
});

test('intBelow is unbiased, even where a plain remainder is not', () => {
  const rng = new Rng('bias', 1);
  // With n = 3 * 2^30 a plain remainder lands below 2^30 half the time instead of a third.
  let low = 0;
  for (let i = 0; i < 30000; i++) {
    const v = rng.intBelow(3 * 2 ** 30);
    assert.ok(v >= 0 && v < 3 * 2 ** 30);
    if (v < 2 ** 30) low++;
  }
  assert.ok(Math.abs(low / 30000 - 1 / 3) < 0.012, `${low / 30000}`);
  // Chi-square over 10 cells: 27.9 is the 0.1% point for 9 degrees of freedom.
  const cells = new Array(10).fill(0);
  for (let i = 0; i < 100000; i++) cells[rng.intBelow(10)]++;
  const chi = cells.reduce((s, c) => s + (c - 10000) ** 2 / 10000, 0);
  assert.ok(chi < 27.9, `chi-square ${chi}`);
  assert.equal(rng.intBelow(1), 0);
  for (const bad of [0, -1, 1.5, NaN, 2 ** 32 + 1]) assert.throws(() => rng.intBelow(bad), /whole number/);
});

test('unit values use 53 bits, stay below 1, and fill and range follow them', () => {
  const a = new Rng('u', 5), b = new Rng('u', 5), words = new Rng('u', 5), out = new Float64Array(2002);
  a.fill(out, 1, 2000);
  assert.equal(out[0], 0);
  assert.equal(out[2001], 0);
  for (let i = 1; i <= 2000; i++) {
    const want = Number((BigInt(words.u32() >>> 5) << 26n) | BigInt(words.u32() >>> 6)) / 2 ** 53;
    assert.equal(out[i], want);
  }
  const bounds = Float64Array.from([0, -4, 10]), r = new Float64Array(2);
  b.rangeInto(r, 1, bounds, 1);
  assert.equal(r[1], -4 + 14 * out[1]);
  // The largest word pair must still be below one.
  const top = new Rng('u', 5);
  top.step = () => { top.word[0] = 0xffffffff; };
  top.unitInto(r, 0);
  assert.equal(r[0], 1 - 2 ** -53);
});

test('gaussian values have mean 0, deviation 1 and the normal share within one deviation', () => {
  const rng = new Rng('g', 9), out = new Float64Array(1);
  let sum = 0, squares = 0, near = 0;
  const n = 200000;
  for (let i = 0; i < n; i++) {
    rng.gaussianInto(out, 0);
    sum += out[0];
    squares += out[0] * out[0];
    if (Math.abs(out[0]) < 1) near++;
  }
  assert.ok(Math.abs(sum / n) < 0.01, `mean ${sum / n}`);
  assert.ok(Math.abs(squares / n - 1) < 0.015, `variance ${squares / n}`);
  assert.ok(Math.abs(near / n - 0.6827) < 0.005, `within one ${near / n}`);
});

test('shuffle reorders only its range, and every order turns up equally', () => {
  const rng = new Rng('s', 2), seen = new Map();
  for (let i = 0; i < 6000; i++) {
    const a = Int32Array.from([9, 0, 1, 2, 9]);
    rng.shuffle(a, 1, 3);
    assert.equal(a[0] + a[4], 18);
    assert.deepEqual([...a.slice(1, 4)].sort(), [0, 1, 2]);
    const key = a.join('');
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  assert.equal(seen.size, 6);
  for (const count of seen.values()) assert.ok(Math.abs(count - 1000) < 150, `${[...seen]}`);
  const all = [1, 2, 3, 4, 5, 6, 7, 8];
  rng.shuffle(all);
  assert.notDeepEqual(all, [1, 2, 3, 4, 5, 6, 7, 8]);
});
