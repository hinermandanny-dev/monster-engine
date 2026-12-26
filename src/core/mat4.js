// 4x4 matrices, column-major, in Float64Arrays: m[column * 4 + row], as GPUs read them. Right-handed, +Y up, the camera
// looks along -Z (glTF's conventions). mul(a, b) applies b first. Every function may write over its own input.
import { tanAt } from './dmath.js';
import { fromMat4 as quatFromMat4 } from './quat.js';

const T = new Float64Array(16);
const S = new Float64Array(2);

export function identity(out, o) {
  for (let i = 0; i < 16; i++) out[o + i] = 0;
  out[o] = 1; out[o + 5] = 1; out[o + 10] = 1; out[o + 15] = 1;
}
export function copy(out, o, a, ao) { for (let i = 0; i < 16; i++) out[o + i] = a[ao + i]; }

export function mul(out, o, a, ao, b, bo) {
  for (let c = 0; c < 4; c++) {
    const b0 = b[bo + c * 4], b1 = b[bo + c * 4 + 1], b2 = b[bo + c * 4 + 2], b3 = b[bo + c * 4 + 3];
    for (let r = 0; r < 4; r++) T[c * 4 + r] = a[ao + r] * b0 + a[ao + 4 + r] * b1 + a[ao + 8 + r] * b2 + a[ao + 12 + r] * b3;
  }
  copy(out, o, T, 0);
}

// The inverse of an affine matrix (last row 0 0 0 1), any scale or shear. A matrix that flattens space gives false and
// leaves out alone.
export function invertAffine(out, o, m, mo) {
  const a = m[mo], b = m[mo + 1], c = m[mo + 2], d = m[mo + 4], e = m[mo + 5], f = m[mo + 6];
  const g = m[mo + 8], h = m[mo + 9], i = m[mo + 10], x = m[mo + 12], y = m[mo + 13], z = m[mo + 14];
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (det === 0) return false;
  const k = 1 / det;
  const i00 = A * k, i10 = (c * h - b * i) * k, i20 = (b * f - c * e) * k;
  const i01 = B * k, i11 = (a * i - c * g) * k, i21 = (c * d - a * f) * k;
  const i02 = C * k, i12 = (b * g - a * h) * k, i22 = (a * e - b * d) * k;
  out[o] = i00; out[o + 1] = i10; out[o + 2] = i20; out[o + 3] = 0;
  out[o + 4] = i01; out[o + 5] = i11; out[o + 6] = i21; out[o + 7] = 0;
  out[o + 8] = i02; out[o + 9] = i12; out[o + 10] = i22; out[o + 11] = 0;
  out[o + 12] = -(i00 * x + i01 * y + i02 * z);
  out[o + 13] = -(i10 * x + i11 * y + i12 * z);
  out[o + 14] = -(i20 * x + i21 * y + i22 * z);
  out[o + 15] = 1;
  return true;
}

// The inverse of any matrix, by cofactors. A singular matrix gives false and leaves out alone.
export function invert(out, o, m, mo) {
  const a00 = m[mo], a01 = m[mo + 1], a02 = m[mo + 2], a03 = m[mo + 3];
  const a10 = m[mo + 4], a11 = m[mo + 5], a12 = m[mo + 6], a13 = m[mo + 7];
  const a20 = m[mo + 8], a21 = m[mo + 9], a22 = m[mo + 10], a23 = m[mo + 11];
  const a30 = m[mo + 12], a31 = m[mo + 13], a32 = m[mo + 14], a33 = m[mo + 15];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (det === 0) return false;
  const k = 1 / det;
  out[o] = (a11 * b11 - a12 * b10 + a13 * b09) * k;
  out[o + 1] = (a02 * b10 - a01 * b11 - a03 * b09) * k;
  out[o + 2] = (a31 * b05 - a32 * b04 + a33 * b03) * k;
  out[o + 3] = (a22 * b04 - a21 * b05 - a23 * b03) * k;
  out[o + 4] = (a12 * b08 - a10 * b11 - a13 * b07) * k;
  out[o + 5] = (a00 * b11 - a02 * b08 + a03 * b07) * k;
  out[o + 6] = (a32 * b02 - a30 * b05 - a33 * b01) * k;
  out[o + 7] = (a20 * b05 - a22 * b02 + a23 * b01) * k;
  out[o + 8] = (a10 * b10 - a11 * b08 + a13 * b06) * k;
  out[o + 9] = (a01 * b08 - a00 * b10 - a03 * b06) * k;
  out[o + 10] = (a30 * b04 - a31 * b02 + a33 * b00) * k;
  out[o + 11] = (a21 * b02 - a20 * b04 - a23 * b00) * k;
  out[o + 12] = (a11 * b07 - a10 * b09 - a12 * b06) * k;
  out[o + 13] = (a00 * b09 - a01 * b07 + a02 * b06) * k;
  out[o + 14] = (a31 * b01 - a30 * b03 - a32 * b00) * k;
  out[o + 15] = (a20 * b03 - a21 * b01 + a22 * b00) * k;
  return true;
}

// Scale, then turn by the unit quaternion at r[ro..], then move to t[to..].
export function compose(out, o, t, to, r, ro, s, so) {
  const x = r[ro], y = r[ro + 1], z = r[ro + 2], w = r[ro + 3];
  const sx = s[so], sy = s[so + 1], sz = s[so + 2], tx = t[to], ty = t[to + 1], tz = t[to + 2];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  out[o] = (1 - (yy + zz)) * sx; out[o + 1] = (xy + wz) * sx; out[o + 2] = (xz - wy) * sx; out[o + 3] = 0;
  out[o + 4] = (xy - wz) * sy; out[o + 5] = (1 - (xx + zz)) * sy; out[o + 6] = (yz + wx) * sy; out[o + 7] = 0;
  out[o + 8] = (xz + wy) * sz; out[o + 9] = (yz - wx) * sz; out[o + 10] = (1 - (xx + yy)) * sz; out[o + 11] = 0;
  out[o + 12] = tx; out[o + 13] = ty; out[o + 14] = tz; out[o + 15] = 1;
}

// The reverse of compose, for matrices without shear. A mirrored matrix gets a negative x scale. A column of length zero
// has no direction: false, and the outputs are left alone.
export function decompose(t, to, r, ro, s, so, m, mo) {
  const a = m[mo], b = m[mo + 1], c = m[mo + 2], d = m[mo + 4], e = m[mo + 5], f = m[mo + 6];
  const g = m[mo + 8], h = m[mo + 9], i = m[mo + 10];
  let sx = Math.sqrt(a * a + b * b + c * c);
  const sy = Math.sqrt(d * d + e * e + f * f), sz = Math.sqrt(g * g + h * h + i * i);
  if (sx === 0 || sy === 0 || sz === 0) return false;
  if (a * (e * i - f * h) + b * (f * g - d * i) + c * (d * h - e * g) < 0) sx = -sx;
  const x = m[mo + 12], y = m[mo + 13], z = m[mo + 14];
  T[0] = a / sx; T[1] = b / sx; T[2] = c / sx;
  T[4] = d / sy; T[5] = e / sy; T[6] = f / sy;
  T[8] = g / sz; T[9] = h / sz; T[10] = i / sz;
  quatFromMat4(r, ro, T, 0);
  t[to] = x; t[to + 1] = y; t[to + 2] = z;
  s[so] = sx; s[so + 1] = sy; s[so + 2] = sz;
  return true;
}

// p' = m p for a point (w = 1, affine matrix) and for a direction (w = 0).
export function transformPoint(out, o, m, mo, p, po) {
  const x = p[po], y = p[po + 1], z = p[po + 2];
  out[o] = m[mo] * x + m[mo + 4] * y + m[mo + 8] * z + m[mo + 12];
  out[o + 1] = m[mo + 1] * x + m[mo + 5] * y + m[mo + 9] * z + m[mo + 13];
  out[o + 2] = m[mo + 2] * x + m[mo + 6] * y + m[mo + 10] * z + m[mo + 14];
}
export function transformDirection(out, o, m, mo, p, po) {
  const x = p[po], y = p[po + 1], z = p[po + 2];
  out[o] = m[mo] * x + m[mo + 4] * y + m[mo + 8] * z;
  out[o + 1] = m[mo + 1] * x + m[mo + 5] * y + m[mo + 9] * z;
  out[o + 2] = m[mo + 2] * x + m[mo + 6] * y + m[mo + 10] * z;
}
// All four components, for projections.
export function transformVec4(out, o, m, mo, p, po) {
  const x = p[po], y = p[po + 1], z = p[po + 2], w = p[po + 3];
  for (let r = 0; r < 4; r++) T[r] = m[mo + r] * x + m[mo + 4 + r] * y + m[mo + 8 + r] * z + m[mo + 12 + r] * w;
  out[o] = T[0]; out[o + 1] = T[1]; out[o + 2] = T[2]; out[o + 3] = T[3];
}

// The view matrix of a camera at eye looking at target: world to camera space. If the two coincide it looks along -Z; if
// the view runs along `up`, another up is chosen.
export function lookAt(out, o, eye, eo, target, to, up, uo) {
  const ex = eye[eo], ey = eye[eo + 1], ez = eye[eo + 2];
  // z points back, from the target to the eye.
  let zx = ex - target[to], zy = ey - target[to + 1], zz = ez - target[to + 2];
  let len = Math.sqrt(zx * zx + zy * zy + zz * zz);
  if (len === 0) { zz = 1; len = 1; }
  zx /= len; zy /= len; zz /= len;
  const ux = up[uo], uy = up[uo + 1], uz = up[uo + 2];
  let xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
  len = Math.sqrt(xx * xx + xy * xy + xz * xz);
  if (len < 1e-9) {
    // x = a x z, with a the world axis the view leans on least.
    if (Math.abs(zx) < 0.6) { xx = 0; xy = -zz; xz = zy; } else { xx = zz; xy = 0; xz = -zx; }
    len = Math.sqrt(xx * xx + xy * xy + xz * xz);
  }
  xx /= len; xy /= len; xz /= len;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  out[o] = xx; out[o + 1] = yx; out[o + 2] = zx; out[o + 3] = 0;
  out[o + 4] = xy; out[o + 5] = yy; out[o + 6] = zy; out[o + 7] = 0;
  out[o + 8] = xz; out[o + 9] = yz; out[o + 10] = zz; out[o + 11] = 0;
  out[o + 12] = -(xx * ex + xy * ey + xz * ez);
  out[o + 13] = -(yx * ex + yy * ey + yz * ez);
  out[o + 14] = -(zx * ex + zy * ey + zz * ez);
  out[o + 15] = 1;
}

// Projections are reversed Z: depth 1 at the near plane, falling to the far end, which keeps a float depth buffer precise
// over a large world. p[po..] = vertical field of view, width over height, near distance. No far plane.
// The flag is a small integer: a depth value passed as an argument would be boxed where this is not inlined.
function perspectiveInto(out, o, p, po, gl) {
  S[0] = p[po] * 0.5;
  tanAt(S, 1, S, 0);
  const f = 1 / S[1], aspect = p[po + 1];
  for (let i = 0; i < 16; i++) out[o + i] = 0;
  out[o] = f / aspect; out[o + 5] = f; out[o + 10] = gl; out[o + 11] = -1; out[o + 14] = (1 + gl) * p[po + 2];
}
// Depth runs 1 -> 0 (WebGPU, or WebGL2 with clip control).
export function perspective(out, o, p, po) { perspectiveInto(out, o, p, po, 0); }
// The same with depth running 1 -> -1, for a GL that cannot change its clip range.
export function perspectiveGL(out, o, p, po) { perspectiveInto(out, o, p, po, 1); }

// b[bo..] = left, right, bottom, top, near, far (distances along -Z). Depth 1 at near, 0 at far.
export function ortho(out, o, b, bo) {
  const l = b[bo], r = b[bo + 1], bottom = b[bo + 2], top = b[bo + 3], near = b[bo + 4], far = b[bo + 5];
  for (let i = 0; i < 16; i++) out[o + i] = 0;
  out[o] = 2 / (r - l);
  out[o + 5] = 2 / (top - bottom);
  out[o + 10] = 1 / (far - near);
  out[o + 12] = -(r + l) / (r - l);
  out[o + 13] = -(top + bottom) / (top - bottom);
  out[o + 14] = far / (far - near);
  out[o + 15] = 1;
}

// The rotation of a unit quaternion as a matrix.
const ORIGIN = new Float64Array(3), ONES = Float64Array.of(1, 1, 1);
export function fromQuat(out, o, q, qo) { compose(out, o, ORIGIN, 0, q, qo, ONES, 0); }
