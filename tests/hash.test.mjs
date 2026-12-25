// XXH32 and the positional hashes against the reference C (tests/golden/rng.json, written by tools/golden/rng.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { xxh32, hashReset, hashWords, hashDigestInto, HASH_STATE_WORDS, pcg3d, pcg4d, hash2At, hash3At, hash4At } from '../src/core/hash.js';

const golden = JSON.parse(readFileSync(new URL('golden/rng.json', import.meta.url), 'utf8'));
const bytes = Uint8Array.from({ length: 200 }, (_, i) => i * 151 + 43);

test('xxh32 matches the reference for every length up to 200 bytes', () => {
  for (const { seed, byLength } of golden.xxh32) {
    byLength.forEach((want, n) => assert.equal(xxh32(bytes.subarray(0, n), seed), want, `seed ${seed}, ${n} bytes`));
  }
});

test('hashing words in pieces gives the one-shot hash', () => {
  const words = new Uint32Array(bytes.slice().buffer), state = new Uint32Array(HASH_STATE_WORDS), out = new Uint32Array(3);
  for (const { seed, byLength } of golden.xxh32) {
    for (const piece of [1, 2, 3, 5, 7, 50]) {
      hashReset(state, seed);
      for (let at = 0; at < 50; at += piece) {
        const count = Math.min(piece, 50 - at);
        hashWords(state, words, at, count);
        hashDigestInto(out, 1, state);
        assert.equal(out[1], byLength[(at + count) * 4], `seed ${seed}, ${at + count} words in pieces of ${piece}`);
      }
    }
    hashReset(state, seed);
    hashDigestInto(out, 1, state);
    assert.equal(out[1], byLength[0]);
  }
});

test('pcg3d and pcg4d match the published code, also in place', () => {
  for (const { in: p, pcg3d: three, pcg4d: four } of golden.pcg) {
    const src = Uint32Array.from([9, ...p]), out = new Uint32Array(6).fill(7);
    pcg3d(out, 1, src, 1);
    assert.deepEqual([...out], [7, ...three, 7, 7]);
    pcg4d(out, 1, src, 1);
    assert.deepEqual([...out], [7, ...four, 7]);
    pcg4d(src, 1, src, 1);
    assert.deepEqual([...src], [9, ...four]);
  }
});

test('a positional hash depends on the seed and every coordinate, and on nothing else', () => {
  const out = new Uint32Array(1);
  for (const [fn, arity] of [[hash2At, 3], [hash3At, 4], [hash4At, 5]]) {
    const at = (args) => { fn(out, 0, ...args); return out[0]; };
    const base = [11, -3, 40, 0, 2].slice(0, arity), first = at(base);
    const seen = new Set([first]);
    for (let i = 0; i < arity; i++) {
      for (let d = 1; d <= 50; d++) seen.add(at(base.map((v, k) => (k === i ? v + d : v))));
    }
    assert.equal(seen.size, 1 + arity * 50, `${fn.name} ignores an argument`);
    assert.equal(at(base), first);
  }
  // The stated construction, so that a shader can repeat it.
  hash2At(out, 0, 5, 1, 2);
  const v = Uint32Array.from([1, 2, 5]);
  pcg3d(v, 0, v, 0);
  assert.equal(out[0], v[0]);
});
