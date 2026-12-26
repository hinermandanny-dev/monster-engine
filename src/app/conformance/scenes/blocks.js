// Compressed 4x4 blocks made here, of one colour or two, with what each texel of them is. No encoder: each uses the simplest
// mode of its format, chosen so that the decoded values follow from the format's definition exactly.

// Which of the two a texel is: an F, so that a block read sideways or upside down shows. ETC2 colour takes halves.
const F = (x, y) => (x === 0 || y === 0 && x < 3 || y === 2 && x < 2 ? 1 : 0);
const clamp = (v, max = 255) => Math.max(0, Math.min(max, v));

// A writer of bits, least significant first, as BC and ASTC number them.
function bits(size) {
  const bytes = new Uint8Array(size);
  let at = 0;
  return { bytes, put(value, n) { for (let i = 0; i < n; i++, at++) bytes[at >> 3] |= ((value >> i) & 1) << (at & 7); } };
}
const each = (f) => { for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) f(x, y); };

// BC1's colour half: two 565 colours and two bits a texel. Index 0 is the first colour, 1 the second.
const expand = (c) => [(c >> 11 << 3) | (c >> 13), (((c >> 5) & 63) << 2) | (((c >> 5) & 63) >> 4), ((c & 31) << 3) | ((c & 31) >> 2)];
function bc1(a, b) {
  const out = bits(8), swap = a < b;   // the larger first is the four colour mode
  out.put(swap ? b : a, 16);
  out.put(swap ? a : b, 16);
  each((x, y) => out.put(a === b ? 0 : F(x, y) ^ (swap ? 1 : 0), 2));
  return { bytes: out.bytes, texel: (x, y) => expand(F(x, y) ? b : a) };
}
// BC4: two values and three bits a texel, 0 the first and 1 the second.
function bc4(a, b) {
  const out = bits(8);
  out.put(a, 8);
  out.put(b, 8);
  each((x, y) => out.put(F(x, y), 3));
  return { bytes: out.bytes, texel: (x, y) => (F(x, y) ? b : a) };
}
const join = (first, second) => Uint8Array.of(...first, ...second);

// EAC: a base, a multiplier, the first table and three bits a texel, big-endian, column after column.
function eac(base, multiplier, a, b) {
  let indices = 0n;
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) indices = (indices << 3n) | BigInt(F(x, y) ? b : a);
  const bytes = Uint8Array.of(base, multiplier << 4, ...[40n, 32n, 24n, 16n, 8n, 0n].map((s) => Number((indices >> s) & 255n)));
  const TABLE = [-3, -6, -9, -15, 2, 5, 8, 14];
  return { bytes, index: (x, y) => TABLE[F(x, y) ? b : a] };
}
const eac8 = (base) => { const e = eac(base, 4, 0, 7); return { bytes: e.bytes, texel: (x, y) => clamp(base + e.index(x, y) * 4) }; };
// The 11 bit form, as a byte of the picture.
const eac11 = (base) => { const e = eac(base, 4, 0, 7); return { bytes: e.bytes, texel: (x, y) => clamp(base * 8 + 4 + e.index(x, y) * 32, 2047) * 255 / 2047 }; };

// ETC2 in its individual mode: a 4 bit colour for the top half and one for the bottom, each texel 2 brighter.
function etc2(top, bottom) {
  const bytes = Uint8Array.of((top[0] << 4) | bottom[0], (top[1] << 4) | bottom[1], (top[2] << 4) | bottom[2], 1, 0, 0, 0, 0);
  return { bytes, texel: (x, y) => (y < 2 ? top : bottom).map((n) => clamp(n * 17 + 2)) };
}

// BC7 mode 6: two RGBA endpoints of 7 bits and a shared low bit each, four bits a texel. Every channel here is odd.
function bc7(a, b) {
  const out = bits(16), swap = F(0, 0) === 1;   // the first texel's index has its top bit left out, so it is endpoint 0
  const [e0, e1] = swap ? [b, a] : [a, b];
  out.put(0x40, 7);
  for (let c = 0; c < 4; c++) { out.put(e0[c] >> 1, 7); out.put(e1[c] >> 1, 7); }
  out.put(1, 1);
  out.put(1, 1);
  each((x, y) => out.put(F(x, y) === (swap ? 1 : 0) ? 0 : 15, x || y ? 4 : 3));
  return { bytes: out.bytes, texel: (x, y) => (F(x, y) ? b : a) };
}

// ASTC: one colour is a void extent block; two are one partition, RGB endpoints of 8 bits and a 4x4 grid of two bit weights
// (one bit would be under the 24 weight bits a block must have), written from the top of the block downwards.
function astc(a, b) {
  if (a.join() === b.join()) {
    const bytes = Uint8Array.of(0xfc, 0xfd, 255, 255, 255, 255, 255, 255, ...a.flatMap((v) => [v, v]));
    return { bytes, texel: () => a };
  }
  const sum = (c) => c[0] + c[1] + c[2], swap = sum(b) < sum(a);   // the second endpoint is the brighter, or colours are bent
  const [e0, e1] = swap ? [b, a] : [a, b];
  const out = bits(16);
  out.put(0x42, 11);
  out.put(0, 2);
  out.put(8, 4);
  for (let c = 0; c < 3; c++) { out.put(e0[c], 8); out.put(e1[c], 8); }
  each((x, y) => {
    if (F(x, y) === (swap ? 1 : 0)) return;
    for (let at = 127 - 2 * (y * 4 + x), i = 0; i < 2; i++, at--) out.bytes[at >> 3] |= 1 << (at & 7);
  });
  return { bytes: out.bytes, texel: (x, y) => (F(x, y) ? b : a) };
}

// Block number k of a format (without -srgb): -> { bytes, texel(x, y): [r, g, b, a] as stored, before any sRGB decode }.
export function block(format, k) {
  const pick = (list, i = k) => list[i % list.length];
  // 565: red, green, blue, white, a middle grey.
  const C565 = [0xf800, 0x07e0, 0x001f, 0xffff, 0x8410];
  const rgb565 = [pick(C565), pick(C565, k % 4 === 3 ? k : k + 2)];   // block 3 is of one colour
  const RGBA = [[255, 1, 129, 255], [1, 255, 1, 255], [129, 129, 255, 255], [255, 255, 255, 129], [65, 1, 193, 255]];
  const pair = [pick(RGBA), pick(RGBA, k % 4 === 3 ? k : k + 1)];
  const VALUES = [30, 200, 128, 255, 0];
  const values = [pick(VALUES), pick(VALUES, k + 1)];
  const colour = (c, alpha) => (x, y) => [...c.texel(x, y), alpha ? alpha.texel(x, y) : 255];
  switch (format) {
    case 'bc1-rgba-unorm': { const c = bc1(...rgb565); return { bytes: c.bytes, texel: colour(c) }; }
    case 'bc3-rgba-unorm': { const a = bc4(...values), c = bc1(...rgb565); return { bytes: join(a.bytes, c.bytes), texel: colour(c, a) }; }
    case 'bc4-r-unorm': { const r = bc4(...values); return { bytes: r.bytes, texel: (x, y) => [r.texel(x, y), 0, 0, 255] }; }
    case 'bc5-rg-unorm': {
      const r = bc4(...values), g = bc4(values[1], values[0]);
      return { bytes: join(r.bytes, g.bytes), texel: (x, y) => [r.texel(x, y), g.texel(x, y), 0, 255] };
    }
    case 'bc7-rgba-unorm': { const c = bc7(...pair); return { bytes: c.bytes, texel: c.texel }; }
    case 'etc2-rgb8unorm': { const c = etc2(pick([[15, 0, 8], [0, 12, 3], [8, 8, 8]]), pick([[0, 4, 15], [15, 15, 0], [3, 3, 3], [12, 0, 12]])); return { bytes: c.bytes, texel: colour(c) }; }
    case 'etc2-rgba8unorm': {
      const a = eac8(pick([128, 40, 200])), c = etc2(pick([[15, 0, 8], [0, 12, 3], [8, 8, 8]]), pick([[0, 4, 15], [15, 15, 0], [3, 3, 3], [12, 0, 12]]));
      return { bytes: join(a.bytes, c.bytes), texel: colour(c, a) };
    }
    case 'eac-r11unorm': { const r = eac11(pick([128, 40, 200])); return { bytes: r.bytes, texel: (x, y) => [r.texel(x, y), 0, 0, 255] }; }
    case 'eac-rg11unorm': {
      const r = eac11(pick([128, 40, 200])), g = eac11(pick([60, 220, 100]));
      return { bytes: join(r.bytes, g.bytes), texel: (x, y) => [r.texel(x, y), g.texel(x, y), 0, 255] };
    }
    case 'astc-4x4-unorm': { const c = astc(pair[0].slice(0, 3).concat(255), pair[1].slice(0, 3).concat(255)); return { bytes: c.bytes, texel: (x, y) => [...c.texel(x, y).slice(0, 3), 255] }; }
    default: throw new Error(`blocks: no ${format}`);
  }
}
