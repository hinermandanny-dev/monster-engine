// Plays the replay in a saved fault report and says whether this source computes the same run.
//   node tools/replay.mjs report.txt        (check out the commit that built the reporting page first)
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './build.mjs';
import { playReplay } from '../src/sim/replay.js';
import { makeSimulation } from '../src/app/simulation.js';

const path = process.argv[2];
if (!path) { console.log('usage: node tools/replay.mjs report.txt'); process.exit(2); }
const found = /^replay: (\{.*\})\r?$/m.exec(readFileSync(path, 'utf8'));
if (!found) { console.log(`${path} holds no replay`); process.exit(2); }
const replay = JSON.parse(found[1]);

// The build id is a hash of the sources: a report from a --dev page needs a --dev id.
const root = fileURLToPath(new URL('..', import.meta.url)), scratch = mkdtempSync(join(tmpdir(), 'replay-'));
let ids;
try {
  ids = [];
  for (const dev of [false, true]) {
    ids.push((await build({ root, out: join(scratch, 'index.html'), dev })).id);
    if (ids.at(-1) === replay.build) break;
  }
} finally { rmSync(scratch, { recursive: true, force: true }); }
if (!ids.includes(replay.build)) {
  console.log(`the report is of build ${replay.build}, this source builds ${ids[0]}: check out the source that made it`);
  process.exit(2);
}
const result = playReplay(replay, makeSimulation, { build: replay.build });
console.log(result.ok
  ? `ticks ${replay.start} to ${result.ticks} play the same${result.failure ? `, and fail the same way: ${result.failure}` : ''}`
  : `differs at tick ${result.tick}: ${result.reason}`);
process.exit(result.ok ? 0 : 1);
