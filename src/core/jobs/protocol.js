// What the two ends of a job transport say to each other (plan.md section 10).
//   to the worker:  run {id, kind, payload}      cancel {id}
//   back:           ready {protocol, kinds}      ok {id, result}      err {id, code, message, stack}      cancelled {id}
// A transport is { post(message, transfer), listen({ message(m), error(text) }), terminate() }. post throws what
// postMessage throws when the message cannot be cloned.
export const PROTOCOL = 1;
