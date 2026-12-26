// The view volume as planes, from a view-projection matrix (Gribb and Hartmann, 2001). A frustum is FRUSTUM_SIZE numbers:
// six planes [nx, ny, nz, d] with unit normals pointing inwards, then a mask of the planes that exist. With the far end at
// infinity the far plane has no normal and is left out.
import { aabb } from './bounds.js';

export const FRUSTUM_SIZE = 25;
export const ALL_PLANES = 63;
export const OUTSIDE = -1;

const M = new Float64Array(16);

// Plane i is row w of the matrix plus sign * row `row`; with w = 0 it is the row alone.
function setPlane(f, o, i, row, sign, w) {
  const x = w * M[3] + sign * M[row], y = w * M[7] + sign * M[4 + row], z = w * M[11] + sign * M[8 + row];
  const d = w * M[15] + sign * M[12 + row];
  const len = Math.sqrt(x * x + y * y + z * z), at = o + i * 4;
  if (len <= 1e-12) {
    f[at] = 0; f[at + 1] = 0; f[at + 2] = 0; f[at + 3] = 0;
    return;
  }
  const k = 1 / len;
  f[at] = x * k; f[at + 1] = y * k; f[at + 2] = z * k; f[at + 3] = d * k;
  f[o + 24] |= 1 << i;
}

// The flag is a small integer, as in mat4's projections.
function extract(f, o, m, mo, gl) {
  for (let i = 0; i < 16; i++) M[i] = m[mo + i];
  f[o + 24] = 0;
  setPlane(f, o, 0, 0, 1, 1);    // left: w + x >= 0
  setPlane(f, o, 1, 0, -1, 1);   // right: w - x >= 0
  setPlane(f, o, 2, 1, 1, 1);    // bottom
  setPlane(f, o, 3, 1, -1, 1);   // top
  setPlane(f, o, 4, 2, -1, 1);   // near: w - z >= 0 (reversed depth)
  setPlane(f, o, 5, 2, 1, gl);   // far: z >= 0, or w + z >= 0
}
// For depth 1 -> 0, and for depth 1 -> -1 (mat4.perspective and perspectiveGL).
export function fromViewProjection(f, o, m, mo) { extract(f, o, m, mo, 0); }
export function fromViewProjectionGL(f, o, m, mo) { extract(f, o, m, mo, 1); }

// Both tests take the planes still in question and return OUTSIDE, or the mask of those the volume crosses (0: wholly
// inside). A tree passes a node's answer to its children, which then skip the planes the node is inside. "Crossing" is
// conservative: near a corner of the frustum a volume just outside two planes can be reported as crossing.
export function testAabb(f, o, box, bo, mask) {
  if (aabb.isEmpty(box, bo)) return OUTSIDE;
  let left = mask & f[o + 24];
  for (let i = 0; i < 6; i++) {
    if (!(left & (1 << i))) continue;
    const at = o + i * 4, x = f[at], y = f[at + 1], z = f[at + 2], d = f[at + 3];
    // The corner furthest along the normal, and the one furthest against it.
    const far = x * box[bo + (x >= 0 ? 3 : 0)] + y * box[bo + (y >= 0 ? 4 : 1)] + z * box[bo + (z >= 0 ? 5 : 2)] + d;
    if (far < 0) return OUTSIDE;
    const near = x * box[bo + (x >= 0 ? 0 : 3)] + y * box[bo + (y >= 0 ? 1 : 4)] + z * box[bo + (z >= 0 ? 2 : 5)] + d;
    if (near >= 0) left &= ~(1 << i);
  }
  return left;
}

export function testSphere(f, o, s, so, mask) {
  const radius = s[so + 3];
  if (radius < 0) return OUTSIDE;
  let left = mask & f[o + 24];
  for (let i = 0; i < 6; i++) {
    if (!(left & (1 << i))) continue;
    const at = o + i * 4;
    const d = f[at] * s[so] + f[at + 1] * s[so + 1] + f[at + 2] * s[so + 2] + f[at + 3];
    if (d < -radius) return OUTSIDE;
    if (d >= radius) left &= ~(1 << i);
  }
  return left;
}
