// Damped springs solved exactly, so that the frame rate cannot change the motion: one step of dt lands where ten steps of
// dt / 10 do. A step of any spring is linear in the offset from the goal and the velocity:
//   offset' = k0 offset + k1 velocity        velocity' = k2 offset + k3 velocity
// The four numbers depend only on the spring and dt, so a system computes them once per tick (into a SPRING_SIZE slot)
// and applies them to any number of values. Scalars come from arrays ((dt, to) reads dt[to]).
// https://theorangeduck.com/page/spring-roll-call
import { expAt, sinAt, cosAt, atan2At } from './dmath.js';

export const SPRING_SIZE = 4;
const LN2 = 0.6931471805599453, TWO_PI = 6.283185307179586;
const W = new Float64Array(8);   // [0] rate w0, [1] ratio, [2] dt, then scratch for dmath
const K = new Float64Array(SPRING_SIZE);
const Q = new Float64Array(8);   // quaternion springs: [0..2] rotation vector, [3] and up scratch

// W[0] = undamped angular rate, W[1] = damping ratio, W[2] = dt.
function solve(k, ko) {
  const w = W[0], z = W[1], t = W[2];
  if (w === 0 || Math.abs(z - 1) < 1e-6) {
    W[3] = -w * t; expAt(W, 4, W, 3);
    const e = W[4];
    k[ko] = e * (1 + w * t); k[ko + 1] = e * t; k[ko + 2] = -e * w * w * t; k[ko + 3] = e * (1 - w * t);
  } else if (z < 1) {
    const a = z * w, wd = w * Math.sqrt(1 - z * z);
    W[3] = -a * t; expAt(W, 4, W, 3);
    W[5] = wd * t; cosAt(W, 6, W, 5); sinAt(W, 7, W, 5);
    const e = W[4], c = W[6], s = W[7] / wd;
    k[ko] = e * (c + a * s); k[ko + 1] = e * s; k[ko + 2] = -e * w * w * s; k[ko + 3] = e * (c - a * s);
  } else {
    const root = Math.sqrt(z * z - 1), r1 = -w * (z - root), r2 = -w * (z + root);
    W[3] = r1 * t; expAt(W, 4, W, 3);
    W[5] = r2 * t; expAt(W, 6, W, 5);
    const e1 = W[4], e2 = W[6], g = 1 / (r2 - r1);
    k[ko] = (r2 * e1 - r1 * e2) * g; k[ko + 1] = (e2 - e1) * g; k[ko + 2] = r1 * r2 * (e1 - e2) * g; k[ko + 3] = (r2 * e2 - r1 * e1) * g;
  }
}

// A spring of p[po] swings per second (undamped) and damping ratio p[po+1]: below 1 it overshoots, 1 is critical, above
// 1 it creeps.
export function springCoefficients(k, ko, p, po, dt, to) {
  W[0] = TWO_PI * Math.max(0, p[po]);
  W[1] = Math.max(0, p[po + 1]);
  W[2] = dt[to];
  solve(k, ko);
}
// A critically damped spring that covers about half the way in h[ho] seconds.
export function criticalCoefficients(k, ko, h, ho, dt, to) {
  W[0] = (2 * LN2) / Math.max(1e-5, h[ho]);
  W[1] = 1;
  W[2] = dt[to];
  solve(k, ko);
}

// Moves x[xo..xo+n-1] and their velocities one step towards the goals.
export function springStep(x, xo, v, vo, goal, go, n, k, ko) {
  const k0 = k[ko], k1 = k[ko + 1], k2 = k[ko + 2], k3 = k[ko + 3];
  for (let i = 0; i < n; i++) {
    const g = goal[go + i], y = x[xo + i] - g, s = v[vo + i];
    x[xo + i] = g + k0 * y + k1 * s;
    v[vo + i] = k2 * y + k3 * s;
  }
}

// The same for angles in radians, going the short way round. The angle comes out next to the goal's own value, so it may
// differ from the one given by whole turns.
export function angleSpringStep(x, xo, v, vo, goal, go, n, k, ko) {
  const k0 = k[ko], k1 = k[ko + 1], k2 = k[ko + 2], k3 = k[ko + 3];
  for (let i = 0; i < n; i++) {
    const g = goal[go + i], s = v[vo + i];
    let y = x[xo + i] - g;
    y -= TWO_PI * Math.round(y / TWO_PI);
    x[xo + i] = g + k0 * y + k1 * s;
    v[vo + i] = k2 * y + k3 * s;
  }
}

// For an orientation: q[qo..qo+3] is a unit quaternion, v[vo..vo+2] its angular velocity in world axes (radians per
// second). The spring works on the rotation vector from the goal. It is exact, like the others, while the velocity lies
// along that vector (a turn about one axis); a sideways velocity is followed to first order in dt.
export function quatSpringStep(q, qo, v, vo, goal, go, k, ko) {
  const k0 = k[ko], k1 = k[ko + 1], k2 = k[ko + 2], k3 = k[ko + 3];
  const x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3];
  const gx = goal[go], gy = goal[go + 1], gz = goal[go + 2], gw = goal[go + 3];
  // offset = q conjugate(goal), taken with w >= 0: the short way.
  let ox = -w * gx + x * gw - y * gz + z * gy;
  let oy = -w * gy + x * gz + y * gw - z * gx;
  let oz = -w * gz - x * gy + y * gx + z * gw;
  let ow = w * gw + x * gx + y * gy + z * gz;
  if (ow < 0) { ox = -ox; oy = -oy; oz = -oz; ow = -ow; }
  const len = Math.sqrt(ox * ox + oy * oy + oz * oz);
  let scale = 2;
  if (len > 1e-12) {
    Q[3] = len; Q[4] = ow;
    atan2At(Q, 5, Q, 3, Q, 4);
    scale = (2 * Q[5]) / len;
  }
  Q[0] = ox * scale; Q[1] = oy * scale; Q[2] = oz * scale;
  for (let i = 0; i < 3; i++) {
    const at = Q[i], s = v[vo + i];
    Q[i] = k0 * at + k1 * s;
    v[vo + i] = k2 * at + k3 * s;
  }
  const rx = Q[0], ry = Q[1], rz = Q[2];
  const angle = Math.sqrt(rx * rx + ry * ry + rz * rz);
  let a = 0.5, c = 1;
  if (angle > 1e-12) {
    Q[3] = angle * 0.5;
    sinAt(Q, 4, Q, 3); cosAt(Q, 5, Q, 3);
    a = Q[4] / angle; c = Q[5];
  }
  const dx = rx * a, dy = ry * a, dz = rz * a;
  // q = offset' goal
  const nx = c * gx + dx * gw + dy * gz - dz * gy;
  const ny = c * gy - dx * gz + dy * gw + dz * gx;
  const nz = c * gz + dx * gy - dy * gx + dz * gw;
  const nw = c * gw - dx * gx - dy * gy - dz * gz;
  const n = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
  q[qo] = nx * n; q[qo + 1] = ny * n; q[qo + 2] = nz * n; q[qo + 3] = nw * n;
}

// Exponential approach without a velocity: after h[ho] seconds half the distance to the goal is left.
export function damp(x, xo, goal, go, n, h, ho, dt, to) {
  W[3] = (-LN2 * dt[to]) / Math.max(1e-5, h[ho]);
  expAt(W, 4, W, 3);
  K[0] = W[4];
  for (let i = 0; i < n; i++) {
    const g = goal[go + i];
    x[xo + i] = g + (x[xo + i] - g) * K[0];
  }
}
