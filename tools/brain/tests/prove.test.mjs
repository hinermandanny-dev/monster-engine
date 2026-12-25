import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { prove } from '../prove.mjs';

function project(tests, breaks) {
  const d = mkdtempSync(join(tmpdir(), 'prove-')); mkdirSync(join(d, 'tests')); mkdirSync(join(d, 'src'));
  writeFileSync(join(d, 'package.json'), '{"type":"module"}'); writeFileSync(join(d, 'src/a.js'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(d, 'tests/a.test.mjs'), `import test from 'node:test'; import assert from 'node:assert'; import { add } from '../src/a.js';\n${tests}`);
  if (breaks) writeFileSync(join(d, 'tests/a.breaks.json'), JSON.stringify(breaks));
  return d;
}
const real = "test('adds', () => assert.equal(add(1, 2), 3));", minus = { file: 'src/a.js', find: 'a + b', replace: 'a - b', why: 'minus' };
test('a real check with a real break is proven, and the real code is never touched', () => {
  const d = project(real, [minus]); assert.deepEqual(prove(d).faults, []); assert.match(readFileSync(join(d, 'src/a.js'), 'utf8'), /a \+ b/);
});
test('a check that cannot fail is reported by name', () => assert.match(prove(project(`${real}\ntest('empty', () => assert.ok(add));`, [minus])).faults.join(), /"empty" never failed/));
test('a break that nobody notices is reported', () => assert.match(prove(project(real, [minus, { ...minus, replace: 'b + a', why: 'swapped' }])).faults.join(), /nobody noticed "swapped"/));
test('a test file without breaks is reported', () => assert.match(prove(project(real)).faults.join(), /no breaks file/));
test('a skipped check is reported', () => assert.match(prove(project(`${real}\ntest('later', { skip: true }, () => {});`, [minus])).faults.join(), /"later" is skipped/));
