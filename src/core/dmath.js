// Transcendental functions that give the same bits on every machine. The platform's Math versions do not (plan.md section 1).
//
// A port of fdlibm 5.3 (https://netlib.org/fdlibm/) and, for log2, FreeBSD msun's e_log2.c and k_log.h. Original notice:
//   Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
//   Developed at SunSoft, a Sun Microsystems, Inc. business.
//   Permission to use, copy, modify, and distribute this software is freely granted, provided that this notice is preserved.
//
// Two forms of every function. `sin(x)` returns a number and is for cold code. `sinAt(out, o, src, s)` reads src[s] and writes
// out[o], and is for per-entity and per-frame code: no double crosses a call, so nothing is boxed (plan.md section 4). For that
// reason the workers below take no arguments but small integers and pass every double through the register file R.
// tools/golden checks every result against the original C, bit for bit.

const F = new Float64Array(1);
const I = new Int32Array(F.buffer);   // little-endian (asserted at boot): I[1] is the high word, I[0] the low word

const R = new Float64Array(9);
const X = 0, Y = 1, OUT = 2;          // arguments and result of a public function
const KX = 3, KY = 4, KR = 5;         // arguments and result of a trigonometric kernel
const Y0 = 6, Y1 = 7;                 // reduced argument, head and tail
const S = 8;                          // value being scaled

const TWO24 = 16777216.0, TWON24 = 5.96046447753906250000e-08;
const TWO54 = 1.80143985094819840000e+16, TWOM54 = 5.55111512312578270212e-17;
const TWO53 = 9007199254740992.0;
const HUGE = 1.0e300, TINY = 1.0e-300;

// ---- scaling ----

// R[S] *= 2^n, exactly, including into and out of the subnormals.
function scale(n) {
  let x = R[S];
  F[0] = x;
  let hx = I[1];
  const lx = I[0];
  let k = (hx & 0x7ff00000) >> 20;
  if (k === 0) {
    if ((lx | (hx & 0x7fffffff)) === 0) return;
    x *= TWO54;
    F[0] = x;
    hx = I[1];
    k = ((hx & 0x7ff00000) >> 20) - 54;
    if (n < -50000) { R[S] = TINY * x; return; }
  }
  if (k === 0x7ff) { R[S] = x + x; return; }
  k = k + n;
  if (k > 0x7fe) { R[S] = x < 0 ? -HUGE * HUGE : HUGE * HUGE; return; }
  F[0] = x;
  if (k > 0) { I[1] = (hx & 0x800fffff) | (k << 20); R[S] = F[0]; return; }
  if (k <= -54) {
    if (n > 50000) R[S] = x < 0 ? -HUGE * HUGE : HUGE * HUGE;
    else R[S] = x < 0 ? -TINY * TINY : TINY * TINY;
    return;
  }
  k += 54;
  I[1] = (hx & 0x800fffff) | (k << 20);
  R[S] = F[0] * TWOM54;
}

// ---- argument reduction by pi/2 ----

// 2/pi in 24-bit pieces.
const TWO_OVER_PI = Int32Array.from([
  0xA2F983, 0x6E4E44, 0x1529FC, 0x2757D1, 0xF534DD, 0xC0DB62, 0x95993C, 0x439041, 0xFE5163, 0xABDEBB, 0xC561B7,
  0x246E3A, 0x424DD2, 0xE00649, 0x2EEA09, 0xD1921C, 0xFE1DEB, 0x1CB129, 0xA73EE8, 0x8235F5, 0x2EBB44, 0x84E99C,
  0x7026B4, 0x5F7E41, 0x3991D6, 0x398353, 0x39F49C, 0x845F8B, 0xBDF928, 0x3B1FF8, 0x97FFDE, 0x05980F, 0xEF2F11,
  0x8B5A0A, 0x6D1F6D, 0x367ECF, 0x27CB09, 0xB74F46, 0x3F669E, 0x5FEA2D, 0x7527BA, 0xC7EBE5, 0xF17B3D, 0x0739F7,
  0x8A5292, 0xEA6BFB, 0x5FB11F, 0x8D5D08, 0x560330, 0x46FC7B, 0x6BABF0, 0xCFBC20, 0x9AF436, 0x1DA9E3, 0x91615E,
  0xE61B08, 0x659985, 0x5F14A0, 0x68408D, 0xFFD880, 0x4D7327, 0x310606, 0x1556CA, 0x73A8C9, 0x60E27B, 0xC08C6B]);
// High words of the first 32 multiples of pi/2: those need the slower path even when small.
const NPIO2_HW = Int32Array.from([
  0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C, 0x4025FDBB, 0x402921FB, 0x402C463A, 0x402F6A7A,
  0x4031475C, 0x4032D97C, 0x40346B9C, 0x4035FDBB, 0x40378FDB, 0x403921FB, 0x403AB41B, 0x403C463A, 0x403DD85A, 0x403F6A7A,
  0x40407E4C, 0x4041475C, 0x4042106C, 0x4042D97C, 0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB, 0x4046C6CB, 0x40478FDB,
  0x404858EB, 0x404921FB]);
const PIO2 = Float64Array.from([
  1.57079625129699707031e+00, 7.54978941586159635335e-08, 5.39030252995776476554e-15, 3.28200341580791294123e-22,
  1.27065575308067607349e-29, 1.22933308981111328932e-36, 2.73370053816464559624e-44, 2.16741683877804819444e-51]);
const INVPIO2 = 6.36619772367581382433e-01;
const PIO2_1 = 1.57079632673412561417e+00, PIO2_1T = 6.07710050650619224932e-11;
const PIO2_2 = 6.07710050630396597660e-11, PIO2_2T = 2.02226624879595063154e-21;
const PIO2_3 = 2.02226624871116645580e-21, PIO2_3T = 8.47842766036889956997e-32;

const TX = new Float64Array(3);
const FQ = new Float64Array(20), Q = new Float64Array(20), Fv = new Float64Array(20);
const IQ = new Int32Array(20);
const JK = 4;   // terms needed for a double with its tail

// Payne-Hanek for huge arguments: TX[0..nx-1] times 2^e0, reduced into R[Y0] + R[Y1]. Returns the octant.
function reduceHuge(e0, nx) {
  const jx = nx - 1;
  let jv = ((e0 - 3) / 24) | 0;
  if (jv < 0) jv = 0;
  let q0 = e0 - 24 * (jv + 1);
  for (let i = 0, j = jv - jx; i <= jx + JK; i++, j++) Fv[i] = j < 0 ? 0 : TWO_OVER_PI[j];
  for (let i = 0; i <= JK; i++) {
    let fw = 0;
    for (let j = 0; j <= jx; j++) fw += TX[j] * Fv[jx + i - j];
    Q[i] = fw;
  }
  let jz = JK, n = 0, ih = 0, z = 0;
  for (;;) {
    z = Q[jz];
    for (let i = 0, j = jz; j > 0; i++, j--) {
      const fw = (TWON24 * z) | 0;
      IQ[i] = (z - TWO24 * fw) | 0;
      z = Q[j - 1] + fw;
    }
    R[S] = z;
    scale(q0);
    z = R[S];
    z -= 8.0 * Math.floor(z * 0.125);
    n = z | 0;
    z -= n;
    ih = 0;
    if (q0 > 0) {
      const i = IQ[jz - 1] >> (24 - q0);
      n += i;
      IQ[jz - 1] -= i << (24 - q0);
      ih = IQ[jz - 1] >> (23 - q0);
    } else if (q0 === 0) ih = IQ[jz - 1] >> 23;
    else if (z >= 0.5) ih = 2;

    if (ih > 0) {   // the fraction is above a half: use 1 - fraction
      n += 1;
      let carry = 0;
      for (let i = 0; i < jz; i++) {
        const j = IQ[i];
        if (carry === 0) {
          if (j !== 0) { carry = 1; IQ[i] = 0x1000000 - j; }
        } else IQ[i] = 0xffffff - j;
      }
      if (q0 === 1) IQ[jz - 1] &= 0x7fffff;
      else if (q0 === 2) IQ[jz - 1] &= 0x3fffff;
      if (ih === 2) {
        z = 1 - z;
        if (carry !== 0) { R[S] = 1; scale(q0); z -= R[S]; }
      }
    }
    if (z !== 0) break;
    let bits = 0;
    for (let i = jz - 1; i >= JK; i--) bits |= IQ[i];
    if (bits !== 0) break;
    // Everything cancelled: take more terms of 2/pi and start again.
    let k = 1;
    while (IQ[JK - k] === 0) k++;
    for (let i = jz + 1; i <= jz + k; i++) {
      Fv[jx + i] = TWO_OVER_PI[jv + i];
      let fw = 0;
      for (let j = 0; j <= jx; j++) fw += TX[j] * Fv[jx + i - j];
      Q[i] = fw;
    }
    jz += k;
  }

  if (z === 0) {
    jz -= 1;
    q0 -= 24;
    while (IQ[jz] === 0) { jz--; q0 -= 24; }
  } else {
    R[S] = z;
    scale(-q0);
    z = R[S];
    if (z >= TWO24) {
      const fw = (TWON24 * z) | 0;
      IQ[jz] = (z - TWO24 * fw) | 0;
      jz += 1;
      q0 += 24;
      IQ[jz] = fw;
    } else IQ[jz] = z | 0;
  }
  R[S] = 1;
  scale(q0);
  let weight = R[S];
  for (let i = jz; i >= 0; i--) { Q[i] = weight * IQ[i]; weight *= TWON24; }
  for (let i = jz; i >= 0; i--) {
    let fw = 0;
    for (let k = 0; k <= JK && k <= jz - i; k++) fw += PIO2[k] * Q[i + k];
    FQ[jz - i] = fw;
  }
  let fw = 0;
  for (let i = jz; i >= 0; i--) fw += FQ[i];
  R[Y0] = ih === 0 ? fw : -fw;
  fw = FQ[0] - fw;
  for (let i = 1; i <= jz; i++) fw += FQ[i];
  R[Y1] = ih === 0 ? fw : -fw;
  return n & 7;
}

// Reduces R[X] to R[Y0] + R[Y1] in about [-pi/4, pi/4] and returns how many quarter turns were removed.
// Only for finite arguments above pi/4; the callers see to that.
function reduce() {
  const x = R[X];
  F[0] = x;
  const hx = I[1], lx = I[0];
  const ix = hx & 0x7fffffff;
  if (ix < 0x4002d97c) {   // below 3pi/4: one quarter turn
    if (hx > 0) {
      let z = x - PIO2_1;
      if (ix !== 0x3ff921fb) {
        R[Y0] = z - PIO2_1T;
        R[Y1] = (z - R[Y0]) - PIO2_1T;
      } else {   // near pi/2 more bits are needed
        z -= PIO2_2;
        R[Y0] = z - PIO2_2T;
        R[Y1] = (z - R[Y0]) - PIO2_2T;
      }
      return 1;
    }
    let z = x + PIO2_1;
    if (ix !== 0x3ff921fb) {
      R[Y0] = z + PIO2_1T;
      R[Y1] = (z - R[Y0]) + PIO2_1T;
    } else {
      z += PIO2_2;
      R[Y0] = z + PIO2_2T;
      R[Y1] = (z - R[Y0]) + PIO2_2T;
    }
    return -1;
  }
  if (ix <= 0x413921fb) {   // up to 2^19 * pi/2: subtract n * pi/2 in pieces
    const t = Math.abs(x);
    const n = (t * INVPIO2 + 0.5) | 0;
    const fn = n;
    let r = t - fn * PIO2_1;
    let w = fn * PIO2_1T;
    let y0 = r - w;
    if (!(n < 32 && ix !== NPIO2_HW[n - 1])) {
      const j = ix >> 20;
      F[0] = y0;
      let i = j - ((I[1] >> 20) & 0x7ff);
      if (i > 16) {   // the subtraction cancelled: a second round
        let u = r;
        w = fn * PIO2_2;
        r = u - w;
        w = fn * PIO2_2T - ((u - r) - w);
        y0 = r - w;
        F[0] = y0;
        i = j - ((I[1] >> 20) & 0x7ff);
        if (i > 49) {   // and a third
          u = r;
          w = fn * PIO2_3;
          r = u - w;
          w = fn * PIO2_3T - ((u - r) - w);
          y0 = r - w;
        }
      }
    }
    const y1 = (r - y0) - w;
    if (hx < 0) { R[Y0] = -y0; R[Y1] = -y1; return -n; }
    R[Y0] = y0;
    R[Y1] = y1;
    return n;
  }
  // Huge: split |x| into three 24-bit integers and an exponent.
  const e0 = (ix >> 20) - 1046;
  F[0] = x;
  I[0] = lx;
  I[1] = ix - (e0 << 20);
  let z = F[0];
  for (let i = 0; i < 2; i++) {
    TX[i] = z | 0;
    z = (z - TX[i]) * TWO24;
  }
  TX[2] = z;
  let nx = 3;
  while (TX[nx - 1] === 0) nx--;
  const n = reduceHuge(e0, nx);
  if (hx < 0) { R[Y0] = -R[Y0]; R[Y1] = -R[Y1]; return -n; }
  return n;
}

// ---- trigonometric kernels, |x| below pi/4 ----

const S1 = -1.66666666666666324348e-01, S2 = 8.33333333332248946124e-03, S3 = -1.98412698298579493134e-04;
const S4 = 2.75573137070700676789e-06, S5 = -2.50507602534068634195e-08, S6 = 1.58969099521155010221e-10;

// sin(R[KX] + R[KY]) into R[KR]; hasTail 0 means R[KY] is zero.
function kernelSin(hasTail) {
  const x = R[KX], y = R[KY];
  F[0] = x;
  if ((I[1] & 0x7fffffff) < 0x3e400000) { R[KR] = x; return; }
  const z = x * x;
  const v = z * x;
  const r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  R[KR] = hasTail === 0 ? x + v * (S1 + z * r) : x - ((z * (0.5 * y - v * r) - y) - v * S1);
}

const C1 = 4.16666666666666019037e-02, C2 = -1.38888888888741095749e-03, C3 = 2.48015872894767294178e-05;
const C4 = -2.75573143513906633035e-07, C5 = 2.08757232129817482790e-09, C6 = -1.13596475577881948265e-11;

// cos(R[KX] + R[KY]) into R[KR].
function kernelCos() {
  const x = R[KX], y = R[KY];
  F[0] = x;
  const ix = I[1] & 0x7fffffff;
  if (ix < 0x3e400000) { R[KR] = 1; return; }
  const z = x * x;
  const r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
  if (ix < 0x3fd33333) { R[KR] = 1 - (0.5 * z - (z * r - x * y)); return; }
  let qx = 0.28125;
  if (ix <= 0x3fe90000) {   // about x/4, so that 1 - qx is exact
    I[1] = ix - 0x00200000;
    I[0] = 0;
    qx = F[0];
  }
  const hz = 0.5 * z - qx;
  const a = 1 - qx;
  R[KR] = a - (hz - (z * r - x * y));
}

const T = Float64Array.from([
  3.33333333333334091986e-01, 1.33333333333201242699e-01, 5.39682539762260521377e-02, 2.18694882948595424599e-02,
  8.86323982359930005737e-03, 3.59207910759131235356e-03, 1.45620945432529025516e-03, 5.88041240820264096874e-04,
  2.46463134818469906812e-04, 7.81794442939557092300e-05, 7.14072491382608190305e-05, -1.85586374855275456654e-05,
  2.59073051863633712884e-05]);
const PIO4 = 7.85398163397448278999e-01, PIO4LO = 3.06161699786838301793e-17;

// tan (side 1) or -1/tan (side -1) of R[KX] + R[KY] into R[KR].
function kernelTan(side) {
  let x = R[KX], y = R[KY];
  F[0] = x;
  const hx = I[1], lx = I[0];
  const ix = hx & 0x7fffffff;
  if (ix < 0x3e300000) {   // below 2^-28
    if (((ix | lx) | (side + 1)) === 0) { R[KR] = 1 / Math.abs(x); return; }
    if (side === 1) { R[KR] = x; return; }
    const w = x + y;
    F[0] = w;
    I[0] = 0;
    const z = F[0];
    const v = y - (z - x);
    const a = -1 / w;
    F[0] = a;
    I[0] = 0;
    const t = F[0];
    const s = 1 + t * z;
    R[KR] = t + a * (s + t * v);
    return;
  }
  const big = ix >= 0x3fe59428;   // above 0.6744: use pi/4 - x
  if (big) {
    if (hx < 0) { x = -x; y = -y; }
    x = (PIO4 - x) + (PIO4LO - y);
    y = 0;
  }
  let z = x * x;
  let w = z * z;
  let r = T[1] + w * (T[3] + w * (T[5] + w * (T[7] + w * (T[9] + w * T[11]))));
  let v = z * (T[2] + w * (T[4] + w * (T[6] + w * (T[8] + w * (T[10] + w * T[12])))));
  let s = z * x;
  r = y + z * (s * (r + v) + y);
  r += T[0] * s;
  w = x + r;
  if (big) {
    v = side;
    R[KR] = (1 - ((hx >> 30) & 2)) * (v - 2.0 * (x - (w * w / (w + v) - r)));
    return;
  }
  if (side === 1) { R[KR] = w; return; }
  F[0] = w;
  I[0] = 0;
  z = F[0];
  v = r - (z - x);
  const a = -1.0 / w;
  F[0] = a;
  I[0] = 0;
  const t = F[0];
  s = 1.0 + t * z;
  R[KR] = t + a * (s + t * v);
}

// ---- sin cos tan ----

// The high word of |R[X]|.
function magnitude() {
  F[0] = R[X];
  return I[1] & 0x7fffffff;
}

// sin, and cos as sin a quarter turn on.
function sinusoid(shift) {
  const x = R[X];
  const ix = magnitude();
  let quadrant = shift;
  if (ix <= 0x3fe921fb) {
    R[KX] = x;
    R[KY] = 0;
    if (shift === 0) kernelSin(0); else kernelCos();
    R[OUT] = R[KR];
    return;
  }
  if (ix >= 0x7ff00000) { R[OUT] = x - x; return; }
  quadrant = (reduce() + shift) & 3;
  R[KX] = R[Y0];
  R[KY] = R[Y1];
  if (quadrant & 1) kernelCos(); else kernelSin(1);
  R[OUT] = quadrant & 2 ? -R[KR] : R[KR];
}

function tanCore() {
  const x = R[X];
  const ix = magnitude();
  let side = 1;
  if (ix <= 0x3fe921fb) {
    R[KX] = x;
    R[KY] = 0;
  } else {
    if (ix >= 0x7ff00000) { R[OUT] = x - x; return; }
    side = 1 - ((reduce() & 1) << 1);
    R[KX] = R[Y0];
    R[KY] = R[Y1];
  }
  kernelTan(side);
  R[OUT] = R[KR];
}

// ---- asin acos atan atan2 ----

const PI = 3.14159265358979311600e+00, PI_LO = 1.2246467991473531772E-16;
const PIO2_HI = 1.57079632679489655800e+00, PIO2_LO = 6.12323399573676603587e-17;
const PIO4_HI = 7.85398163397448278999e-01;
const PS0 = 1.66666666666666657415e-01, PS1 = -3.25565818622400915405e-01, PS2 = 2.01212532134862925881e-01;
const PS3 = -4.00555345006794114027e-02, PS4 = 7.91534994289814532176e-04, PS5 = 3.47933107596021167570e-05;
const QS1 = -2.40339491173441421878e+00, QS2 = 2.02094576023350569471e+00, QS3 = -6.88283971605453293030e-01;
const QS4 = 7.70381505559019352791e-02;

// The rational (asin(x) - x) / x^3 at R[KX] = x^2, into R[KR].
function arcRatio() {
  const z = R[KX];
  const p = z * (PS0 + z * (PS1 + z * (PS2 + z * (PS3 + z * (PS4 + z * PS5)))));
  const q = 1 + z * (QS1 + z * (QS2 + z * (QS3 + z * QS4)));
  R[KR] = p / q;
}

function asinCore() {
  const x = R[X];
  F[0] = x;
  const hx = I[1], lx = I[0];
  const ix = hx & 0x7fffffff;
  if (ix >= 0x3ff00000) {
    if (((ix - 0x3ff00000) | lx) === 0) R[OUT] = x * PIO2_HI + x * PIO2_LO;
    else R[OUT] = NaN;
    return;
  }
  if (ix < 0x3fe00000) {
    if (ix < 0x3e400000) { R[OUT] = x; return; }
    R[KX] = x * x;
    arcRatio();
    R[OUT] = x + x * R[KR];
    return;
  }
  const t = (1 - Math.abs(x)) * 0.5;
  R[KX] = t;
  arcRatio();
  const ratio = R[KR];
  const s = Math.sqrt(t);
  let result;
  if (ix >= 0x3fef3333) result = PIO2_HI - (2.0 * (s + s * ratio) - PIO2_LO);
  else {
    F[0] = s;
    I[0] = 0;
    const w = F[0];
    const c = (t - w * w) / (s + w);
    const p = 2.0 * s * ratio - (PIO2_LO - 2.0 * c);
    const q = PIO4_HI - 2.0 * w;
    result = PIO4_HI - (p - q);
  }
  R[OUT] = hx > 0 ? result : -result;
}

function acosCore() {
  const x = R[X];
  F[0] = x;
  const hx = I[1], lx = I[0];
  const ix = hx & 0x7fffffff;
  if (ix >= 0x3ff00000) {
    if (((ix - 0x3ff00000) | lx) === 0) R[OUT] = hx > 0 ? 0 : PI + 2.0 * PIO2_LO;
    else R[OUT] = NaN;
    return;
  }
  if (ix < 0x3fe00000) {
    if (ix <= 0x3c600000) { R[OUT] = PIO2_HI + PIO2_LO; return; }
    R[KX] = x * x;
    arcRatio();
    R[OUT] = PIO2_HI - (x - (PIO2_LO - x * R[KR]));
  } else if (hx < 0) {
    const z = (1 + x) * 0.5;
    R[KX] = z;
    arcRatio();
    const s = Math.sqrt(z);
    const w = R[KR] * s - PIO2_LO;
    R[OUT] = PI - 2.0 * (s + w);
  } else {
    const z = (1 - x) * 0.5;
    R[KX] = z;
    arcRatio();
    const s = Math.sqrt(z);
    F[0] = s;
    I[0] = 0;
    const df = F[0];
    const c = (z - df * df) / (s + df);
    const w = R[KR] * s + c;
    R[OUT] = 2.0 * (df + w);
  }
}

const ATANHI = Float64Array.from([
  4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00]);
const ATANLO = Float64Array.from([
  2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17]);
const AT = Float64Array.from([
  3.33333333333329318027e-01, -1.99999999998764832476e-01, 1.42857142725034663711e-01, -1.11111104054623557880e-01,
  9.09088713343650656196e-02, -7.69187620504482999495e-02, 6.66107313738753120669e-02, -5.83357013379057348645e-02,
  4.97687799461593236017e-02, -3.65315727442169155270e-02, 1.62858201153657823623e-02]);

function atanCore() {
  let x = R[X];
  F[0] = x;
  const hx = I[1], lx = I[0];
  const ix = hx & 0x7fffffff;
  if (ix >= 0x44100000) {   // beyond 2^66
    if (ix > 0x7ff00000 || (ix === 0x7ff00000 && lx !== 0)) R[OUT] = x + x;
    else R[OUT] = hx > 0 ? ATANHI[3] + ATANLO[3] : -ATANHI[3] - ATANLO[3];
    return;
  }
  let id = -1;
  if (ix < 0x3fdc0000) {
    if (ix < 0x3e200000) { R[OUT] = x; return; }
  } else {
    x = Math.abs(x);
    if (ix < 0x3ff30000) {
      if (ix < 0x3fe60000) { id = 0; x = (2.0 * x - 1) / (2.0 + x); }
      else { id = 1; x = (x - 1) / (x + 1); }
    } else if (ix < 0x40038000) { id = 2; x = (x - 1.5) / (1 + 1.5 * x); }
    else { id = 3; x = -1.0 / x; }
  }
  const z = x * x;
  const w = z * z;
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
  const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  if (id < 0) { R[OUT] = x - x * (s1 + s2); return; }
  const r = ATANHI[id] - ((x * (s1 + s2) - ATANLO[id]) - x);
  R[OUT] = hx < 0 ? -r : r;
}

// atan2(y = R[X], x = R[Y]).
function atan2Core() {
  const y = R[X], x = R[Y];
  F[0] = x;
  const hx = I[1], lx = I[0];
  const ix = hx & 0x7fffffff;
  F[0] = y;
  const hy = I[1], ly = I[0];
  const iy = hy & 0x7fffffff;
  if ((ix | ((lx | -lx) >>> 31)) > 0x7ff00000 || (iy | ((ly | -ly) >>> 31)) > 0x7ff00000) { R[OUT] = x + y; return; }
  if (((hx - 0x3ff00000) | lx) === 0) { atanCore(); return; }   // x is 1 and R[X] is still y
  const m = ((hy >> 31) & 1) | ((hx >> 30) & 2);   // signs of x and y
  if ((iy | ly) === 0) {
    R[OUT] = m < 2 ? y : m === 2 ? PI + TINY : -PI - TINY;
    return;
  }
  if ((ix | lx) === 0) { R[OUT] = hy < 0 ? -PIO2_HI - TINY : PIO2_HI + TINY; return; }
  if (ix === 0x7ff00000) {
    if (iy === 0x7ff00000) {
      R[OUT] = m === 0 ? PIO4_HI + TINY : m === 1 ? -PIO4_HI - TINY : m === 2 ? 3.0 * PIO4_HI + TINY : -3.0 * PIO4_HI - TINY;
    } else {
      R[OUT] = m === 0 ? 0 : m === 1 ? -0 : m === 2 ? PI + TINY : -PI - TINY;
    }
    return;
  }
  if (iy === 0x7ff00000) { R[OUT] = hy < 0 ? -PIO2_HI - TINY : PIO2_HI + TINY; return; }
  const k = (iy - ix) >> 20;
  let z;
  if (k > 60) z = PIO2_HI + 0.5 * PI_LO;
  else if (hx < 0 && k < -60) z = 0;
  else {
    R[X] = Math.abs(y / x);
    atanCore();
    z = R[OUT];
  }
  R[OUT] = m === 0 ? z : m === 1 ? -z : m === 2 ? PI - (z - PI_LO) : (z - PI_LO) - PI;
}

// ---- exp log log2 ----

const O_THRESHOLD = 7.09782712893383973096e+02, U_THRESHOLD = -7.45133219101941108420e+02;
const TWOM1000 = 9.33263618503218878990e-302;
const LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10;
const INVLN2 = 1.44269504088896338700e+00;
const P1 = 1.66666666666666019037e-01, P2 = -2.77777777770155933842e-03, P3 = 6.61375632143793436117e-05;
const P4 = -1.65339022054652515390e-06, P5 = 4.13813679705723846039e-08;

function expCore() {
  let x = R[X];
  F[0] = x;
  const xsb = I[1] >>> 31;
  const hx = I[1] & 0x7fffffff;
  if (hx >= 0x40862e42) {
    if (hx >= 0x7ff00000) {
      if (((hx & 0xfffff) | I[0]) !== 0) R[OUT] = x + x;
      else R[OUT] = xsb === 0 ? x : 0;
      return;
    }
    if (x > O_THRESHOLD) { R[OUT] = HUGE * HUGE; return; }
    if (x < U_THRESHOLD) { R[OUT] = TWOM1000 * TWOM1000; return; }
  }
  // Reduce to x = k ln2 + r.
  let k = 0, hi = 0, lo = 0;
  if (hx > 0x3fd62e42) {
    if (hx < 0x3ff0a2b2) {
      hi = x - (xsb ? -LN2_HI : LN2_HI);
      lo = xsb ? -LN2_LO : LN2_LO;
      k = 1 - xsb - xsb;
    } else {
      k = (INVLN2 * x + (xsb ? -0.5 : 0.5)) | 0;
      hi = x - k * LN2_HI;
      lo = k * LN2_LO;
    }
    x = hi - lo;
  } else if (hx < 0x3e300000) { R[OUT] = 1 + x; return; }
  const t = x * x;
  const c = x - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  if (k === 0) { R[OUT] = 1 - ((x * c) / (c - 2.0) - x); return; }
  const y = 1 - ((lo - (x * c) / (2.0 - c)) - hi);
  F[0] = y;
  if (k >= -1021) {
    I[1] = (I[1] + (k << 20)) | 0;
    R[OUT] = F[0];
  } else {
    I[1] = (I[1] + ((k + 1000) << 20)) | 0;
    R[OUT] = F[0] * TWOM1000;
  }
}

const LG1 = 6.666666666666735130e-01, LG2 = 3.999999999940941908e-01, LG3 = 2.857142874366239149e-01;
const LG4 = 2.222219843214978396e-01, LG5 = 1.818357216161805012e-01, LG6 = 1.531383769920937332e-01;
const LG7 = 1.479819860511658591e-01;

function logCore() {
  let x = R[X];
  F[0] = x;
  let hx = I[1];
  const lx = I[0];
  let k = 0;
  if (hx < 0x00100000) {
    if (((hx & 0x7fffffff) | lx) === 0) { R[OUT] = -Infinity; return; }
    if (hx < 0) { R[OUT] = NaN; return; }
    k -= 54;
    x *= TWO54;
    F[0] = x;
    hx = I[1];
  }
  if (hx >= 0x7ff00000) { R[OUT] = x + x; return; }
  k += (hx >> 20) - 1023;
  hx &= 0x000fffff;
  let i = (hx + 0x95f64) & 0x100000;
  F[0] = x;
  I[1] = hx | (i ^ 0x3ff00000);   // x or x/2, within [sqrt(2)/2, sqrt(2))
  k += i >> 20;
  const f = F[0] - 1.0;
  const dk = k;
  if ((0x000fffff & (2 + hx)) < 3) {   // |f| below 2^-20
    if (f === 0) { R[OUT] = k === 0 ? 0 : dk * LN2_HI + dk * LN2_LO; return; }
    const r = f * f * (0.5 - 0.33333333333333333 * f);
    R[OUT] = k === 0 ? f - r : dk * LN2_HI - ((r - dk * LN2_LO) - f);
    return;
  }
  const s = f / (2.0 + f);
  const z = s * s;
  i = hx - 0x6147a;
  const w = z * z;
  const j = 0x6b851 - hx;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  i |= j;
  const r = t2 + t1;
  if (i > 0) {
    const hfsq = 0.5 * f * f;
    R[OUT] = k === 0 ? f - (hfsq - s * (hfsq + r)) : dk * LN2_HI - ((hfsq - (s * (hfsq + r) + dk * LN2_LO)) - f);
  } else {
    R[OUT] = k === 0 ? f - s * (f - r) : dk * LN2_HI - ((s * (f - r) - dk * LN2_LO) - f);
  }
}

const IVLN2HI = 1.44269504072144627571e+00, IVLN2LO = 1.67517131648865118353e-10;

function log2Core() {
  let x = R[X];
  F[0] = x;
  let hx = I[1];
  const lx = I[0];
  let k = 0;
  if (hx < 0x00100000) {
    if (((hx & 0x7fffffff) | lx) === 0) { R[OUT] = -Infinity; return; }
    if (hx < 0) { R[OUT] = NaN; return; }
    k -= 54;
    x *= TWO54;
    F[0] = x;
    hx = I[1];
  }
  if (hx >= 0x7ff00000) { R[OUT] = x + x; return; }
  if (hx === 0x3ff00000 && lx === 0) { R[OUT] = 0; return; }
  k += (hx >> 20) - 1023;
  hx &= 0x000fffff;
  const i = (hx + 0x95f64) & 0x100000;
  F[0] = x;
  I[1] = hx | (i ^ 0x3ff00000);
  k += i >> 20;
  const y = k;
  const f = F[0] - 1.0;
  const hfsq = 0.5 * f * f;
  const s = f / (2.0 + f);
  const z = s * s;
  const w = z * z;
  const r = s * (hfsq + (z * (LG1 + w * (LG3 + w * (LG5 + w * LG7))) + w * (LG2 + w * (LG4 + w * LG6))));
  F[0] = f - hfsq;
  I[0] = 0;
  const hi = F[0];
  const lo = (f - hi) - hfsq + r;
  let valHi = hi * IVLN2HI;
  let valLo = (lo + hi) * IVLN2LO + lo * IVLN2HI;
  const sum = y + valHi;
  valLo += (y - sum) + valHi;
  valHi = sum;
  R[OUT] = valLo + valHi;
}

// ---- pow ----

const DP_H1 = 5.84962487220764160156e-01, DP_L1 = 1.35003920212974897128e-08;
const L1 = 5.99999999999994648725e-01, L2 = 4.28571428578550184252e-01, L3 = 3.33333329818377432918e-01;
const L4 = 2.72728123808534006489e-01, L5 = 2.30660745775561754067e-01, L6 = 2.06975017800338417784e-01;
const LG2F = 6.93147180559945286227e-01, LG2_H = 6.93147182464599609375e-01, LG2_L = -1.90465429995776804525e-09;
const OVT = 8.0085662595372944372e-0017;
const CP = 9.61796693925975554329e-01, CP_H = 9.61796700954437255859e-01, CP_L = -7.02846165095275826516e-09;
const IVLN2 = 1.44269504088896338700e+00, IVLN2_H = 1.44269502162933349609e+00, IVLN2_L = 1.92596299112661746887e-08;

// pow(x = R[X], y = R[Y]). The special cases are fdlibm's, which are also ECMAScript's: pow(±1, ±Infinity) and pow(1, NaN)
// are NaN, unlike in C99.
function powCore() {
  const x = R[X], y = R[Y];
  F[0] = x;
  const hx = I[1], lx = I[0];
  F[0] = y;
  const hy = I[1], ly = I[0];
  let ix = hx & 0x7fffffff;
  const iy = hy & 0x7fffffff;

  if ((iy | ly) === 0) { R[OUT] = 1; return; }
  if (ix > 0x7ff00000 || (ix === 0x7ff00000 && lx !== 0) || iy > 0x7ff00000 || (iy === 0x7ff00000 && ly !== 0)) {
    R[OUT] = x + y;
    return;
  }
  // For negative x: 0 if y is not an integer, 1 if odd, 2 if even.
  let yisint = 0;
  if (hx < 0) {
    if (iy >= 0x43400000) yisint = 2;
    else if (iy >= 0x3ff00000) {
      const k = (iy >> 20) - 0x3ff;
      if (k > 20) {
        const j = ly >>> (52 - k);
        if ((j << (52 - k)) === ly) yisint = 2 - (j & 1);
      } else if (ly === 0) {
        const j = iy >> (20 - k);
        if ((j << (20 - k)) === iy) yisint = 2 - (j & 1);
      }
    }
  }
  if (ly === 0) {
    if (iy === 0x7ff00000) {
      if (((ix - 0x3ff00000) | lx) === 0) R[OUT] = NaN;
      else if (ix >= 0x3ff00000) R[OUT] = hy >= 0 ? y : 0;
      else R[OUT] = hy < 0 ? -y : 0;
      return;
    }
    if (iy === 0x3ff00000) { R[OUT] = hy < 0 ? 1 / x : x; return; }
    if (hy === 0x40000000) { R[OUT] = x * x; return; }
    if (hy === 0x3fe00000 && hx >= 0) { R[OUT] = Math.sqrt(x); return; }
  }
  let ax = Math.abs(x);
  if (lx === 0 && (ix === 0x7ff00000 || ix === 0 || ix === 0x3ff00000)) {
    let z = ax;
    if (hy < 0) z = 1 / z;
    if (hx < 0) {
      if (((ix - 0x3ff00000) | yisint) === 0) z = NaN;
      else if (yisint === 1) z = -z;
    }
    R[OUT] = z;
    return;
  }
  let n = (hx >> 31) + 1;
  if ((n | yisint) === 0) { R[OUT] = NaN; return; }
  const sign = (n | (yisint - 1)) === 0 ? -1 : 1;

  // t1 + t2 = log2(|x|), with t1 short so that products with it are exact.
  let t1, t2;
  if (iy > 0x41e00000) {   // |y| above 2^31
    if (iy > 0x43f00000) {
      if (ix <= 0x3fefffff) { R[OUT] = hy < 0 ? HUGE * HUGE : TINY * TINY; return; }
      if (ix >= 0x3ff00000) { R[OUT] = hy > 0 ? HUGE * HUGE : TINY * TINY; return; }
    }
    if (ix < 0x3fefffff) { R[OUT] = hy < 0 ? sign * HUGE * HUGE : sign * TINY * TINY; return; }
    if (ix > 0x3ff00000) { R[OUT] = hy > 0 ? sign * HUGE * HUGE : sign * TINY * TINY; return; }
    const t = ax - 1;
    const w = (t * t) * (0.5 - t * (0.3333333333333333333333 - t * 0.25));
    const u = IVLN2_H * t;
    const v = t * IVLN2_L - w * IVLN2;
    F[0] = u + v;
    I[0] = 0;
    t1 = F[0];
    t2 = v - (t1 - u);
  } else {
    n = 0;
    if (ix < 0x00100000) {
      ax *= TWO53;
      n -= 53;
      F[0] = ax;
      ix = I[1];
    }
    n += (ix >> 20) - 0x3ff;
    const j = ix & 0x000fffff;
    ix = j | 0x3ff00000;
    let k;
    if (j <= 0x3988e) k = 0;          // below sqrt(3/2)
    else if (j < 0xbb67a) k = 1;      // below sqrt(3)
    else { k = 0; n += 1; ix -= 0x00100000; }
    F[0] = ax;
    I[1] = ix;
    ax = F[0];
    const bp = k ? 1.5 : 1.0;
    // ss = s_h + s_l = (ax - bp) / (ax + bp)
    let u = ax - bp;
    let v = 1 / (ax + bp);
    const ss = u * v;
    F[0] = ss;
    I[0] = 0;
    const sh = F[0];
    I[0] = 0;
    I[1] = ((ix >> 1) | 0x20000000) + 0x00080000 + (k << 18);
    let th = F[0];
    let tl = ax - (th - bp);
    const sl = v * ((u - sh * th) - sh * tl);
    let s2 = ss * ss;
    let r = s2 * s2 * (L1 + s2 * (L2 + s2 * (L3 + s2 * (L4 + s2 * (L5 + s2 * L6)))));
    r += sl * (sh + ss);
    s2 = sh * sh;
    F[0] = 3.0 + s2 + r;
    I[0] = 0;
    th = F[0];
    tl = r - ((th - 3.0) - s2);
    u = sh * th;
    v = sl * th + tl * ss;
    F[0] = u + v;
    I[0] = 0;
    const ph = F[0];
    const pl = v - (ph - u);
    const zh = CP_H * ph;
    const zl = CP_L * ph + pl * CP + (k ? DP_L1 : 0);
    const dph = k ? DP_H1 : 0;
    const t = n;
    F[0] = ((zh + zl) + dph) + t;
    I[0] = 0;
    t1 = F[0];
    t2 = zl - (((t1 - t) - dph) - zh);
  }

  // y * log2(x) = p_h + p_l
  F[0] = y;
  I[0] = 0;
  const y1 = F[0];
  const pl = (y - y1) * t1 + y * t2;
  let ph = y1 * t1;
  let z = pl + ph;
  F[0] = z;
  let j = I[1];
  let i = I[0];
  if (j >= 0x40900000) {   // z >= 1024
    if (((j - 0x40900000) | i) !== 0 || pl + OVT > z - ph) { R[OUT] = sign * HUGE * HUGE; return; }
  } else if ((j & 0x7fffffff) >= 0x4090cc00) {   // z <= -1075
    if (((j - (0xc090cc00 | 0)) | i) !== 0 || pl <= z - ph) { R[OUT] = sign * TINY * TINY; return; }
  }

  // 2^(p_h + p_l)
  i = j & 0x7fffffff;
  let k = (i >> 20) - 0x3ff;
  n = 0;
  if (i > 0x3fe00000) {   // |z| above a half: split off the nearest integer
    n = j + (0x00100000 >> (k + 1));
    k = ((n & 0x7fffffff) >> 20) - 0x3ff;
    F[0] = 0;
    I[1] = n & ~(0x000fffff >> k);
    const whole = F[0];
    n = ((n & 0x000fffff) | 0x00100000) >> (20 - k);
    if (j < 0) n = -n;
    ph -= whole;
  }
  F[0] = pl + ph;
  I[0] = 0;
  const t = F[0];
  const u = t * LG2_H;
  const v = (pl - (t - ph)) * LG2F + t * LG2_L;
  z = u + v;
  const w = v - (z - u);
  const zz = z * z;
  const c = z - zz * (P1 + zz * (P2 + zz * (P3 + zz * (P4 + zz * P5))));
  const r = (z * c) / (c - 2.0) - (w + z * w);
  z = 1 - (r - z);
  F[0] = z;
  j = (I[1] + (n << 20)) | 0;
  if ((j >> 20) <= 0) {   // subnormal result
    R[S] = z;
    scale(n);
    z = R[S];
  } else {
    I[1] = j;
    z = F[0];
  }
  R[OUT] = sign * z;
}

// ---- cbrt hypot ----

const B1 = 715094163, B2 = 696219795;
const CC = 5.42857142857142815906e-01, CD = -7.05306122448979611050e-01, CE = 1.41428571428571436819e+00;
const CF = 1.60714285714285720630e+00, CG = 3.57142857142857150787e-01;

function cbrtCore() {
  let x = R[X];
  F[0] = x;
  let hx = I[1];
  const sign = hx & 0x80000000;
  hx ^= sign;
  if (hx >= 0x7ff00000) { R[OUT] = x + x; return; }
  if ((hx | I[0]) === 0) { R[OUT] = x; return; }
  I[1] = hx;
  x = F[0];   // |x|
  let t;
  if (hx < 0x00100000) {   // subnormal
    F[0] = 0;
    I[1] = 0x43500000;
    F[0] = F[0] * x;
    I[1] = ((I[1] / 3) | 0) + B2;
    t = F[0];
  } else {
    F[0] = 0;
    I[1] = ((hx / 3) | 0) + B1;
    t = F[0];
  }
  let r = t * t / x;
  let s = CC + r * t;
  t *= CG + CF / (s + CE + CD / s);
  F[0] = t;
  I[0] = 0;
  I[1] += 1;   // rounded up, 20 bits
  t = F[0];
  s = t * t;
  r = x / s;
  const w = t + t;
  r = (r - t) / (w + r);
  t = t + t * r;
  F[0] = t;
  I[1] |= sign;
  R[OUT] = F[0];
}

// hypot(x = R[X], y = R[Y]).
function hypotCore() {
  const x = R[X], y = R[Y];
  F[0] = x;
  let ha = I[1] & 0x7fffffff;
  F[0] = y;
  let hb = I[1] & 0x7fffffff;
  let a, b;
  if (hb > ha) { a = y; b = x; const j = ha; ha = hb; hb = j; } else { a = x; b = y; }
  F[0] = a;
  I[1] = ha;
  a = F[0];
  F[0] = b;
  I[1] = hb;
  b = F[0];
  if (ha - hb > 0x3c00000) { R[OUT] = a + b; return; }   // ratio above 2^60
  let k = 0;
  if (ha > 0x5f300000) {   // a above 2^500
    if (ha >= 0x7ff00000) {   // infinity wins over NaN
      let w = a + b;
      F[0] = a;
      if (((ha & 0xfffff) | I[0]) === 0) w = a;
      F[0] = b;
      if (((hb ^ 0x7ff00000) | I[0]) === 0) w = b;
      R[OUT] = w;
      return;
    }
    ha -= 0x25800000;
    hb -= 0x25800000;
    k += 600;
    F[0] = a; I[1] = ha; a = F[0];
    F[0] = b; I[1] = hb; b = F[0];
  }
  if (hb < 0x20b00000) {   // b below 2^-500
    if (hb <= 0x000fffff) {   // subnormal or zero
      F[0] = b;
      if ((hb | I[0]) === 0) { R[OUT] = a; return; }
      F[0] = 0;
      I[1] = 0x7fd00000;   // 2^1022
      const up = F[0];
      b *= up;
      a *= up;
      k -= 1022;
    } else {
      ha += 0x25800000;
      hb += 0x25800000;
      k -= 600;
      F[0] = a; I[1] = ha; a = F[0];
      F[0] = b; I[1] = hb; b = F[0];
    }
  }
  let w = a - b;
  if (w > b) {
    F[0] = 0;
    I[1] = ha;
    const t1 = F[0];
    const t2 = a - t1;
    w = Math.sqrt(t1 * t1 - (b * (-b) - t2 * (a + t1)));
  } else {
    a = a + a;
    F[0] = 0;
    I[1] = hb;
    const y1 = F[0];
    const y2 = b - y1;
    F[0] = 0;
    I[1] = ha + 0x00100000;
    const t1 = F[0];
    const t2 = a - t1;
    w = Math.sqrt(t1 * y1 - (w * (-w) - (t1 * y2 + t2 * b)));
  }
  if (k !== 0) {
    F[0] = 1.0;
    I[1] += k << 20;
    w = F[0] * w;
  }
  R[OUT] = w;
}

// ---- public forms ----

export function sin(x) { R[X] = x; sinusoid(0); return R[OUT]; }
export function cos(x) { R[X] = x; sinusoid(1); return R[OUT]; }
export function tan(x) { R[X] = x; tanCore(); return R[OUT]; }
export function asin(x) { R[X] = x; asinCore(); return R[OUT]; }
export function acos(x) { R[X] = x; acosCore(); return R[OUT]; }
export function atan(x) { R[X] = x; atanCore(); return R[OUT]; }
export function atan2(y, x) { R[X] = y; R[Y] = x; atan2Core(); return R[OUT]; }
export function exp(x) { R[X] = x; expCore(); return R[OUT]; }
export function log(x) { R[X] = x; logCore(); return R[OUT]; }
export function log2(x) { R[X] = x; log2Core(); return R[OUT]; }
export function pow(x, y) { R[X] = x; R[Y] = y; powCore(); return R[OUT]; }
export function cbrt(x) { R[X] = x; cbrtCore(); return R[OUT]; }
export function hypot(x, y) { R[X] = x; R[Y] = y; hypotCore(); return R[OUT]; }

export function sinAt(out, o, src, s) { R[X] = src[s]; sinusoid(0); out[o] = R[OUT]; }
export function cosAt(out, o, src, s) { R[X] = src[s]; sinusoid(1); out[o] = R[OUT]; }
export function tanAt(out, o, src, s) { R[X] = src[s]; tanCore(); out[o] = R[OUT]; }
export function asinAt(out, o, src, s) { R[X] = src[s]; asinCore(); out[o] = R[OUT]; }
export function acosAt(out, o, src, s) { R[X] = src[s]; acosCore(); out[o] = R[OUT]; }
export function atanAt(out, o, src, s) { R[X] = src[s]; atanCore(); out[o] = R[OUT]; }
export function atan2At(out, o, ys, yo, xs, xo) { R[X] = ys[yo]; R[Y] = xs[xo]; atan2Core(); out[o] = R[OUT]; }
export function expAt(out, o, src, s) { R[X] = src[s]; expCore(); out[o] = R[OUT]; }
export function logAt(out, o, src, s) { R[X] = src[s]; logCore(); out[o] = R[OUT]; }
export function log2At(out, o, src, s) { R[X] = src[s]; log2Core(); out[o] = R[OUT]; }
export function powAt(out, o, xs, xo, ys, yo) { R[X] = xs[xo]; R[Y] = ys[yo]; powCore(); out[o] = R[OUT]; }
export function cbrtAt(out, o, src, s) { R[X] = src[s]; cbrtCore(); out[o] = R[OUT]; }
export function hypotAt(out, o, xs, xo, ys, yo) { R[X] = xs[xo]; R[Y] = ys[yo]; hypotCore(); out[o] = R[OUT]; }
