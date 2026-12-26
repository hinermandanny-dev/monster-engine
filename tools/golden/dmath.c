/* The reference: the original C, run over the inputs the port is tested with. Driven by dmath.mjs, not by hand.
 *   dmath <function>   reads doubles from stdin (pairs for two-argument functions), writes result doubles to stdout */
#include <stdio.h>
#include <string.h>

double fd_sin(double), fd_cos(double), fd_tan(double), fd_atan(double), fd_cbrt(double), fd_log2(double);
double __ieee754_asin(double), __ieee754_acos(double), __ieee754_exp(double), __ieee754_log(double);
double __ieee754_atan2(double, double), __ieee754_pow(double, double), __ieee754_hypot(double, double);

static const struct { const char *name; double (*one)(double); double (*two)(double, double); } table[] = {
  { "sin", fd_sin, 0 }, { "cos", fd_cos, 0 }, { "tan", fd_tan, 0 }, { "asin", __ieee754_asin, 0 },
  { "acos", __ieee754_acos, 0 }, { "atan", fd_atan, 0 }, { "atan2", 0, __ieee754_atan2 }, { "exp", __ieee754_exp, 0 },
  { "log", __ieee754_log, 0 }, { "log2", fd_log2, 0 }, { "pow", 0, __ieee754_pow }, { "cbrt", fd_cbrt, 0 },
  { "hypot", 0, __ieee754_hypot },
};

int main(int argc, char **argv) {
  unsigned i;
  for (i = 0; argc == 2 && i < sizeof table / sizeof *table; i++) {
    double in[2], out;
    if (strcmp(argv[1], table[i].name)) continue;
    while (fread(in, sizeof *in, table[i].two ? 2 : 1, stdin) == (table[i].two ? 2u : 1u)) {
      out = table[i].two ? table[i].two(in[0], in[1]) : table[i].one(in[0]);
      fwrite(&out, sizeof out, 1, stdout);
    }
    return 0;
  }
  return 2;
}
