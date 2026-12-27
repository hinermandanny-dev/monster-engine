// What a browser is asked and may never answer: an adapter, a device, a compiled pipeline. Each is waited for only so long, on
// the caller's timers, and the failure names the call.
import { RhiError } from './types.js';

// An adapter or a device.
export const ANSWER_MS = 10_000;
// A pipeline, or the driver's checks, of a device being brought back: the longest without any answer at all.
export const PATIENCE_MS = 30_000;

// -> promise's value, or a refusal named after `what` once `ms` have passed. late(value): what to do with a value that comes
// after all, so that nobody is left holding a device.
export function within(timers, ms, what, promise, late) {
  return new Promise((done, fail) => {
    let over = false;
    const timer = timers.setTimeout(() => {
      over = true;
      fail(new RhiError('no-answer', `${what} gave no answer in ${ms / 1000} s`));
    }, ms);
    const settle = (finish, value) => {
      timers.clearTimeout?.(timer);
      finish(value);
    };
    promise.then((value) => (over ? late?.(value) : settle(done, value)), (error) => { if (!over) settle(fail, error); });
  });
}
