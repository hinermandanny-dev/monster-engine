// The inputs of the dmath oracle, made with operations every machine does identically (integer arithmetic, + - * /, bit
// patterns), so the generator, Node and both browsers feed the same bits. No imports: it is also bundled into a test page.

export const FUNCTIONS = {
  sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1, atan2: 2, exp: 1, log: 1, log2: 1, pow: 2, cbrt: 1, hypot: 2,
};   // name: number of arguments
export const BLOCK = 8192;   // results per hash, so a mismatch says where

const F = new Float64Array(1);
const U = new Uint32Array(F.buffer);
const fromWords = (hi, lo) => { U[1] = hi >>> 0; U[0] = lo >>> 0; return F[0]; };

// mulberry32
function generator(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}
const unit = (r) => r() / 4294967296 + r() / 18446744073709551616;
const between = (r, a, b) => a + unit(r) * (b - a);
// Random sign and mantissa, exponent uniform in [low, high].
function spread(r, low, high) {
  const e = low + (r() % (high - low + 1));
  return fromWords(((r() & 0x800fffff) | ((e + 1023) << 20)), r());
}

const SPECIALS = [0, -0, 1, -1, 0.5, -0.5, 1.5, -1.5, 2, -2, 3, -3, 4, 10, -10, 0.1, -0.1, 1 / 3, Infinity, -Infinity, NaN,
  5e-324, -5e-324, 2.2250738585072014e-308, -2.2250738585072014e-308, 1.7976931348623157e308, -1.7976931348623157e308,
  3.141592653589793, -3.141592653589793, 1.5707963267948966, -1.5707963267948966, 0.7853981633974483, 2.718281828459045,
  709.782712893384, -745.1332191019411, 1024, -1075, 9007199254740991, -9007199254740993, 1e300, -1e300, 1e-300];

// High words at which some function changes its path.
const BRANCHES = [
  0x00100000, 0x000fffff, 0x20b00000, 0x3c600000, 0x3e200000, 0x3e300000, 0x3e400000, 0x3fd33333, 0x3fd62e42, 0x3fdc0000,
  0x3fe00000, 0x3fe59428, 0x3fe60000, 0x3fe6a09e, 0x3fe90000, 0x3fe921fb, 0x3fef3333, 0x3fefffff, 0x3ff00000, 0x3ff0a2b2,
  0x3ff30000, 0x3ff3988e, 0x3ff6a09e, 0x3ffbb67a, 0x40038000, 0x4002d97c, 0x40862e42, 0x40900000, 0x4090cc00, 0x413921fb,
  0x41e00000, 0x43400000, 0x43f00000, 0x44100000, 0x5f300000, 0x7fe00000, 0x7ff00000,
  // the first multiples of pi/2
  0x3ff921fb, 0x400921fb, 0x4012d97c, 0x401921fb, 0x401f6a7a, 0x4022d97c, 0x4025fdbb, 0x402921fb, 0x402c463a, 0x402f6a7a,
  0x4031475c, 0x4032d97c, 0x40346b9c, 0x4035fdbb, 0x40378fdb, 0x403921fb, 0x403ab41b, 0x403c463a, 0x403dd85a, 0x403f6a7a,
  0x40407e4c, 0x4041475c, 0x4042106c, 0x4042d97c, 0x4043a28c, 0x40446b9c, 0x404534ac, 0x4045fdbb, 0x4046c6cb, 0x40478fdb,
  0x404858eb, 0x404921fb];
function edges() {
  const out = [];
  for (const h of BRANCHES) {
    for (const hi of [h - 1, h, h + 1]) {
      for (const lo of [0, 1, 0x54442d18, 0x80000000, 0xffffffff]) out.push(fromWords(hi, lo), fromWords(hi | 0x80000000, lo));
    }
  }
  return out;
}

// Ranges that exercise a function's ordinary domain.
const RANGES = {
  sin: [-10, 10], cos: [-10, 10], tan: [-10, 10], asin: [-1, 1], acos: [-1, 1], atan: [-8, 8], exp: [-750, 712],
  log: [0, 4], log2: [0, 4], cbrt: [-1000, 1000],
};

function unaryInputs(name, r) {
  const x = [...SPECIALS, ...edges()];
  for (let i = 0; i < 40000; i++) x.push(fromWords(r(), r()));
  for (let i = 0; i < 80000; i++) x.push(between(r, ...RANGES[name]));
  for (let i = 0; i < 40000; i++) x.push(spread(r, -40, 40));
  // Next to multiples of pi/2, where reduction cancels, and very large arguments.
  for (let k = 1; k <= 4000; k++) {
    const near = k * (k < 2000 ? 1 : 263) * 1.5707963267948966;
    F[0] = near;
    const hi = U[1], lo = U[0];
    for (const d of [-1, 0, 1]) x.push(fromWords(hi, lo + d));
  }
  for (let i = 0; i < 20000; i++) x.push(spread(r, 20, 1023));
  // The double closest to a multiple of pi/2 known to fdlibm's authors: every extra term of 2/pi is needed.
  x.push(fromWords(0x506a26be, 0xc2e1b2a0), 6381956970095103 * 2 ** 797);
  return [Float64Array.from(x)];
}

function binaryInputs(name, r) {
  const a = [], b = [];
  const add = (x, y) => { a.push(x); b.push(y); };
  for (const x of SPECIALS) for (const y of SPECIALS) add(x, y);
  const some = [0, -0, 1, -1, 0.5, 2, -3, Infinity, -Infinity, NaN, 5e-324, 1e300];
  for (const e of edges()) for (const s of some) { add(e, s); add(s, e); }
  for (let i = 0; i < 30000; i++) add(fromWords(r(), r()), fromWords(r(), r()));
  for (let i = 0; i < 60000; i++) add(between(r, -100, 100), between(r, -100, 100));
  for (let i = 0; i < 30000; i++) add(spread(r, -70, 70), spread(r, -70, 70));
  if (name === 'pow') {
    for (let i = 0; i < 30000; i++) add(between(r, 0, 100), between(r, -50, 50));
    for (let i = 0; i < 10000; i++) add(-between(r, 0, 20), (r() % 101) - 50);
    // x next to 1 with a huge exponent
    for (let i = 0; i < 10000; i++) add(fromWords(0x3ff00000 - (r() & 1), r() >>> (r() % 20)), spread(r, 30, 66));
    // results around overflow, the start of the subnormals and underflow
    for (let i = 0; i < 20000; i++) {
      const k = 1 + (r() % 40), edge = [1024, -1022, -1074, -1075][r() % 4];
      add(2 ** k, (edge / k) * (1 + between(r, -1e-3, 1e-3)));
    }
    for (let i = 0; i < 10000; i++) add(2, between(r, -1080, 1030));
    for (let i = 0; i < 5000; i++) add(spread(r, -1022, -1000), between(r, -1.2, 1.2));
  }
  if (name === 'hypot') {
    for (let i = 0; i < 40000; i++) {
      const e = -1070 + (r() % 2090);
      add(spread(r, Math.max(-1022, e - 3), Math.max(-1022, Math.min(1023, e + 3))), spread(r, Math.max(-1022, Math.min(1020, e)), Math.max(-1022, Math.min(1023, e))));
    }
    for (let i = 0; i < 5000; i++) add(fromWords(r() & 0x800fffff, r()), fromWords(r() & 0x800fffff, r()));
  }
  return [Float64Array.from(a), Float64Array.from(b)];
}

export function inputsFor(name) {
  const r = generator(0x6d656e67 + Object.keys(FUNCTIONS).indexOf(name));
  return FUNCTIONS[name] === 1 ? unaryInputs(name, r) : binaryInputs(name, r);
}

// FNV-1a over the two words of each double; every NaN counts as the same one.
function hashRange(values, from, to, h) {
  for (let i = from; i < to; i++) {
    F[0] = values[i];
    const nan = values[i] !== values[i];
    h = Math.imul(h ^ (nan ? 0 : U[0]), 0x01000193);
    h = Math.imul(h ^ (nan ? 0x7ff80000 : U[1]), 0x01000193);
  }
  return h >>> 0;
}
export const inputHash = (columns) => columns.reduce((h, c) => hashRange(c, 0, c.length, h), 0x811c9dc5);
export function resultHashes(values) {
  const out = [];
  for (let at = 0; at < values.length; at += BLOCK) out.push(hashRange(values, at, Math.min(at + BLOCK, values.length), 0x811c9dc5));
  return out;
}

// Runs one function of a dmath module over its inputs, in the scalar or the At form.
export function run(dmath, name, at = false) {
  const columns = inputsFor(name), n = columns[0].length, out = new Float64Array(n);
  const [a, b] = columns, f = dmath[at ? `${name}At` : name];
  if (FUNCTIONS[name] === 1) {
    for (let i = 0; i < n; i++) { if (at) f(out, i, a, i); else out[i] = f(a[i]); }
  } else {
    for (let i = 0; i < n; i++) { if (at) f(out, i, a, i, b, i); else out[i] = f(a[i], b[i]); }
  }
  return { count: n, inputs: inputHash(columns), results: resultHashes(out) };
}
