// XXH32 (https://github.com/Cyan4973/xxHash, specification in doc/xxhash_spec.md) and the positional hashes pcg3d and
// pcg4d (Jarzynski and Olano, "Hash Functions for GPU Rendering", JCGT 9(3) 2020), integer math that a shader can repeat.
// Checked against the reference C (tools/golden/rng.mjs). Every result is an unsigned 32-bit integer; hot paths read it
// from a Uint32Array, because a returned value above 2^30 allocates (plan.md section 4).

const P1 = 0x9E3779B1 | 0, P2 = 0x85EBCA77 | 0, P3 = 0xC2B2AE3D | 0, P4 = 0x27D4EB2F, P5 = 0x165667B1;

// Words of a streaming state.
const V1 = 0, V2 = 1, V3 = 2, V4 = 3, BYTES = 4, LONG = 5, HELD = 6, BUF = 7;
export const HASH_STATE_WORDS = 11;

function round(acc, word) {
  const a = (acc + Math.imul(word, P2)) | 0;
  return Math.imul((a << 13) | (a >>> 19), P1);
}
function mixWord(h, word) {
  const a = (h + Math.imul(word, P3)) | 0;
  return Math.imul((a << 17) | (a >>> 15), P4);
}
function avalanche(h) {
  h ^= h >>> 15;
  h = Math.imul(h, P2);
  h ^= h >>> 13;
  h = Math.imul(h, P3);
  return h ^ (h >>> 16);
}

// Streaming over whole words: hashReset, any number of hashWords, then hashDigestInto (which leaves the state usable).
export function hashReset(state, seed) {
  state[V1] = (seed + P1 + P2) | 0;
  state[V2] = (seed + P2) | 0;
  state[V3] = seed | 0;
  state[V4] = (seed - P1) | 0;
  state[BYTES] = 0;
  state[LONG] = 0;
  state[HELD] = 0;
}

// words is a Uint32Array or Int32Array; hashes words[from .. from + count) as little-endian bytes.
export function hashWords(state, words, from, count) {
  state[BYTES] = (state[BYTES] + Math.imul(count, 4)) | 0;
  let held = state[HELD];
  for (let i = from, end = from + count; i < end; i++) {
    state[BUF + held] = words[i];
    if (++held === 4) {
      // round() written out: words above 2^30 passed to a function that is not inlined would be boxed.
      for (let k = 0; k < 4; k++) {
        const a = (state[V1 + k] + Math.imul(state[BUF + k], P2)) | 0;
        state[V1 + k] = Math.imul((a << 13) | (a >>> 19), P1);
      }
      state[LONG] = 1;
      held = 0;
    }
  }
  state[HELD] = held;
}

export function hashDigestInto(out, o, state) {
  // Before the first full stripe V3 still holds the seed.
  let h = (state[V3] + P5) | 0;
  if (state[LONG]) {
    const a = state[V1], b = state[V2], c = state[V3], d = state[V4];
    h = (((a << 1) | (a >>> 31)) + ((b << 7) | (b >>> 25)) + ((c << 12) | (c >>> 20)) + ((d << 18) | (d >>> 14))) | 0;
  }
  h = (h + state[BYTES]) | 0;
  for (let i = 0, held = state[HELD]; i < held; i++) {
    const a = (h + Math.imul(state[BUF + i], P3)) | 0;
    h = Math.imul((a << 17) | (a >>> 15), P4);
  }
  h ^= h >>> 15;
  h = Math.imul(h, P2);
  h ^= h >>> 13;
  h = Math.imul(h, P3);
  out[o] = h ^ (h >>> 16);
}

const byteWord = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);

// One-shot over bytes of any length, for names and files. Cold code.
export function xxh32(bytes, seed = 0) {
  const n = bytes.length;
  let i = 0, h;
  if (n >= 16) {
    let a = (seed + P1 + P2) | 0, b = (seed + P2) | 0, c = seed | 0, d = (seed - P1) | 0;
    for (; i + 16 <= n; i += 16) {
      a = round(a, byteWord(bytes, i));
      b = round(b, byteWord(bytes, i + 4));
      c = round(c, byteWord(bytes, i + 8));
      d = round(d, byteWord(bytes, i + 12));
    }
    h = (((a << 1) | (a >>> 31)) + ((b << 7) | (b >>> 25)) + ((c << 12) | (c >>> 20)) + ((d << 18) | (d >>> 14))) | 0;
  } else h = (seed + P5) | 0;
  h = (h + n) | 0;
  for (; i + 4 <= n; i += 4) h = mixWord(h, byteWord(bytes, i));
  for (; i < n; i++) {
    const a = (h + Math.imul(bytes[i], P5)) | 0;
    h = Math.imul((a << 11) | (a >>> 21), P1);
  }
  return avalanche(h) >>> 0;
}

// out[o..o+2] = pcg3d(src[s..s+2]). out and src are Uint32Array or Int32Array and may be the same.
export function pcg3d(out, o, src, s) {
  let x = (Math.imul(src[s], 1664525) + 1013904223) | 0;
  let y = (Math.imul(src[s + 1], 1664525) + 1013904223) | 0;
  let z = (Math.imul(src[s + 2], 1664525) + 1013904223) | 0;
  x = (x + Math.imul(y, z)) | 0; y = (y + Math.imul(z, x)) | 0; z = (z + Math.imul(x, y)) | 0;
  x ^= x >>> 16; y ^= y >>> 16; z ^= z >>> 16;
  x = (x + Math.imul(y, z)) | 0; y = (y + Math.imul(z, x)) | 0; z = (z + Math.imul(x, y)) | 0;
  out[o] = x; out[o + 1] = y; out[o + 2] = z;
}

export function pcg4d(out, o, src, s) {
  let x = (Math.imul(src[s], 1664525) + 1013904223) | 0;
  let y = (Math.imul(src[s + 1], 1664525) + 1013904223) | 0;
  let z = (Math.imul(src[s + 2], 1664525) + 1013904223) | 0;
  let w = (Math.imul(src[s + 3], 1664525) + 1013904223) | 0;
  x = (x + Math.imul(y, w)) | 0; y = (y + Math.imul(z, x)) | 0; z = (z + Math.imul(x, y)) | 0; w = (w + Math.imul(y, z)) | 0;
  x ^= x >>> 16; y ^= y >>> 16; z ^= z >>> 16; w ^= w >>> 16;
  x = (x + Math.imul(y, w)) | 0; y = (y + Math.imul(z, x)) | 0; z = (z + Math.imul(x, y)) | 0; w = (w + Math.imul(y, z)) | 0;
  out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = w;
}

// Positional hashes for scatter: the same seed and cell give the same number, whatever was asked before.
// hashN takes a seed and N coordinates and writes one word to out[o]. Negative coordinates are fine.
const P = new Uint32Array(4);
export function hash2At(out, o, seed, x, y) {
  P[0] = x; P[1] = y; P[2] = seed;
  pcg3d(P, 0, P, 0);
  out[o] = P[0];
}
export function hash3At(out, o, seed, x, y, z) {
  P[0] = x; P[1] = y; P[2] = z; P[3] = seed;
  pcg4d(P, 0, P, 0);
  out[o] = P[0];
}
// Five numbers into a four-wide hash: the fourth coordinate and the seed are mixed first.
export function hash4At(out, o, seed, x, y, z, w) {
  P[0] = w; P[1] = seed; P[2] = 0x5eed;
  pcg3d(P, 0, P, 0);
  P[3] = P[0]; P[0] = x; P[1] = y; P[2] = z;
  pcg4d(P, 0, P, 0);
  out[o] = P[0];
}
