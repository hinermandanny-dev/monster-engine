// Errors that cross a boundary keep a code a caller can act on, the message and the stack of where they happened.
// code: threw | crashed | cancelled | clone | unknown-kind | no-worker
export class JobError extends Error {
  constructor(code, message, stack = '') {
    super(message);
    this.name = 'JobError';
    this.code = code;
    if (stack) this.stack = stack;
  }
}
// What was thrown, as data that can be posted. Anything can be thrown, so nothing is assumed.
export function describeError(value) {
  try {
    if (value && typeof value === 'object' && 'message' in value) {
      return { message: `${value.name ?? 'Error'}: ${value.message}`, stack: String(value.stack ?? '') };
    }
    return { message: String(value), stack: '' };
  } catch { return { message: '[cannot be shown]', stack: '' }; }
}
