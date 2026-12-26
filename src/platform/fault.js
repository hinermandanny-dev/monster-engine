// The fault screen (plan.md section 12). It is its own script, first on the page, and imports nothing, so it still works when the
// main script cannot even be parsed. The first fault is kept and shown; later ones are only counted.
// It talks to the rest of the page through window.ME_FAULT.
const TITLES = {
  error: 'Something in the program failed.',
  rejection: 'Something the program was waiting for failed.',
  policy: 'The page tried to load something it is not allowed to load.',
  boot: 'The program did not start.',
  fatal: 'The program cannot continue.',
};
const NO_FAULT = 'Report, no fault';
let first = null, later = 0, actions = [], booted = false, context = () => ({}), attached = () => ({}), countLine = null;
const listeners = [];

function describe(value) {
  try {
    if (value instanceof Error) return { message: `${value.name}: ${value.message}`, stack: String(value.stack ?? '') };
    return { message: String(value), stack: '' };
  } catch { return { message: '[cannot be shown]', stack: '' }; }
}

// whole: with the attachments (long lines: the replay). On screen they are only named, so that the text box stays small.
function report(whole = true) {
  // Chrome's stack begins with the message, Firefox's does not. With nothing thrown the report is still worth having: a black
  // screen throws nothing.
  const thrown = first ? [TITLES[first.kind], ...(first.stack.startsWith(first.message) ? [] : [first.message]), first.stack] : [NO_FAULT];
  const lines = [...thrown, '', `build: ${__BUILD_ID__}`, `browser: ${navigator.userAgent}`];
  try {
    for (const [key, value] of Object.entries(context())) lines.push(Array.isArray(value) ? `${key}:\n${value.join('\n')}` : `${key}: ${value}`);
  } catch (e) { lines.push(`the program state could not be read: ${describe(e).message}`); }
  try {
    for (const [key, value] of Object.entries(attached())) lines.push(`${key}: ${whole ? value : `(${String(value).length} characters, in the copied or saved report)`}`);
  } catch (e) { lines.push(`the attachments could not be made: ${describe(e).message}`); }
  if (later) lines.push(`further faults: ${later}`);
  return `${lines.join('\n')}\n`;
}

function element(parent, tag, text, style) {
  const e = parent.appendChild(document.createElement(tag));
  if (text) e.textContent = text;
  if (style) e.style.cssText = style;
  return e;
}

function save() {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([report()], { type: 'text/plain' }));
  link.download = `monster-engine-${first ? 'fault' : 'report'}-${__BUILD_ID__}.txt`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function show() {
  const screen = element(document.body ?? document.documentElement, 'div', '',
    'position:fixed;inset:0;z-index:1000;overflow:auto;padding:24px;background:#1b1020;color:#f4eef6;font:14px/1.5 system-ui,sans-serif');
  screen.id = 'fault';
  screen.setAttribute('role', 'alert');
  element(screen, 'h1', TITLES[first.kind], 'margin:0 0 8px;font-size:20px');
  element(screen, 'p', first.message, 'margin:0 0 16px;font-size:16px');
  const bar = element(screen, 'p');
  const area = element(screen, 'textarea', '', 'box-sizing:border-box;width:100%;height:60vh;background:#0d0810;color:inherit;font:12px/1.4 monospace');
  area.readOnly = true;
  area.value = report(false);
  const button = (label, act) => element(bar, 'button', label, 'margin-right:8px;padding:6px 14px').addEventListener('click', act);
  button('Copy report', () => {
    const shown = area.value, whole = report();
    area.value = whole;
    area.select();
    if (!document.execCommand('copy')) navigator.clipboard?.writeText(whole);
    area.value = shown;
  });
  button('Save report', save);
  // Where to go from here, as whoever raised it says.
  for (const { label, href } of actions) element(bar, 'a', label, 'margin-right:12px;color:inherit').href = href;
  countLine = element(screen, 'p');
}

function raise(kind, message, stack = '', links = []) {
  if (first) {
    later++;
    countLine.textContent = `Further faults after this one: ${later}`;
    return;
  }
  first = { kind, message, stack };
  actions = links;
  // Stop first, so that what the report says about the program no longer moves.
  for (const fn of listeners) {
    try { fn(); } catch { /* the screen matters more than a listener */ }
  }
  show();
}

addEventListener('error', (e) => {
  const d = e.error ? describe(e.error) : { message: e.message, stack: '' };
  raise(booted ? 'error' : 'boot', d.message, d.stack || `at ${e.filename}:${e.lineno}:${e.colno}`);
});
// A job its caller cancelled is not a fault, caught or not. Known by name and code: this script imports nothing.
function cancelled(reason) {
  try { return reason?.name === 'JobError' && reason.code === 'cancelled'; } catch { return false; }
}
addEventListener('unhandledrejection', (e) => {
  if (cancelled(e.reason)) { e.preventDefault(); return; }
  const d = describe(e.reason);
  raise('rejection', d.message, d.stack);
});
// A refused worker is not a fault: the jobs move to the main thread and say so.
addEventListener('securitypolicyviolation', (e) => e.effectiveDirective === 'worker-src' || raise('policy', `${e.violatedDirective} refused ${e.blockedURI || 'inline content'}`, `at ${e.sourceFile}:${e.lineNumber}`));
// Every script has run by now. If the main one never reported in, something stopped it without an error.
addEventListener('load', () => { if (!booted) raise('boot', 'The main script stopped before it finished.'); });

window.ME_FAULT = {
  booted() { booted = true; },
  // links: [{ label, href }], shown with the report: what the player can do now.
  fatal(value, links) { const d = describe(value); raise('fatal', d.message, d.stack, links); },
  // fn returns the lines a report should carry about the running program: { name: string or array of strings }. attach
  // returns the long ones, { name: string }, which go into the copied and saved report but not onto the screen.
  setContext(fn, attach = () => ({})) { context = fn; attached = attach; },
  // fn is called once, at the first fault: what runs every frame stops here.
  onFault(fn) { if (first) fn(); else listeners.push(fn); },
  state: () => (first ? { ...first, later } : null),
  report,
  save,
};
