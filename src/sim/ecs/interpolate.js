// What is drawn between two ticks (plan.md section 6): prev + (cur - prev) * alpha, rotations by the shorter way round.
// alpha[a] is the clock's alpha. For presentation; the simulation never looks at the last tick's values.
import { nlerp } from '../../core/quat.js';

const Q = new Float64Array(8);

export function drawnInto(out, o, chunk, field, i, alpha, a) {
  const before = chunk.prev[field.id][i];
  out[o] = before + (chunk.cols[field.id][i] - before) * alpha[a];
}

// fields: the four fields of a quaternion, x y z w.
export function drawnQuatInto(out, o, chunk, fields, i, alpha, a) {
  for (let k = 0; k < 4; k++) {
    Q[k] = chunk.prev[fields[k].id][i];
    Q[4 + k] = chunk.cols[fields[k].id][i];
  }
  nlerp(out, o, Q, 0, Q, 4, alpha, a);
}
