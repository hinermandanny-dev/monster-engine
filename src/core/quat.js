// Quaternions [x, y, z, w] in Float64Arrays. mul(a, b) applies b first. Rotations are right-handed, angles in radians.
// Functions that are more than a line or two take their scalars from an array too (plan.md section 4): (t, to) reads t[to].
// Every function may write over its own input at the same offset. Inputs are unit quaternions unless said otherwise.
import { sinAt, cosAt, atan2At } from './dmath.js';

const S = new Float64Array(8);   // [0] angle in, [1] sine, [2] cosine, [3] and [4] atan2 arguments, [5] its result
const E = new Float64Array(12);  // three axis quaternions for fromEuler

// Orders of intrinsic turns: 'XYZ' turns about X, then about the new Y, then about the newest Z (q = qx qy qz).
const ORDERS = { XYZ: [0, 1, 2], XZY: [0, 2, 1], YXZ: [1, 0, 2], YZX: [1, 2, 0], ZXY: [2, 0, 1], ZYX: [2, 1, 0] };

export function identity(out, o) { out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 1; }
export function copy(out, o, a, ao) { out[o] = a[ao]; out[o + 1] = a[ao + 1]; out[o + 2] = a[ao + 2]; out[o + 3] = a[ao + 3]; }
export function dot(a, ao, b, bo) { return a[ao] * b[bo] + a[ao + 1] * b[bo + 1] + a[ao + 2] * b[bo + 2] + a[ao + 3] * b[bo + 3]; }
// For a unit quaternion this is the inverse rotation.
export function conjugate(out, o, a, ao) { out[o] = -a[ao]; out[o + 1] = -a[ao + 1]; out[o + 2] = -a[ao + 2]; out[o + 3] = a[ao + 3]; }

// The inverse of any non-zero quaternion.
export function invert(out, o, a, ao) {
  const x = a[ao], y = a[ao + 1], z = a[ao + 2], w = a[ao + 3];
  const n = x * x + y * y + z * z + w * w, k = n > 0 ? 1 / n : 0;
  out[o] = -x * k; out[o + 1] = -y * k; out[o + 2] = -z * k; out[o + 3] = w * k;
}

// A zero quaternion becomes the identity.
export function normalize(out, o, a, ao) {
  const x = a[ao], y = a[ao + 1], z = a[ao + 2], w = a[ao + 3];
  const len = Math.sqrt(x * x + y * y + z * z + w * w);
  if (!(len > 0)) { identity(out, o); return; }
  const k = 1 / len;
  out[o] = x * k; out[o + 1] = y * k; out[o + 2] = z * k; out[o + 3] = w * k;
}

export function mul(out, o, a, ao, b, bo) {
  const ax = a[ao], ay = a[ao + 1], az = a[ao + 2], aw = a[ao + 3];
  const bx = b[bo], by = b[bo + 1], bz = b[bo + 2], bw = b[bo + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

// A turn of angle[g] about the unit axis at axis[ao..].
export function fromAxisAngle(out, o, axis, ao, angle, g) {
  S[0] = angle[g] * 0.5;
  sinAt(S, 1, S, 0);
  cosAt(S, 2, S, 0);
  const s = S[1];
  out[o] = axis[ao] * s; out[o + 1] = axis[ao + 1] * s; out[o + 2] = axis[ao + 2] * s; out[o + 3] = S[2];
}

// angles[eo..eo+2] are the turns about X, Y and Z, whatever the order.
export function fromEuler(out, o, angles, eo, order) {
  const axes = ORDERS[order];
  if (axes === undefined) throw new Error(`unknown Euler order "${order}"`);
  for (let i = 0; i < 3; i++) {
    const axis = axes[i], at = i * 4;
    S[0] = angles[eo + axis] * 0.5;
    sinAt(S, 1, S, 0);
    cosAt(S, 2, S, 0);
    E[at] = 0; E[at + 1] = 0; E[at + 2] = 0;
    E[at + axis] = S[1];
    E[at + 3] = S[2];
  }
  mul(E, 0, E, 0, E, 4);
  mul(out, o, E, 0, E, 8);
}

// From the rotation part of a column-major 4x4 that has no scale. Branches on the largest term, so it never divides by
// something near zero.
export function fromMat4(out, o, m, mo) {
  const m00 = m[mo], m10 = m[mo + 1], m20 = m[mo + 2];
  const m01 = m[mo + 4], m11 = m[mo + 5], m21 = m[mo + 6];
  const m02 = m[mo + 8], m12 = m[mo + 9], m22 = m[mo + 10];
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 2 * Math.sqrt(trace + 1);
    out[o] = (m21 - m12) / s; out[o + 1] = (m02 - m20) / s; out[o + 2] = (m10 - m01) / s; out[o + 3] = s / 4;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    out[o] = s / 4; out[o + 1] = (m01 + m10) / s; out[o + 2] = (m02 + m20) / s; out[o + 3] = (m21 - m12) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    out[o] = (m01 + m10) / s; out[o + 1] = s / 4; out[o + 2] = (m12 + m21) / s; out[o + 3] = (m02 - m20) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    out[o] = (m02 + m20) / s; out[o + 1] = (m12 + m21) / s; out[o + 2] = s / 4; out[o + 3] = (m10 - m01) / s;
  }
}

// Turns the 3-vector at v[vo..].
export function rotate(out, o, q, qo, v, vo) {
  const x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3];
  const vx = v[vo], vy = v[vo + 1], vz = v[vo + 2];
  // t = 2 (q.xyz x v);  v + w t + q.xyz x t
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  out[o] = vx + w * tx + (y * tz - z * ty);
  out[o + 1] = vy + w * ty + (z * tx - x * tz);
  out[o + 2] = vz + w * tz + (x * ty - y * tx);
}

// Normalised linear blend along the shorter way round. Cheap; the speed is not quite constant.
export function nlerp(out, o, a, ao, b, bo, t, to) {
  const u = t[to], v = 1 - u;
  // The dot product is written out here and in slerp: a returned double is boxed where the call is not inlined.
  const s = a[ao] * b[bo] + a[ao + 1] * b[bo + 1] + a[ao + 2] * b[bo + 2] + a[ao + 3] * b[bo + 3] < 0 ? -u : u;
  out[o] = a[ao] * v + b[bo] * s;
  out[o + 1] = a[ao + 1] * v + b[bo + 1] * s;
  out[o + 2] = a[ao + 2] * v + b[bo + 2] * s;
  out[o + 3] = a[ao + 3] * v + b[bo + 3] * s;
  normalize(out, o, out, o);
}

// Constant speed along the shorter way round.
export function slerp(out, o, a, ao, b, bo, t, to) {
  let c = a[ao] * b[bo] + a[ao + 1] * b[bo + 1] + a[ao + 2] * b[bo + 2] + a[ao + 3] * b[bo + 3], sign = 1;
  if (c < 0) { c = -c; sign = -1; }
  // Nearly the same rotation: the sine below would be all rounding error.
  if (c > 1 - 1e-6) { nlerp(out, o, a, ao, b, bo, t, to); return; }
  S[3] = Math.sqrt(1 - c * c);
  S[4] = c;
  atan2At(S, 5, S, 3, S, 4);
  const angle = S[5], k = 1 / S[3], u = t[to];
  S[0] = (1 - u) * angle;
  sinAt(S, 1, S, 0);
  const wa = S[1] * k;
  S[0] = u * angle;
  sinAt(S, 1, S, 0);
  const wb = S[1] * k * sign;
  out[o] = a[ao] * wa + b[bo] * wb;
  out[o + 1] = a[ao + 1] * wa + b[bo + 1] * wb;
  out[o + 2] = a[ao + 2] * wa + b[bo + 2] * wb;
  out[o + 3] = a[ao + 3] * wa + b[bo + 3] * wb;
}

// Turns q by the angular velocity w[wo..wo+2] (radians per second, world axes) for dt[d] seconds. Exact for constant w.
export function integrate(out, o, q, qo, w, wo, dt, d) {
  const h = dt[d];
  const x = w[wo] * h, y = w[wo + 1] * h, z = w[wo + 2] * h;
  const angle = Math.sqrt(x * x + y * y + z * z);
  // Below this the series is exact to the last bit and the division would not be.
  let k = 0.5 - angle * angle / 48, c = 1 - angle * angle / 8;
  if (angle > 1e-4) {
    S[0] = angle * 0.5;
    sinAt(S, 1, S, 0);
    cosAt(S, 2, S, 0);
    k = S[1] / angle;
    c = S[2];
  }
  E[0] = x * k; E[1] = y * k; E[2] = z * k; E[3] = c;
  mul(out, o, E, 0, q, qo);
  normalize(out, o, out, o);
}

// The smallest turn that takes the unit vector a to the unit vector b.
export function shortestArc(out, o, a, ao, b, bo) {
  const ax = a[ao], ay = a[ao + 1], az = a[ao + 2], bx = b[bo], by = b[bo + 1], bz = b[bo + 2];
  const d = ax * bx + ay * by + az * bz;
  if (d < -1 + 1e-9) {
    // Opposite: any axis at right angles to a will do. Cross a with the axis it leans on least.
    if (Math.abs(ax) < 0.6) { out[o] = 0; out[o + 1] = az; out[o + 2] = -ay; } else { out[o] = -az; out[o + 1] = 0; out[o + 2] = ax; }
    out[o + 3] = 0;
  } else {
    out[o] = ay * bz - az * by; out[o + 1] = az * bx - ax * bz; out[o + 2] = ax * by - ay * bx; out[o + 3] = 1 + d;
  }
  normalize(out, o, out, o);
}
