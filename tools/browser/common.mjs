// What the two browser drivers share: finding a binary, a throwaway profile, timeouts and clean shutdown.
import { mkdtempSync, rmSync, accessSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter, isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';

export const TIMEOUT = 30_000;

// A missing browser is an error, never a skipped test.
export function findBinary(explicit, names) {
  const wanted = explicit ? [explicit] : names;
  for (const name of wanted) {
    const places = isAbsolute(name) ? [name] : (process.env.PATH ?? '').split(delimiter).map((d) => join(d, name));
    for (const p of places) { try { accessSync(p, constants.X_OK); return p; } catch { /* try the next */ } }
  }
  throw new Error(`no browser found (looked for ${wanted.join(', ')}); set CHROME_BIN or FIREFOX_BIN`);
}

export function within(promise, what, ms = TIMEOUT) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${what}: no answer in ${ms} ms`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

export function start(bin, argsFor, stdio) {
  const profile = mkdtempSync(join(tmpdir(), 'me-browser-'));
  // Its own process group, so helper processes die with it.
  const child = spawn(bin, argsFor(profile), { stdio, detached: true });
  const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
  process.once('exit', kill);
  const exited = new Promise((done) => { child.once('exit', done); child.once('error', done); });
  const stop = async () => {
    kill();
    await within(exited, 'browser exit', 5000).catch(() => {});
    process.removeListener('exit', kill);
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  return { child, profile, stop, exited };
}

// Request/answer bookkeeping for a JSON protocol: send(object) is the transport.
export function protocol(send, onEvent) {
  let next = 0;
  const waiting = new Map();
  return {
    call(method, params = {}, extra = {}) {
      const id = ++next;
      const answer = new Promise((yes, no) => waiting.set(id, { yes, no, method }));
      send({ id, method, params, ...extra });
      return within(answer, method).finally(() => waiting.delete(id));
    },
    receive(text) {
      const m = JSON.parse(text);
      const w = waiting.get(m.id);
      if (!w) { if (m.method) onEvent(m.method, m.params); return; }
      if (m.type === 'error' || m.error) w.no(new Error(`${w.method}: ${m.message ?? m.error.message}`));
      else w.yes(m.result);
    },
    fail(reason) { for (const w of waiting.values()) w.no(new Error(`${w.method}: ${reason}`)); },
  };
}

// Both drivers evaluate an expression (a promise is awaited) and get its value back as JSON.
export const asJson = (expression) => `(async () => JSON.stringify([await (${expression})]))()`;
export const fromJson = (text) => JSON.parse(text)[0];
