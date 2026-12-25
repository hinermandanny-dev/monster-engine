// The same hashes in the browsers the game runs in: their Math differs, ours must not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { BROWSERS } from '../tools/browser/launch.mjs';
import { variant, browser } from './pages.mjs';
import { FUNCTIONS } from './golden/dmath-inputs.js';

const golden = JSON.parse(readFileSync(new URL('golden/dmath.json', import.meta.url), 'utf8'));

for (const kind of BROWSERS) {
  test(`every dmath function matches the original C in ${kind}, in both forms`, async (t) => {
    const bundle = await esbuild.build({ entryPoints: [fileURLToPath(new URL('golden/dmath-page.js', import.meta.url))],
      bundle: true, write: false, format: 'iife', target: 'es2022' });
    const page = await browser(kind);
    await page.goto(variant(t, `<!doctype html><meta charset="utf-8"><script>\n${bundle.outputFiles[0].text}</script>`));
    for (const name of Object.keys(FUNCTIONS)) {
      for (const at of [false, true]) {
        const got = await page.eval(`runDmath('${name}', ${at})`);
        assert.deepEqual(got, golden[name], `${name}${at ? 'At' : ''}`);
      }
    }
    assert.deepEqual(page.errors, []);
  });
}
