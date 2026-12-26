// src -> one self-contained dist/index.html (plan.md section 3). The same input bytes give the same output bytes anywhere.
//   node tools/build.mjs [--dev]
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

export const MAX_BYTES = 150 * 1024 * 1024;
const SLOT = '<!-- build:scripts -->';

const lf = (text) => text.replace(/\r\n/g, '\n');
// Either sequence changes how the HTML parser reads an inline script.
export function assertInlinable(text, name) {
  const bad = /<\/script|<!--/i.exec(text);
  if (bad) throw new Error(`${name} contains "${bad[0]}", which cannot be inlined into the page`);
}
export function assertSize(bytes) {
  if (bytes > MAX_BYTES) throw new Error(`the page is ${bytes} bytes, over the limit of ${MAX_BYTES}`);
}
function buildId(root, dev) {
  const hash = createHash('sha256').update(`esbuild ${esbuild.version} dev ${dev}\n`);
  const files = readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
    .map((e) => relative(root, join(e.parentPath, e.name)).split(sep).join('/')).sort();
  for (const f of files) { const text = lf(readFileSync(join(root, f), 'utf8')); hash.update(`${f}\n${text.length}\n${text}`); }
  return hash.digest('hex').slice(0, 12);
}
async function bundle(root, entry, define, format = 'iife') {
  const r = await esbuild.build({ absWorkingDir: root, entryPoints: [entry], bundle: true, write: false, format, platform: 'browser',
    target: 'es2022', charset: 'utf8', minify: false, legalComments: 'none', tsconfigRaw: '{}', define, logLevel: 'silent' });
  return r.outputFiles[0].text;
}

// The determinism check, run here: the source being built, bundled on its own and imported.
async function proofHash(root, define) {
  const text = await bundle(root, 'src/sim/proving/check.js', define, 'esm');
  const check = await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
  return check.createCheck()(check.CHECK_TICKS);
}

export async function build({ root, out = join(root, 'dist', 'index.html'), dev = false }) {
  const id = buildId(root, dev);
  const define = { __BUILD_ID__: JSON.stringify(id), __DEV__: String(dev) };
  const proof = await proofHash(root, define);
  define.__PROOF_HASH__ = JSON.stringify(proof);
  const template = lf(readFileSync(join(root, 'src/app/page.html'), 'utf8'));
  if (template.split(SLOT).length !== 2) throw new Error(`page.html needs "${SLOT}" exactly once`);
  // The worker's program is built first and goes into the main one as a string.
  const worker = await bundle(root, 'src/app/worker.js', define);
  // Scripts run in this order.
  const scripts = [
    { name: 'fault', text: await bundle(root, 'src/platform/fault.js', define) },
    { name: 'main', text: await bundle(root, 'src/app/main.js', { ...define, __WORKER_SOURCE__: JSON.stringify(worker) }) },
  ];
  const tags = scripts.map((s) => { assertInlinable(s.text, s.name); return `<script>\n${s.text}</script>`; }).join('\n');
  const html = template.replace(SLOT, () => tags);
  const bytes = Buffer.from(html, 'utf8');
  assertSize(bytes.length);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, bytes);
  return { id, proof, bytes: bytes.length, out };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await build({ root: fileURLToPath(new URL('..', import.meta.url)), dev: process.argv.includes('--dev') });
  console.log(`${r.out}: ${r.bytes} bytes, build ${r.id}`);
}
