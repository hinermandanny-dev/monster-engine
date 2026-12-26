// What went wrong, kept so that one saved report explains a black screen (plan.md section 10): the first hundred distinct
// errors and warnings, which usually hold the cause, and the last hundred, which show where it ended. A repeat only counts.
const KEEP = 100;

export function createDiag(log = null) {
  const first = [], last = [], seen = new Map();
  let total = 0, errors = 0;

  function add(level, code, message, label = '') {
    total++;
    if (level === 'error') errors++;
    log?.write(level, 'rhi', code, label ? `${label}: ${message}` : message);
    const key = `${level}\n${code}\n${label}\n${message}`;
    let entry = seen.get(key);
    if (entry) { entry.count++; return; }
    entry = { level, code, label, message, count: 1 };
    seen.set(key, entry);
    if (first.length < KEEP) { first.push(entry); return; }
    last.push(entry);
    if (last.length > KEEP) {
      const gone = last.shift();
      seen.delete(`${gone.level}\n${gone.code}\n${gone.label}\n${gone.message}`);
    }
  }

  return {
    add,
    error: (code, message, label) => add('error', code, message, label),
    warn: (code, message, label) => add('warn', code, message, label),
    get total() { return total; },
    get errors() { return errors; },
    entries: () => [...first, ...last].map((e) => ({ ...e })),
  };
}
