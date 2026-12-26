// Curves through points of 2, 3 or 4 numbers. A segment is four points one after another in a Float64Array:
//   Bezier   [p0, p1, p2, p3]
//   Hermite  [p0, m0, p1, m1]   (positions and tangents)
// Scalars come from arrays ((t, to) reads t[to]). Outputs may not overlap the control points.
import { sinAt, cosAt, powAt } from './dmath.js';

const T = new Float64Array(1);
const Q = new Float64Array(5);   // Catmull-Rom: three knot intervals; arc length: [3] running length, [4] wanted distance

export function bezier(out, o, p, po, dim, t, to) {
  const u = t[to], v = 1 - u;
  const a = v * v * v, b = 3 * v * v * u, c = 3 * v * u * u, d = u * u * u;
  for (let i = 0; i < dim; i++) out[o + i] = a * p[po + i] + b * p[po + dim + i] + c * p[po + 2 * dim + i] + d * p[po + 3 * dim + i];
}
export function bezierDerivative(out, o, p, po, dim, t, to) {
  const u = t[to], v = 1 - u;
  const a = 3 * v * v, b = 6 * v * u, c = 3 * u * u;
  for (let i = 0; i < dim; i++) {
    const p0 = p[po + i], p1 = p[po + dim + i], p2 = p[po + 2 * dim + i], p3 = p[po + 3 * dim + i];
    out[o + i] = a * (p1 - p0) + b * (p2 - p1) + c * (p3 - p2);
  }
}

export function hermite(out, o, p, po, dim, t, to) {
  const u = t[to], u2 = u * u, u3 = u2 * u;
  const a = 2 * u3 - 3 * u2 + 1, b = u3 - 2 * u2 + u, c = 3 * u2 - 2 * u3, d = u3 - u2;
  for (let i = 0; i < dim; i++) out[o + i] = a * p[po + i] + b * p[po + dim + i] + c * p[po + 2 * dim + i] + d * p[po + 3 * dim + i];
}
export function hermiteDerivative(out, o, p, po, dim, t, to) {
  const u = t[to], u2 = u * u;
  const a = 6 * u2 - 6 * u, b = 3 * u2 - 4 * u + 1, c = 6 * u - 6 * u2, d = 3 * u2 - 2 * u;
  for (let i = 0; i < dim; i++) out[o + i] = a * p[po + i] + b * p[po + dim + i] + c * p[po + 2 * dim + i] + d * p[po + 3 * dim + i];
}
// The same segment as a Bezier one, for arc length. May write over its input.
export function hermiteToBezier(out, o, p, po, dim) {
  for (let i = 0; i < dim; i++) {
    const p0 = p[po + i], m0 = p[po + dim + i], p1 = p[po + 2 * dim + i], m1 = p[po + 3 * dim + i];
    out[o + i] = p0; out[o + dim + i] = p0 + m0 / 3; out[o + 2 * dim + i] = p1 - m1 / 3; out[o + 3 * dim + i] = p1;
  }
}

// Centripetal Catmull-Rom: the segment from p1 to p2 of the four points p0..p3, with knot spacing the square root of the
// distance, which never makes cusps or loops within a segment (Yuksel et al., "Parameterization and applications of
// Catmull-Rom curves", 2011). Writes the segment as a Hermite one, which is the same curve as the Barry-Goldman pyramid.
// Coincident points: p1 = p2 gives a segment that stays there; a missing neighbour (p0 = p1 or p3 = p2) is replaced by
// the mirror image of the far end, as at the end of a path.
export function catmullRom(out, o, p, po, dim) {
  for (let k = 0; k < 3; k++) {
    let d = 0;
    for (let i = 0; i < dim; i++) {
      const e = p[po + (k + 1) * dim + i] - p[po + k * dim + i];
      d += e * e;
    }
    Q[k] = Math.sqrt(Math.sqrt(d));
  }
  const dt0 = Q[0], dt1 = Q[1], dt2 = Q[2];
  for (let i = 0; i < dim; i++) {
    const p0 = p[po + i], p1 = p[po + dim + i], p2 = p[po + 2 * dim + i], p3 = p[po + 3 * dim + i];
    let m1 = 0, m2 = 0;
    if (dt1 > 0) {
      // With a mirrored neighbour the two slopes agree, and the tangent is the chord.
      m1 = p2 - p1;
      m2 = p2 - p1;
      if (dt0 > 0) m1 += dt1 * ((p1 - p0) / dt0 - (p2 - p0) / (dt0 + dt1));
      if (dt2 > 0) m2 += dt1 * ((p3 - p2) / dt2 - (p3 - p1) / (dt1 + dt2));
    }
    out[o + i] = p1; out[o + dim + i] = m1; out[o + 2 * dim + i] = p2; out[o + 3 * dim + i] = m2;
  }
}

// Five-point Gauss-Legendre quadrature on [-1, 1].
const NODES = Float64Array.of(-0.906179845938664, -0.5384693101056831, 0, 0.5384693101056831, 0.906179845938664);
const WEIGHTS = Float64Array.of(0.23692688505618908, 0.47862867049936647, 0.5688888888888889, 0.47862867049936647, 0.23692688505618908);
const D = new Float64Array(4);

// The length of a Bezier segment from 0 to each of `count` equal steps of t: table[to..to+count], count + 1 numbers.
export function arcLengthTable(table, to, p, po, dim, count) {
  table[to] = 0;
  Q[3] = 0;
  const half = 0.5 / count;
  for (let s = 0; s < count; s++) {
    for (let g = 0; g < 5; g++) {
      T[0] = (2 * s + 1 + NODES[g]) * half;
      bezierDerivative(D, 0, p, po, dim, T, 0);
      let d = 0;
      for (let i = 0; i < dim; i++) d += D[i] * D[i];
      Q[3] += Math.sqrt(d) * WEIGHTS[g] * half;
    }
    table[to + s + 1] = Q[3];
  }
}

// out[o] = the t at distance s[so] along a segment with such a table: linear between the entries, held at the ends.
export function arcLengthParam(out, o, table, to, count, s, so) {
  Q[4] = s[so];
  if (!(Q[4] > 0)) { out[o] = 0; return; }
  if (Q[4] >= table[to + count]) { out[o] = 1; return; }
  let low = 0, high = count;   // table[low] <= distance < table[high]
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (table[to + mid] <= Q[4]) low = mid; else high = mid;
  }
  const a = table[to + low], b = table[to + high];
  out[o] = (low + (Q[4] - a) / (b - a)) / count;
}

// Monotone cubic keys (Fritsch and Carlson, "Monotone piecewise cubic interpolation", 1980): a smooth curve through
// (x, y) pairs that never overshoots between two keys. monotoneTangents fills m[0..n-1] once; monotoneAt evaluates.
export function monotoneTangents(m, mo, x, xo, y, yo, n) {
  for (let k = 1; k < n; k++) if (!(x[xo + k] > x[xo + k - 1])) throw new Error(`monotoneTangents: key times must rise, at key ${k}`);
  if (n === 1) { m[mo] = 0; return; }
  const slope = (k) => (y[yo + k + 1] - y[yo + k]) / (x[xo + k + 1] - x[xo + k]);
  m[mo] = slope(0);
  m[mo + n - 1] = slope(n - 2);
  for (let k = 1; k < n - 1; k++) m[mo + k] = slope(k - 1) * slope(k) <= 0 ? 0 : (slope(k - 1) + slope(k)) / 2;
  for (let k = 0; k < n - 1; k++) {
    const d = slope(k);
    if (d === 0) { m[mo + k] = 0; m[mo + k + 1] = 0; continue; }
    const a = m[mo + k] / d, b = m[mo + k + 1] / d, size = a * a + b * b;
    if (size > 9) {
      const tau = 3 / Math.sqrt(size);
      m[mo + k] = tau * a * d;
      m[mo + k + 1] = tau * b * d;
    }
  }
}
// out[o] = the value at t[to]; before the first key and after the last the end values hold.
export function monotoneAt(out, o, x, xo, y, yo, m, mo, n, t, to) {
  const at = t[to];
  if (!(at > x[xo])) { out[o] = y[yo]; return; }
  if (at >= x[xo + n - 1]) { out[o] = y[yo + n - 1]; return; }
  let low = 0, high = n - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (x[xo + mid] <= at) low = mid; else high = mid;
  }
  const h = x[xo + high] - x[xo + low], u = (at - x[xo + low]) / h, u2 = u * u, u3 = u2 * u;
  out[o] = (2 * u3 - 3 * u2 + 1) * y[yo + low] + (u3 - 2 * u2 + u) * h * m[mo + low]
    + (3 * u2 - 2 * u3) * y[yo + high] + (u3 - u2) * h * m[mo + high];
}

// Eases, chosen by number so that animation data can store one. EASE.linear, smooth, smoother, and for each family
// inX, outX and inOutX (EASE.inQuad ...). out is the in curve turned round; inOut is both, at half size.
const FAMILIES = ['Quad', 'Cubic', 'Quart', 'Quint', 'Sine', 'Expo', 'Circ', 'Back', 'Elastic', 'Bounce'];
export const EASE = Object.freeze(Object.fromEntries(['linear', 'smooth', 'smoother',
  ...FAMILIES.flatMap((f) => [`in${f}`, `out${f}`, `inOut${f}`])].map((name, i) => [name, i])));

const E = new Float64Array(6);   // [0] u in and result out, [1] angle or exponent, [2] result of dmath, [3] base 2, [4] u, [5] t
E[3] = 2;

// Replaces E[0] = u by the "in" curve of the family at u, with 0 -> 0 and 1 -> 1 exactly.
function easeIn(family) {
  const u = E[0];
  if (u <= 0) { E[0] = 0; return; }
  if (u >= 1) { E[0] = 1; return; }
  E[4] = u;
  switch (family) {
    case 0: E[0] = u * u; return;
    case 1: E[0] = u * u * u; return;
    case 2: E[0] = u * u * u * u; return;
    case 3: E[0] = u * u * u * u * u; return;
    case 4: E[1] = u * 1.5707963267948966; cosAt(E, 2, E, 1); E[0] = 1 - E[2]; return;
    case 5: E[1] = 10 * u - 10; powAt(E, 2, E, 3, E, 1); E[0] = E[2]; return;
    case 6: E[0] = 1 - Math.sqrt(1 - u * u); return;
    case 7: E[0] = u * u * (2.70158 * u - 1.70158); return;   // overshoots backwards by about a tenth
    case 8:
      E[1] = 10 * u - 10; powAt(E, 2, E, 3, E, 1);
      E[0] = E[2];
      E[1] = (10 * E[4] - 10.75) * 2.0943951023931953;
      sinAt(E, 2, E, 1);
      E[0] *= -E[2];
      return;
    default: {   // bounce: four parabolas, written for the out curve and turned round
      let v = 1 - u, height = 0;
      if (v < 1 / 2.75) height = 0;
      else if (v < 2 / 2.75) { v -= 1.5 / 2.75; height = 0.75; }
      else if (v < 2.5 / 2.75) { v -= 2.25 / 2.75; height = 0.9375; }
      else { v -= 2.625 / 2.75; height = 0.984375; }
      E[0] = 1 - (7.5625 * v * v + height);
    }
  }
}

// out[o] = the ease of t[to], with t held to [0, 1].
export function ease(out, o, kind, t, to) {
  E[5] = Math.min(1, Math.max(0, t[to]));
  const u = E[5];
  if (kind === 0) { out[o] = u; return; }
  if (kind === 1) { out[o] = u * u * (3 - 2 * u); return; }
  if (kind === 2) { out[o] = u * u * u * (u * (6 * u - 15) + 10); return; }
  const family = ((kind - 3) / 3) | 0, shape = (kind - 3) % 3;
  if (!(family >= 0 && family < FAMILIES.length && shape >= 0)) throw new Error(`unknown ease ${kind}`);
  if (shape === 0) { E[0] = u; easeIn(family); out[o] = E[0]; return; }
  if (shape === 1) { E[0] = 1 - u; easeIn(family); out[o] = 1 - E[0]; return; }
  const first = u < 0.5;
  E[0] = first ? 2 * u : 2 - 2 * u;
  easeIn(family);
  out[o] = first ? E[0] / 2 : 1 - E[0] / 2;
}
