// The built page for browser tests, optionally changed, and one browser of each kind per test file.
import { after } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from '../tools/build.mjs';
import { launch, WITH_GPU } from '../tools/browser/launch.mjs';
import { tree } from './fixture.mjs';

const real = fileURLToPath(new URL('..', import.meta.url));

export async function builtPage(t) {
  const root = tree(t);
  const r = await build({ root: real, out: join(root, 'index.html') });
  return { id: r.id, proof: r.proof, html: readFileSync(r.out, 'utf8'), url: pathToFileURL(r.out).href };
}
// Writes a variant of a page and returns its address.
export function variant(t, html) {
  const root = tree(t, { 'index.html': '' });
  writeFileSync(join(root, 'index.html'), html);
  return pathToFileURL(join(root, 'index.html')).href;
}
// A script that runs after the program's own.
export const withScript = (html, code) => html.replace('</body>', () => `<script>\n${code}\n</script>\n</body>`);

const open = new Map();
after(async () => { for (const p of open.values()) await (await p).close(); });
export function browser(kind) {
  if (!open.has(kind)) open.set(kind, launch(kind, WITH_GPU[kind]));
  return open.get(kind);
}
