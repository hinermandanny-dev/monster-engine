// Per-entity functions of core, and the registry's idle frame, in loops of their own, for alloc.test: heap growth over 20,000 calls. Run in a child Node
// process, with and without inlining. Inputs and outputs are typed arrays, as plan.md section 4 asks. Complete for vec
// (alloc.test sees to it); of the other modules it is a chosen set of the functions, not all of them.
import { vec2, vec3, vec4 } from '../../src/core/vec.js';
import * as mat4 from '../../src/core/mat4.js';
import * as quat from '../../src/core/quat.js';
import * as dquat from '../../src/core/dquat.js';
import * as dm from '../../src/core/dmath.js';
import { aabb, rayAabb } from '../../src/core/bounds.js';
import * as frustum from '../../src/core/frustum.js';
import * as curves from '../../src/core/curves.js';
import * as springs from '../../src/core/springs.js';
import { createStreams } from '../../src/core/rng.js';
import { hashReset, hashWords, hashDigestInto, hash3At, HASH_STATE_WORDS } from '../../src/core/hash.js';
import { Clock } from '../../src/core/time.js';
import { createRegistry } from '../../src/assets/registry.js';

const A = new Float64Array(64), B = new Float64Array(64), C = new Float64Array(64);
const U = new Uint32Array(32), H = new Int32Array(HASH_STATE_WORDS), M = new Float64Array(48);
const F = new Float64Array(frustum.FRUSTUM_SIZE), K = new Float64Array(springs.SPRING_SIZE);
const rng = createStreams(3).stream('kernels');
const clock = new Clock();
for (let i = 0; i < 64; i++) { A[i] = Math.sin(i + 1) * 0.7; B[i] = Math.cos(i + 2) * 0.6; }
for (const at of [0, 4]) { quat.normalize(A, at, A, at); quat.normalize(B, at, B, at); }
const T = Float64Array.of(0.3, 1 / 60, 2.5);
const BOX = Float64Array.of(-1, -1, -1, 1, 1, 1), RAY = Float64Array.of(-3, 0.1, 0.2, 1, 0.01, 0.02);
mat4.perspective(M, 0, Float64Array.of(1, 1.5, 0.1), 0);
frustum.fromViewProjection(F, 0, M, 0);

// A registry as a settled frame finds it: assets ready, some depending on others, nothing under way.
const registry = createRegistry();
registry.loader('thing', { deps: (desc) => desc, load: () => 1 });
for (let i = 0; i < 50; i++) registry.acquire('thing', String(i), i ? [{ type: 'thing', key: '0', desc: [] }] : []);
for (let i = 0; i < 4; i++) registry.update();

export const KERNELS = {
  registry: () => { registry.update(); },
  vec3: () => { vec3.add(C, 0, A, 0, B, 0); vec3.cross(C, 4, A, 4, B, 4); vec3.normalize(C, 8, C, 0); vec3.lerp(C, 12, A, 0, B, 0, T, 0); },
  mat4: () => { mat4.compose(M, 16, A, 8, A, 0, BOX, 3); mat4.mul(M, 32, M, 0, M, 16); mat4.invertAffine(M, 32, M, 16); mat4.transformPoint(C, 0, M, 16, A, 0); },
  perspective: () => { mat4.perspective(M, 0, T, 0); },
  quat: () => { quat.mul(C, 0, A, 0, B, 0); quat.rotate(C, 4, A, 0, B, 4); quat.integrate(C, 8, A, 0, B, 8, T, 1); },
  nlerp: () => { quat.nlerp(C, 0, A, 0, B, 0, T, 0); },
  slerp: () => { quat.slerp(C, 0, A, 0, B, 0, T, 0); },
  dquat: () => { dquat.fromRotationTranslation(C, 0, A, 0, B, 8); dquat.transformPoint(C, 8, C, 0, A, 8); },
  dmath: () => { dm.sinAt(C, 0, A, 1); dm.atan2At(C, 1, A, 2, B, 3); dm.expAt(C, 2, A, 3); dm.powAt(C, 3, T, 2, A, 4); dm.hypotAt(C, 4, A, 5, B, 5); },
  rng: () => { rng.u32Into(U, 0); rng.unitInto(C, 0); rng.gaussianInto(C, 1); },
  hash: () => { hash3At(U, 1, 7, 3, -4, 5); hashReset(H, 1); hashWords(H, U, 0, 16); hashDigestInto(U, 2, H); },
  bounds: () => { aabb.union(C, 0, BOX, 0, A, 0); rayAabb(C, 8, RAY, 0, BOX, 0); },
  frustum: () => { frustum.testAabb(F, 0, BOX, 0, frustum.ALL_PLANES); },
  curves: () => { curves.bezier(C, 0, A, 0, 3, T, 0); curves.hermite(C, 4, A, 0, 3, T, 0); curves.ease(C, 8, 1, T, 0); },
  springs: () => { springs.springCoefficients(K, 0, T, 0, T, 1); springs.springStep(C, 16, C, 24, A, 0, 3, K, 0); springs.quatSpringStep(B, 0, C, 32, A, 4, K, 0); },
  clock: () => { clock.advance(T, 1); clock.alphaInto(C, 0); },
};

// Every vec function that writes into an array. set (numbers in) and dot, length, distance, vec2.cross (a number out)
// are the scalar forms, for cold code.
export const SCALAR = ['set', 'dot', 'length', 'distance'];
const SHAPES = {
  copy: (f) => () => f(C, 0, A, 0), normalize: (f) => () => f(C, 0, A, 0),
  add: (f) => () => f(C, 0, A, 0, B, 0), sub: (f) => () => f(C, 0, A, 0, B, 0), mul: (f) => () => f(C, 0, A, 0, B, 0),
  cross: (f) => () => f(C, 0, A, 0, B, 0), scale: (f) => () => f(C, 0, A, 0, T, 0),
  madd: (f) => () => f(C, 0, A, 0, B, 0, T, 0), lerp: (f) => () => f(C, 0, A, 0, B, 0, T, 0),
};
for (const [size, vec] of Object.entries({ vec2, vec3, vec4 })) {
  for (const [name, fn] of Object.entries(vec)) {
    if (SCALAR.includes(name) || (size === 'vec2' && name === 'cross')) continue;
    if (!SHAPES[name]) throw new Error(`${size}.${name}: the probe does not know how to call it`);
    KERNELS[`${size}.${name}`] = SHAPES[name](fn);
  }
}

const CALLS = 20_000;
const run = (body) => { for (let i = 0; i < CALLS; i++) body(); };

// { name: bytes above what an empty loop shows }.
export function probeKernels(used, gc) {
  const grown = (body) => {
    let least = Infinity;
    for (let attempt = 0; attempt < 3; attempt++) {
      gc();
      const before = used();
      run(body);
      least = Math.min(least, used() - before);
    }
    return least;
  };
  const empty = () => {};
  for (let i = 0; i < 3; i++) for (const body of [empty, ...Object.values(KERNELS)]) grown(body);
  const base = grown(empty);
  return Object.fromEntries(Object.entries(KERNELS).map(([name, body]) => [name, grown(body) - base]));
}
