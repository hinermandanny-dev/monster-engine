// Dual quaternions [real x y z w, dual x y z w]: a rotation and a translation that blend without the collapse that
// blending matrices gives a twisting joint (Kavan et al., "Geometric Skinning with Approximate Dual Quaternion Blending",
// 2008). dual = 0.5 (t, 0) real. mul(a, b) applies b first. Every function may write over its own input.
const T = new Float64Array(8);

export function identity(out, o) { for (let i = 0; i < 8; i++) out[o + i] = 0; out[o + 3] = 1; }

// From a unit quaternion at r[ro..] and a translation at t[to..]: turn first, then move.
export function fromRotationTranslation(out, o, r, ro, t, to) {
  const x = r[ro], y = r[ro + 1], z = r[ro + 2], w = r[ro + 3];
  const tx = 0.5 * t[to], ty = 0.5 * t[to + 1], tz = 0.5 * t[to + 2];
  out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = w;
  out[o + 4] = tx * w + ty * z - tz * y;
  out[o + 5] = ty * w + tz * x - tx * z;
  out[o + 6] = tz * w + tx * y - ty * x;
  out[o + 7] = -(tx * x + ty * y + tz * z);
}

// The translation of a unit dual quaternion: 2 dual conj(real).
export function translation(out, o, d, at) {
  const x = d[at], y = d[at + 1], z = d[at + 2], w = d[at + 3];
  const dx = d[at + 4], dy = d[at + 5], dz = d[at + 6], dw = d[at + 7];
  out[o] = 2 * (-dw * x + dx * w - dy * z + dz * y);
  out[o + 1] = 2 * (-dw * y + dx * z + dy * w - dz * x);
  out[o + 2] = 2 * (-dw * z - dx * y + dy * x + dz * w);
}

// Unit real part, and a dual part at right angles to it. A zero real part gives the identity.
export function normalize(out, o, a, ao) {
  const x = a[ao], y = a[ao + 1], z = a[ao + 2], w = a[ao + 3];
  const len = Math.sqrt(x * x + y * y + z * z + w * w);
  if (!(len > 0)) { identity(out, o); return; }
  const k = 1 / len;
  const rx = x * k, ry = y * k, rz = z * k, rw = w * k;
  const dx = a[ao + 4] * k, dy = a[ao + 5] * k, dz = a[ao + 6] * k, dw = a[ao + 7] * k;
  const along = rx * dx + ry * dy + rz * dz + rw * dw;
  out[o] = rx; out[o + 1] = ry; out[o + 2] = rz; out[o + 3] = rw;
  out[o + 4] = dx - rx * along; out[o + 5] = dy - ry * along; out[o + 6] = dz - rz * along; out[o + 7] = dw - rw * along;
}

// (ar br, ar bd + ad br)
export function mul(out, o, a, ao, b, bo) {
  const ax = a[ao], ay = a[ao + 1], az = a[ao + 2], aw = a[ao + 3];
  const ex = a[ao + 4], ey = a[ao + 5], ez = a[ao + 6], ew = a[ao + 7];
  const bx = b[bo], by = b[bo + 1], bz = b[bo + 2], bw = b[bo + 3];
  const fx = b[bo + 4], fy = b[bo + 5], fz = b[bo + 6], fw = b[bo + 7];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
  out[o + 4] = aw * fx + ax * fw + ay * fz - az * fy + (ew * bx + ex * bw + ey * bz - ez * by);
  out[o + 5] = aw * fy - ax * fz + ay * fw + az * fx + (ew * by - ex * bz + ey * bw + ez * bx);
  out[o + 6] = aw * fz + ax * fy - ay * fx + az * fw + (ew * bz + ex * by - ey * bx + ez * bw);
  out[o + 7] = aw * fw - ax * fx - ay * fy - az * fz + (ew * bw - ex * bx - ey * by - ez * bz);
}

// The skinning blend: the sum of weights[wo + i] times the dual quaternion at quats[offsets[oo + i]], each taken with
// the sign that puts its real part on the same side as the first's (q and -q are the same pose), then normalised.
export function blend(out, o, quats, offsets, oo, weights, wo, count) {
  T.fill(0);
  const first = offsets[oo];
  for (let i = 0; i < count; i++) {
    const at = offsets[oo + i];
    const side = quats[at] * quats[first] + quats[at + 1] * quats[first + 1] + quats[at + 2] * quats[first + 2] + quats[at + 3] * quats[first + 3];
    const w = side < 0 ? -weights[wo + i] : weights[wo + i];
    for (let k = 0; k < 8; k++) T[k] += w * quats[at + k];
  }
  normalize(out, o, T, 0);
}

// Turns and moves the point at p[po..] by a unit dual quaternion.
export function transformPoint(out, o, d, at, p, po) {
  const x = d[at], y = d[at + 1], z = d[at + 2], w = d[at + 3];
  const vx = p[po], vy = p[po + 1], vz = p[po + 2];
  translation(T, 0, d, at);
  const cx = 2 * (y * vz - z * vy), cy = 2 * (z * vx - x * vz), cz = 2 * (x * vy - y * vx);
  out[o] = vx + w * cx + (y * cz - z * cy) + T[0];
  out[o + 1] = vy + w * cy + (z * cx - x * cz) + T[1];
  out[o + 2] = vz + w * cz + (x * cy - y * cx) + T[2];
}

// The same pose as a column-major 4x4.
export function toMat4(out, o, d, at) {
  const x = d[at], y = d[at + 1], z = d[at + 2], w = d[at + 3];
  translation(T, 0, d, at);
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  out[o] = 1 - (yy + zz); out[o + 1] = xy + wz; out[o + 2] = xz - wy; out[o + 3] = 0;
  out[o + 4] = xy - wz; out[o + 5] = 1 - (xx + zz); out[o + 6] = yz + wx; out[o + 7] = 0;
  out[o + 8] = xz + wy; out[o + 9] = yz - wx; out[o + 10] = 1 - (xx + yy); out[o + 11] = 0;
  out[o + 12] = T[0]; out[o + 13] = T[1]; out[o + 14] = T[2]; out[o + 15] = 1;
}
