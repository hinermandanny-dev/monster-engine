import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { proofFaults } from '../tools/proofcheck.mjs';
import { tree } from './fixture.mjs';

const good = { file: 'a.js', find: 'one', replace: 'two', why: 'w', test: 'named' };
const faults = (t, files) => proofFaults(tree(t, { 'a.js': 'one', 'tests/x.test.mjs': "test('named')", ...files }));
const withBreak = (t, change) => faults(t, { 'tests/x.breaks.json': JSON.stringify([{ ...good, ...change }]) });

test('every test file here has breaks that still match the code', () => {
  assert.deepEqual(proofFaults(fileURLToPath(new URL('..', import.meta.url))), []);
});

test('a sound breaks file is accepted', (t) => {
  assert.deepEqual(withBreak(t, {}), []);
});

test('a missing, orphaned, empty or unreadable breaks file is named', (t) => {
  assert.match(faults(t, {}).join(), /x\.test\.mjs: has no breaks file/);
  assert.match(faults(t, { 'tests/gone.breaks.json': '[]' }).join(), /gone\.breaks\.json: has no test file/);
  assert.match(faults(t, { 'tests/x.breaks.json': '[]' }).join(), /holds no breaks/);
  assert.match(faults(t, { 'tests/x.breaks.json': '[' }).join(), /x\.breaks\.json: .*JSON/);
  assert.match(proofFaults(tree(t)).join(), /no test files/);
});

test('a find that does not match exactly once is named', (t) => {
  assert.match(withBreak(t, { find: 'three' }).join(), /matches a\.js 0 times/);
  assert.match(faults(t, { 'a.js': 'one one', 'tests/x.breaks.json': JSON.stringify([good]) }).join(), /matches a\.js 2 times/);
  assert.match(withBreak(t, { file: 'b.js' }).join(), /matches b\.js 0 times/);
});

test('a test made once per browser is found by either name', (t) => {
  const files = (name) => ({ 'tests/x.test.mjs': 'test(`opens in ${kind} quietly`)', 'tests/x.breaks.json': JSON.stringify([{ ...good, test: name }]) });
  assert.deepEqual(faults(t, files('opens in chrome quietly')), []);
  assert.deepEqual(faults(t, files('opens in firefox quietly')), []);
  assert.match(faults(t, files('closes in chrome quietly')).join(), /there is no test/);
});

test('a break without a reason, a change or a real test is named', (t) => {
  assert.match(withBreak(t, { why: '' }).join(), /says no why/);
  assert.match(withBreak(t, { replace: 'one' }).join(), /replaces nothing/);
  assert.match(withBreak(t, { test: 'vanished' }).join(), /there is no test "vanished"/);
});

test('a break that leaves code which does not parse is named', (t) => {
  const files = (code, replace) => ({ 'b.js': code, 'tests/x.breaks.json': JSON.stringify([{ ...good, file: 'b.js', find: 'act();', replace }]) });
  assert.match(faults(t, files('export const f = (on) => { if (on) act(); };', '')).join(), /does not parse/);
  assert.deepEqual(faults(t, files('export const f = (on) => { if (on) act(); };', ';')), []);
  // A plain script is not a module, and is looked at all the same.
  assert.deepEqual(faults(t, files('with (x) { if (y) act(); }', 'b();')), []);
  assert.match(faults(t, files('with (x) { if (y) act(); }', '')).join(), /does not parse/);
});
