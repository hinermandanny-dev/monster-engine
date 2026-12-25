// The one check that exists before the first pass: the passes are a complete, ordered plan with its four kinds of answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
const files = readdirSync(new URL('../passes', import.meta.url)).filter((f) => /^\d\d-/.test(f)).sort();
test('passes are numbered without a gap and each says what finished means', () => {
  files.forEach((f, i) => assert.equal(Number(f.slice(0, 2)), i + 1));
  for (const f of files) for (const h of ['## Mission', '## It owns', '## Where it gets hard', '## Finished means']) assert.ok(readFileSync(new URL(`../passes/${f}`, import.meta.url), 'utf8').includes(h), `${f}: ${h}`);
});
