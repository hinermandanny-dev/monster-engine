// No vacuous checks. Every tests/x.test.mjs has a tests/x.breaks.json: deliberate breaks of the code it guards.
// Each break is applied, the test file is run, and it must go red. Every single named test must be turned red by at least one break,
// so a check that cannot fail is itself a failure.
// Everything happens in a copy, so a run that is killed halfway cannot leave broken code behind.
//   node tools/brain/prove.mjs [--brain] [part of a test file's name]     --brain proves the brain's own tests instead
// A break: { "file": "src/a.js", "find": "exact text, once", "replace": "...", "why": "what goes wrong", "test": "name" }
// "test" is optional: it runs only that one test, which keeps slow files quick.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdtempSync, cpSync, symlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function names(tap, ok) {   // leaf and parent names, at any nesting
  return [...tap.matchAll(/^\s*(not ok|ok) \d+ - (.+?)(?: # .*)?$/gm)].filter((m) => (m[1] === 'ok') === ok).map((m) => m[2]);
}
const skips = (tap) => [...tap.matchAll(/^\s*ok \d+ - (.+?) # (?:SKIP|TODO)/gm)].map((m) => m[1]);

export function prove(source, { only = '', dir = 'tests', limit = 10 * 60e3 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'prove-copy-'));
  cpSync(source, root, { recursive: true, filter: (p) => !/^(\.git|node_modules)$/.test(relative(source, p)) });
  if (existsSync(join(source, 'node_modules'))) symlinkSync(join(source, 'node_modules'), join(root, 'node_modules'));
  const run = (f, name) => { const e = { ...process.env }; delete e.NODE_TEST_CONTEXT; return spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...(name ? ['--test-name-pattern', `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`] : []), f], { cwd: root, encoding: 'utf8', env: e, maxBuffer: 1 << 28, timeout: limit }).stdout; };
  const files = (existsSync(join(root, dir)) ? readdirSync(join(root, dir), { recursive: true }) : []).map(String).filter((f) => f.endsWith('.test.mjs') && f.includes(only)).sort();
  const faults = []; let breaks = 0;
  for (const f of files) {
    const t = join(dir, f), b = join(root, t.replace(/\.test\.mjs$/, '.breaks.json'));
    if (!existsSync(b)) { faults.push(`${t}: has no breaks file`); continue; }
    const base = run(t), all = names(base, true);
    if (names(base, false).length || !all.length) { faults.push(`${t}: not green to begin with`); continue; }
    for (const s of skips(base)) faults.push(`${t}: "${s}" is skipped`);
    const caught = new Set();
    for (const x of JSON.parse(readFileSync(b, 'utf8'))) {
      const p = join(root, x.file), src = existsSync(p) ? readFileSync(p, 'utf8') : '';
      if (!x.find || src.split(x.find).length !== 2) { faults.push(`${t}: break "${x.why}" does not match ${x.file} exactly once`); continue; }
      breaks++;
      let red; try { writeFileSync(p, src.replace(x.find, () => x.replace)); red = names(run(t, x.test), false); } finally { writeFileSync(p, src); }
      if (!red.length) faults.push(`${t}: nobody noticed "${x.why}"`);
      red.forEach((n) => caught.add(n));
    }
    for (const n of all) if (!caught.has(n)) faults.push(`${t}: "${n}" never failed, so it proves nothing yet`);
  }
  if (!files.length) faults.push('no test files');
  return { faults, breaks, files: files.length };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = prove(process.cwd(), { dir: process.argv.includes('--brain') ? 'tools/brain/tests' : 'tests', only: process.argv.slice(2).find((a) => a !== '--brain') || '' });
  console.log(r.faults.length ? `VACUOUS OR UNPROVEN:\n- ${r.faults.join('\n- ')}` : `proven: ${r.breaks} breaks caught in ${r.files} test file(s)`);
  process.exit(r.faults.length ? 1 : 0);
}
