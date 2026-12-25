// Bounding volumes and rays in Float64Arrays, (out, o, a, ao, ...) like the vectors.
//   box    [minX, minY, minZ, maxX, maxY, maxZ]; empty when a minimum is above its maximum
//   sphere [x, y, z, radius]; empty when the radius is negative
//   ray    [originX, originY, originZ, dirX, dirY, dirZ]; distances are in lengths of the direction
//   plane  [nx, ny, nz, d], the points with n . p + d = 0; the side n points to is positive
// Touching counts as overlapping and containing. Every function that writes may write over its own input.

const T = new Float64Array(6);
const R = new Float64Array(2);   // [0] entry, [1] exit of a ray

export const aabb = {
  empty(out, o) {
    for (let i = 0; i < 3; i++) { out[o + i] = Infinity; out[o + 3 + i] = -Infinity; }
  },
  copy(out, o, a, ao) { for (let i = 0; i < 6; i++) out[o + i] = a[ao + i]; },
  isEmpty(a, ao) { return a[ao] > a[ao + 3] || a[ao + 1] > a[ao + 4] || a[ao + 2] > a[ao + 5]; },
  // Grows the box at out[o..] to hold the point.
  addPoint(out, o, p, po) {
    for (let i = 0; i < 3; i++) {
      const v = p[po + i];
      if (v < out[o + i]) out[o + i] = v;
      if (v > out[o + 3 + i]) out[o + 3 + i] = v;
    }
  },
  // The box of `count` points starting at p[po], `stride` numbers apart.
  fromPoints(out, o, p, po, count, stride) {
    aabb.empty(out, o);
    for (let n = 0; n < count; n++) aabb.addPoint(out, o, p, po + n * stride);
  },
  union(out, o, a, ao, b, bo) {
    for (let i = 0; i < 3; i++) {
      out[o + i] = Math.min(a[ao + i], b[bo + i]);
      out[o + 3 + i] = Math.max(a[ao + 3 + i], b[bo + 3 + i]);
    }
  },
  // Does a hold all of b? Every box holds the empty one.
  contains(a, ao, b, bo) {
    if (aabb.isEmpty(b, bo)) return true;
    for (let i = 0; i < 3; i++) if (b[bo + i] < a[ao + i] || b[bo + 3 + i] > a[ao + 3 + i]) return false;
    return true;
  },
  containsPoint(a, ao, p, po) {
    for (let i = 0; i < 3; i++) if (!(p[po + i] >= a[ao + i] && p[po + i] <= a[ao + 3 + i])) return false;
    return true;
  },
  overlaps(a, ao, b, bo) {
    for (let i = 0; i < 3; i++) if (!(Math.max(a[ao + i], b[bo + i]) <= Math.min(a[ao + 3 + i], b[bo + 3 + i]))) return false;
    return true;
  },
  // The box of the box after an affine matrix (Arvo, "Transforming axis-aligned bounding boxes", 1990).
  transform(out, o, m, mo, a, ao) {
    if (aabb.isEmpty(a, ao)) { aabb.empty(out, o); return; }
    for (let r = 0; r < 3; r++) {
      let low = m[mo + 12 + r], high = low;
      for (let c = 0; c < 3; c++) {
        const k = m[mo + c * 4 + r];
        const x = k * a[ao + c], y = k * a[ao + 3 + c];
        if (x < y) { low += x; high += y; } else { low += y; high += x; }
      }
      T[r] = low; T[3 + r] = high;
    }
    aabb.copy(out, o, T, 0);
  },
};

export const sphere = {
  empty(out, o) { out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = -1; },
  copy(out, o, a, ao) { out[o] = a[ao]; out[o + 1] = a[ao + 1]; out[o + 2] = a[ao + 2]; out[o + 3] = a[ao + 3]; },
  // The sphere round a box.
  fromAabb(out, o, a, ao) {
    if (aabb.isEmpty(a, ao)) { sphere.empty(out, o); return; }
    const x = (a[ao + 3] - a[ao]) / 2, y = (a[ao + 4] - a[ao + 1]) / 2, z = (a[ao + 5] - a[ao + 2]) / 2;
    out[o] = a[ao] + x; out[o + 1] = a[ao + 1] + y; out[o + 2] = a[ao + 2] + z;
    out[o + 3] = Math.sqrt(x * x + y * y + z * z);
  },
  // The smallest sphere holding both.
  union(out, o, a, ao, b, bo) {
    const ar = a[ao + 3], br = b[bo + 3];
    const x = b[bo] - a[ao], y = b[bo + 1] - a[ao + 1], z = b[bo + 2] - a[ao + 2];
    const d = Math.sqrt(x * x + y * y + z * z);
    if (br < 0 || (ar >= 0 && d + br <= ar)) { sphere.copy(out, o, a, ao); return; }
    if (ar < 0 || d + ar <= br) { sphere.copy(out, o, b, bo); return; }
    const radius = (d + ar + br) / 2, k = (radius - ar) / d;
    out[o] = a[ao] + x * k; out[o + 1] = a[ao + 1] + y * k; out[o + 2] = a[ao + 2] + z * k;
    out[o + 3] = radius;
  },
  contains(a, ao, b, bo) {
    if (b[bo + 3] < 0) return true;
    const x = b[bo] - a[ao], y = b[bo + 1] - a[ao + 1], z = b[bo + 2] - a[ao + 2];
    return Math.sqrt(x * x + y * y + z * z) + b[bo + 3] <= a[ao + 3];
  },
  containsPoint(a, ao, p, po) {
    const x = p[po] - a[ao], y = p[po + 1] - a[ao + 1], z = p[po + 2] - a[ao + 2];
    return a[ao + 3] >= 0 && x * x + y * y + z * z <= a[ao + 3] * a[ao + 3];
  },
  overlaps(a, ao, b, bo) {
    const x = b[bo] - a[ao], y = b[bo + 1] - a[ao + 1], z = b[bo + 2] - a[ao + 2];
    const reach = a[ao + 3] + b[bo + 3];
    return a[ao + 3] >= 0 && b[bo + 3] >= 0 && x * x + y * y + z * z <= reach * reach;
  },
  overlapsAabb(a, ao, box, bo) {
    let d = 0;
    for (let i = 0; i < 3; i++) {
      const v = a[ao + i], near = Math.min(Math.max(v, box[bo + i]), box[bo + 3 + i]);
      d += (v - near) * (v - near);
    }
    return a[ao + 3] >= 0 && !aabb.isEmpty(box, bo) && d <= a[ao + 3] * a[ao + 3];
  },
  // After an affine matrix. The radius grows by a bound on the largest stretch: the largest row sum of |M^T M|. It is
  // exact for turns and per-axis scales (the columns are then at right angles) and never too small under shear.
  transform(out, o, m, mo, a, ao) {
    const x = a[ao], y = a[ao + 1], z = a[ao + 2], radius = a[ao + 3];
    const ax = m[mo], ay = m[mo + 1], az = m[mo + 2], bx = m[mo + 4], by = m[mo + 5], bz = m[mo + 6];
    const cx = m[mo + 8], cy = m[mo + 9], cz = m[mo + 10];
    const ab = Math.abs(ax * bx + ay * by + az * bz), ac = Math.abs(ax * cx + ay * cy + az * cz), bc = Math.abs(bx * cx + by * cy + bz * cz);
    const stretch = Math.max(ax * ax + ay * ay + az * az + ab + ac, bx * bx + by * by + bz * bz + ab + bc, cx * cx + cy * cy + cz * cz + ac + bc);
    out[o] = ax * x + bx * y + cx * z + m[mo + 12];
    out[o + 1] = ay * x + by * y + cy * z + m[mo + 13];
    out[o + 2] = az * x + bz * y + cz * z + m[mo + 14];
    out[o + 3] = radius < 0 ? radius : radius * Math.sqrt(stretch);
  },
};

export const plane = {
  // The plane through a point with the given normal, scaled to unit length.
  fromPointNormal(out, o, p, po, n, no) {
    const x = n[no], y = n[no + 1], z = n[no + 2];
    const k = 1 / Math.sqrt(x * x + y * y + z * z);
    const d = -(x * p[po] + y * p[po + 1] + z * p[po + 2]) * k;
    out[o] = x * k; out[o + 1] = y * k; out[o + 2] = z * k; out[o + 3] = d;
  },
  // Signed distance of a point from a unit plane, written to out[o].
  distanceInto(out, o, a, ao, p, po) { out[o] = a[ao] * p[po] + a[ao + 1] * p[po + 1] + a[ao + 2] * p[po + 2] + a[ao + 3]; },
};

// The ray tests return whether the ray hits at a distance of zero or more, and only then write out[o] (the distance to
// the first point of the volume, zero from inside it).
export function rayAabb(out, o, ray, ro, box, bo) {
  R[0] = 0; R[1] = Infinity;
  for (let i = 0; i < 3; i++) {
    const from = ray[ro + i], d = ray[ro + 3 + i], low = box[bo + i], high = box[bo + 3 + i];
    if (low > high) return false;
    if (d === 0) {   // along a pair of faces: inside the slab for ever or never
      if (from < low || from > high) return false;
      continue;
    }
    const k = 1 / d, a = (low - from) * k, b = (high - from) * k;
    R[0] = Math.max(R[0], Math.min(a, b));
    R[1] = Math.min(R[1], Math.max(a, b));
  }
  if (R[0] > R[1]) return false;
  out[o] = R[0];
  return true;
}

export function raySphere(out, o, ray, ro, s, so) {
  const x = ray[ro] - s[so], y = ray[ro + 1] - s[so + 1], z = ray[ro + 2] - s[so + 2], radius = s[so + 3];
  const dx = ray[ro + 3], dy = ray[ro + 4], dz = ray[ro + 5];
  if (radius < 0) return false;
  const c = x * x + y * y + z * z - radius * radius;
  if (c <= 0) { out[o] = 0; return true; }
  const a = dx * dx + dy * dy + dz * dz, b = x * dx + y * dy + z * dz;
  const disc = b * b - a * c;
  if (b >= 0 || disc < 0 || a === 0) return false;
  out[o] = c / (-b + Math.sqrt(disc));   // the near root, in the form that does not subtract like from like
  return true;
}

// Möller and Trumbore, "Fast, minimum storage ray-triangle intersection", 1997. Both sides are hit. The triangle is
// nine numbers. Writes out[o] distance, out[o+1] and out[o+2] the weights of the second and third corner.
export function rayTriangle(out, o, ray, ro, tri, to) {
  const e1x = tri[to + 3] - tri[to], e1y = tri[to + 4] - tri[to + 1], e1z = tri[to + 5] - tri[to + 2];
  const e2x = tri[to + 6] - tri[to], e2y = tri[to + 7] - tri[to + 1], e2z = tri[to + 8] - tri[to + 2];
  const dx = ray[ro + 3], dy = ray[ro + 4], dz = ray[ro + 5];
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det === 0) return false;
  const k = 1 / det;
  const sx = ray[ro] - tri[to], sy = ray[ro + 1] - tri[to + 1], sz = ray[ro + 2] - tri[to + 2];
  const u = (sx * px + sy * py + sz * pz) * k;
  if (u < 0 || u > 1) return false;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * k;
  if (v < 0 || u + v > 1) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * k;
  if (!(t >= 0)) return false;
  out[o] = t; out[o + 1] = u; out[o + 2] = v;
  return true;
}

// Both sides are hit. A ray that runs along the plane misses, even when it lies in it.
export function rayPlane(out, o, ray, ro, p, po) {
  const facing = p[po] * ray[ro + 3] + p[po + 1] * ray[ro + 4] + p[po + 2] * ray[ro + 5];
  if (facing === 0) return false;
  const t = -(p[po] * ray[ro] + p[po + 1] * ray[ro + 1] + p[po + 2] * ray[ro + 2] + p[po + 3]) / facing;
  if (!(t >= 0)) return false;
  out[o] = t;
  return true;
}
