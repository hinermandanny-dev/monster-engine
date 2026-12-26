/* The few things FreeBSD's e_log2.c takes from msun's private header, for a little-endian machine. */
#include <stdint.h>
#include <string.h>
typedef uint32_t u_int32_t;
#define WORDS(d) union { double value; struct { uint32_t lsw, msw; } parts; } w_; w_.value = (d)
#define EXTRACT_WORDS(hi, lo, d) do { WORDS(d); (hi) = w_.parts.msw; (lo) = w_.parts.lsw; } while (0)
#define GET_HIGH_WORD(hi, d) do { WORDS(d); (hi) = w_.parts.msw; } while (0)
#define SET_HIGH_WORD(d, hi) do { WORDS(d); w_.parts.msw = (hi); (d) = w_.value; } while (0)
#define SET_LOW_WORD(d, lo) do { WORDS(d); w_.parts.lsw = (lo); (d) = w_.value; } while (0)
