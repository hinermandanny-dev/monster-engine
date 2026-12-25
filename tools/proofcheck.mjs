// Finds in seconds what `npm run prove` would only report at closing: a test file without breaks, a break that no longer
// matches the code, or one that names a test that is gone (issue #1).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function proofFaults(root, dir = 'tests') {
  const faults = [], base = join(root, dir);
  const all = existsSync(base) ? readdirSync(base, { recursive: true }).map(String).sort() : [];
  const tests = all.filter((f) => f.endsWith('.test.mjs'));
  if (!tests.length) faults.push(`${dir}: no test files`);
  for (const f of all.filter((n) => n.endsWith('.breaks.json'))) {
    if (!tests.includes(f.replace(/\.breaks\.json$/, '.test.mjs'))) faults.push(`${f}: has no test file`);
  }
  for (const t of tests) {
    const name = t.replace(/\.test\.mjs$/, '.breaks.json');
    if (!all.includes(name)) { faults.push(`${t}: has no breaks file`); continue; }
    let breaks;
    try { breaks = JSON.parse(readFileSync(join(base, name), 'utf8')); } catch (e) { faults.push(`${name}: ${e.message}`); continue; }
    if (!Array.isArray(breaks) || !breaks.length) { faults.push(`${name}: holds no breaks`); continue; }
    const source = readFileSync(join(base, t), 'utf8');
    for (const [i, b] of breaks.entries()) {
      const label = `${name} break ${i} (${b.why ?? 'no reason'})`;
      if (!b.why) faults.push(`${label}: says no why`);
      if (typeof b.replace !== 'string' || b.replace === b.find) faults.push(`${label}: replaces nothing`);
      // A test made once per browser is written with ${kind} in its name.
      if (b.test && !source.includes(b.test) && !source.includes(b.test.replace(/\bin (chrome|firefox)\b/, 'in ${kind}'))) faults.push(`${label}: there is no test "${b.test}"`);
      const path = join(root, String(b.file));
      const count = b.find && existsSync(path) ? readFileSync(path, 'utf8').split(b.find).length - 1 : 0;
      if (count !== 1) faults.push(`${label}: find matches ${b.file} ${count} times, not once`);
    }
  }
  return faults;
}
