// Vectors of 2, 3 and 4 numbers inside Float64Arrays: (out, o, a, ao, ...) means read at a[ao..], write at out[o..].
// Every function may write over its own input at the same offset. The hot-path calling rule of plan.md section 4 applies;
// the few numbers passed here (s, t) are in functions small enough to be inlined.
// Written out size by size: a loop over a length would cost every caller.

export const vec2 = {
  // Takes numbers as they are, which may box them: for setup and other cold code.
  set(out, o, x, y) {
    out[o] = x;
    out[o + 1] = y;
  },
  copy(out, o, a, ao) {
    out[o] = a[ao];
    out[o + 1] = a[ao + 1];
  },
  add(out, o, a, ao, b, bo) {
    out[o] = a[ao] + b[bo];
    out[o + 1] = a[ao + 1] + b[bo + 1];
  },
  sub(out, o, a, ao, b, bo) {
    out[o] = a[ao] - b[bo];
    out[o + 1] = a[ao + 1] - b[bo + 1];
  },
  mul(out, o, a, ao, b, bo) {
    out[o] = a[ao] * b[bo];
    out[o + 1] = a[ao + 1] * b[bo + 1];
  },
  scale(out, o, a, ao, t, to) {
    const s = t[to];
    out[o] = a[ao] * s;
    out[o + 1] = a[ao + 1] * s;
  },
  // out = a + b * s
  madd(out, o, a, ao, b, bo, t, to) {
    const s = t[to];
    out[o] = a[ao] + b[bo] * s;
    out[o + 1] = a[ao + 1] + b[bo + 1] * s;
  },
  lerp(out, o, a, ao, b, bo, t, to) {
    const u = t[to];
    const a0 = a[ao], a1 = a[ao + 1];
    out[o] = a0 + (b[bo] - a0) * u;
    out[o + 1] = a1 + (b[bo + 1] - a1) * u;
  },
  dot(a, ao, b, bo) {
    return a[ao] * b[bo] + a[ao + 1] * b[bo + 1];
  },
  length(a, ao) {
    const a0 = a[ao], a1 = a[ao + 1];
    return Math.sqrt(a0 * a0 + a1 * a1);
  },
  distance(a, ao, b, bo) {
    const d0 = a[ao] - b[bo], d1 = a[ao + 1] - b[bo + 1];
    return Math.sqrt(d0 * d0 + d1 * d1);
  },
  // A vector of length zero stays zero.
  normalize(out, o, a, ao) {
    const a0 = a[ao], a1 = a[ao + 1];
    const len = Math.sqrt(a0 * a0 + a1 * a1);
    const k = len > 0 ? 1 / len : 0;
    out[o] = a0 * k;
    out[o + 1] = a1 * k;
  },
  // The z of the cross product: positive when b is anticlockwise from a.
  cross(a, ao, b, bo) {
    return a[ao] * b[bo + 1] - a[ao + 1] * b[bo];
  },
};

export const vec3 = {
  // Takes numbers as they are, which may box them: for setup and other cold code.
  set(out, o, x, y, z) {
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
  },
  copy(out, o, a, ao) {
    out[o] = a[ao];
    out[o + 1] = a[ao + 1];
    out[o + 2] = a[ao + 2];
  },
  add(out, o, a, ao, b, bo) {
    out[o] = a[ao] + b[bo];
    out[o + 1] = a[ao + 1] + b[bo + 1];
    out[o + 2] = a[ao + 2] + b[bo + 2];
  },
  sub(out, o, a, ao, b, bo) {
    out[o] = a[ao] - b[bo];
    out[o + 1] = a[ao + 1] - b[bo + 1];
    out[o + 2] = a[ao + 2] - b[bo + 2];
  },
  mul(out, o, a, ao, b, bo) {
    out[o] = a[ao] * b[bo];
    out[o + 1] = a[ao + 1] * b[bo + 1];
    out[o + 2] = a[ao + 2] * b[bo + 2];
  },
  scale(out, o, a, ao, t, to) {
    const s = t[to];
    out[o] = a[ao] * s;
    out[o + 1] = a[ao + 1] * s;
    out[o + 2] = a[ao + 2] * s;
  },
  // out = a + b * s
  madd(out, o, a, ao, b, bo, t, to) {
    const s = t[to];
    out[o] = a[ao] + b[bo] * s;
    out[o + 1] = a[ao + 1] + b[bo + 1] * s;
    out[o + 2] = a[ao + 2] + b[bo + 2] * s;
  },
  lerp(out, o, a, ao, b, bo, t, to) {
    const u = t[to];
    const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2];
    out[o] = a0 + (b[bo] - a0) * u;
    out[o + 1] = a1 + (b[bo + 1] - a1) * u;
    out[o + 2] = a2 + (b[bo + 2] - a2) * u;
  },
  dot(a, ao, b, bo) {
    return a[ao] * b[bo] + a[ao + 1] * b[bo + 1] + a[ao + 2] * b[bo + 2];
  },
  length(a, ao) {
    const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2];
    return Math.sqrt(a0 * a0 + a1 * a1 + a2 * a2);
  },
  distance(a, ao, b, bo) {
    const d0 = a[ao] - b[bo], d1 = a[ao + 1] - b[bo + 1], d2 = a[ao + 2] - b[bo + 2];
    return Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2);
  },
  // A vector of length zero stays zero.
  normalize(out, o, a, ao) {
    const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2];
    const len = Math.sqrt(a0 * a0 + a1 * a1 + a2 * a2);
    const k = len > 0 ? 1 / len : 0;
    out[o] = a0 * k;
    out[o + 1] = a1 * k;
    out[o + 2] = a2 * k;
  },
  cross(out, o, a, ao, b, bo) {
    const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2];
    const b0 = b[bo], b1 = b[bo + 1], b2 = b[bo + 2];
    out[o] = a1 * b2 - a2 * b1;
    out[o + 1] = a2 * b0 - a0 * b2;
    out[o + 2] = a0 * b1 - a1 * b0;
  },
};

export const vec4 = {
  // Takes numbers as they are, which may box them: for setup and other cold code.
  set(out, o, x, y, z, w) {
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 3] = w;
  },
  copy(out, o, a, ao) {
    out[o] = a[ao];
    out[o + 1] = a[ao + 1];
    out[o + 2] = a[ao + 2];
    out[o + 3] = a[ao + 3];
  },
  add(out, o, a, ao, b, bo) {
    out[o] = a[ao] + b[bo];
    out[o + 1] = a[ao + 1] + b[bo + 1];
    out[o + 2] = a[ao + 2] + b[bo + 2];
    out[o + 3] = a[ao + 3] + b[bo + 3];
  },
  sub(out, o, a, ao, b, bo) {
    out[o] = a[ao] - b[bo];
    out[o + 1] = a[ao + 1] - b[bo + 1];
    out[o + 2] = a[ao + 2] - b[bo + 2];
    out[o + 3] = a[ao + 3] - b[bo + 3];
  },
  mul(out, o, a, ao, b, bo) {
    out[o] = a[ao] * b[bo];
    out[o + 1] = a[ao + 1] * b[bo + 1];
    out[o + 2] = a[ao + 2] * b[bo + 2];
    out[o + 3] = a[ao + 3] * b[bo + 3];
  },
  scale(out, o, a, ao, t, to) {
    const s = t[to];
    out[o] = a[ao] * s;
    out[o + 1] = a[ao + 1] * s;
    out[o + 2] = a[ao + 2] * s;
    out[o + 3] = a[ao + 3] * s;
  },
  // out = a + b * s
  madd(out, o, a, ao, b, bo, t, to) {
    const s = t[to];
    out[o] = a[ao] + b[bo] * s;
    out[o + 1] = a[ao + 1] + b[bo + 1] * s;
    out[o + 2] = a[ao + 2] + b[bo + 2] * s;
    out[o + 3] = a[ao + 3] + b[bo + 3] * s;
  },
  lerp(out, o, a, ao, b, bo, t, to) {
    const u = t[to];
    const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2], a3 = a[ao + 3];
    out[o] = a0 + (b[bo] - a0) * u;
    out[o + 1] = a1 + (b[bo + 1] - a1) * u;
    out[o + 2] = a2 + (b[bo + 2] - a2) * u;
    out[o + 3] = a3 + (b[bo + 3] - a3) * u;
  },
  dot(a, ao, b, bo) {
    return a[ao] * b[bo] + a[ao + 1] * b[bo + 1] + a[ao + 2] * b[bo + 2] + a[ao + 3] * b[bo + 3];
  },
  length(a, ao) {
    const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2], a3 = a[ao + 3];
    return Math.sqrt(a0 * a0 + a1 * a1 + a2 * a2 + a3 * a3);
  },
  distance(a, ao, b, bo) {
    const d0 = a[ao] - b[bo], d1 = a[ao + 1] - b[bo + 1], d2 = a[ao + 2] - b[bo + 2], d3 = a[ao + 3] - b[bo + 3];
    return Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3);
  },
  // A vector of length zero stays zero.
  normalize(out, o, a, ao) {
    const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2], a3 = a[ao + 3];
    const len = Math.sqrt(a0 * a0 + a1 * a1 + a2 * a2 + a3 * a3);
    const k = len > 0 ? 1 / len : 0;
    out[o] = a0 * k;
    out[o + 1] = a1 * k;
    out[o + 2] = a2 * k;
    out[o + 3] = a3 * k;
  },
};
