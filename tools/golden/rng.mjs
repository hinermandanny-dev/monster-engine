// Writes tests/golden/rng.json from the reference C. Needs gcc and the network; running the tests needs neither.
//   node tools/golden/rng.mjs
import { writeFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const SOURCES = [
  ['https://prng.di.unimi.it/xoshiro128starstar.c', '2e3e540e15e1b1edf6144509ba3a71bc4611e3676d52e03d567a0f230a141a67'],
  ['https://raw.githubusercontent.com/Cyan4973/xxHash/v0.8.3/xxhash.h', '17973c0dc49d9854ca26caa191f0e12f7a424b68858d9a78de3860d959d85e4b'],
];

const work = mkdtempSync(join(tmpdir(), 'me-golden-'));
try {
  const texts = [];
  for (const [url, want] of SOURCES) {
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
    const bytes = Buffer.from(await answer.arrayBuffer());
    const got = createHash('sha256').update(bytes).digest('hex');
    if (got !== want) throw new Error(`${url} is not the file this oracle was written for (sha256 ${got})`);
    texts.push(bytes.toString('utf8'));
  }
  // Only the generator itself: the file's jump functions include further files.
  const generator = /static inline uint32_t rotl[\s\S]*?uint32_t next\(void\) \{[\s\S]*?\n\}\n/.exec(texts[0]);
  if (!generator) throw new Error('next() was not found in the xoshiro source');
  writeFileSync(join(work, 'xoshiro.inc'), generator[0]);
  writeFileSync(join(work, 'xxhash.h'), texts[1]);
  copyFileSync(new URL('rng.c', import.meta.url), join(work, 'rng.c'));
  execFileSync('gcc', ['-O1', '-I.', 'rng.c', '-o', 'rng'], { cwd: work, stdio: 'inherit' });
  const out = execFileSync(join(work, 'rng'), { encoding: 'utf8' });
  JSON.parse(out);
  writeFileSync(new URL('../../tests/golden/rng.json', import.meta.url), out);
} finally {
  rmSync(work, { recursive: true, force: true });
}
