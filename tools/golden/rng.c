/* The reference for tests/golden/rng.json. Driven by rng.mjs, which cuts xoshiro.inc out of the authors' own file and puts
 * it and xxhash.h next to this one. pcg3d and pcg4d are the listings of Jarzynski and Olano, "Hash Functions for GPU
 * Rendering", JCGT 9(3) 2020, with HLSL's uint3/uint4 written as arrays. */
#include <stdio.h>
#include <stdint.h>
#define XXH_INLINE_ALL
#include "xxhash.h"
#include "xoshiro.inc"

static void pcg3d(uint32_t *v) {
  int i;
  for (i = 0; i < 3; i++) v[i] = v[i] * 1664525u + 1013904223u;
  v[0] += v[1] * v[2]; v[1] += v[2] * v[0]; v[2] += v[0] * v[1];
  for (i = 0; i < 3; i++) v[i] ^= v[i] >> 16u;
  v[0] += v[1] * v[2]; v[1] += v[2] * v[0]; v[2] += v[0] * v[1];
}
static void pcg4d(uint32_t *v) {
  int i;
  for (i = 0; i < 4; i++) v[i] = v[i] * 1664525u + 1013904223u;
  v[0] += v[1] * v[3]; v[1] += v[2] * v[0]; v[2] += v[0] * v[1]; v[3] += v[1] * v[2];
  for (i = 0; i < 4; i++) v[i] ^= v[i] >> 16u;
  v[0] += v[1] * v[3]; v[1] += v[2] * v[0]; v[2] += v[0] * v[1]; v[3] += v[1] * v[2];
}
static void list(const uint32_t *v, int n) {
  int i;
  printf("[");
  for (i = 0; i < n; i++) printf("%s%u", i ? "," : "", v[i]);
  printf("]");
}

int main(void) {
  static const uint32_t states[4][4] = { {1, 2, 3, 4}, {0, 0, 0, 1}, {0xffffffffu, 0xffffffffu, 0xffffffffu, 0xffffffffu},
    {0x9e3779b9u, 0x243f6a88u, 0xb7e15162u, 0x80000000u} };
  static const uint32_t seeds[5] = { 0, 1, 0x7fffffffu, 0x80000000u, 0xffffffffu };
  static const uint32_t points[8][4] = { {0, 0, 0, 0}, {1, 2, 3, 4}, {0xffffffffu, 0xffffffffu, 0xffffffffu, 0xffffffffu},
    {0x80000000u, 0, 0, 0}, {12345, 67890, 13579, 24680}, {0xdeadbeefu, 0xcafebabeu, 0x8badf00du, 0xfeedfaceu},
    {0xfffffffbu, 7, 0x10000u, 0xffffu}, {65535, 65536, 0x00ffffffu, 0x01000000u} };
  unsigned char bytes[200];
  uint32_t out[64];
  int i, k, n;
  for (i = 0; i < 200; i++) bytes[i] = (unsigned char)(i * 151 + 43);

  printf("{\"xoshiro\":[");
  for (k = 0; k < 4; k++) {
    for (i = 0; i < 4; i++) s[i] = states[k][i];
    for (i = 0; i < 48; i++) out[i] = next();
    printf("%s{\"state\":", k ? "," : ""); list(states[k], 4);
    printf(",\"first\":"); list(out, 48);
    for (i = 48; i < 100000; i++) out[0] = next();
    printf(",\"at100000\":%u}", out[0]);
  }
  printf("],\"xxh32\":[");
  for (k = 0; k < 5; k++) {
    printf("%s{\"seed\":%u,\"byLength\":[", k ? "," : "", seeds[k]);
    for (n = 0; n <= 200; n++) printf("%s%u", n ? "," : "", XXH32(bytes, (size_t)n, seeds[k]));
    printf("]}");
  }
  printf("],\"pcg\":[");
  for (k = 0; k < 8; k++) {
    uint32_t a[3], b[4];
    for (i = 0; i < 3; i++) a[i] = points[k][i];
    for (i = 0; i < 4; i++) b[i] = points[k][i];
    pcg3d(a); pcg4d(b);
    printf("%s{\"in\":", k ? "," : ""); list(points[k], 4);
    printf(",\"pcg3d\":"); list(a, 3);
    printf(",\"pcg4d\":"); list(b, 4);
    printf("}");
  }
  printf("]}\n");
  return 0;
}
