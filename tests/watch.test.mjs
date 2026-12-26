import test from 'node:test';
import assert from 'node:assert/strict';
import { createWatch } from '../src/app/watch.js';

// A simulation stood in: every counted thing has a number of its own, so that no row can pass for another.
function rig() {
  const n = { table: 0, commands: 0, input: 0, recorder: 0, channel: 0, list: 0, dropped: 0, dead: 0, retired: 0 };
  const sim = {
    world: { get grown() { return n.table; }, get deadOps() { return n.dead; }, get retired() { return n.retired; } },
    commands: { get grown() { return n.commands; } },
    input: { get grown() { return n.input; } },
    channels: [{ get grown() { return n.channel; }, outbox: { get dropped() { return n.dropped; } } }, { grown: 0, outbox: null }],
    resources: [{}, { get grown() { return n.list; } }],
  };
  const lines = [];
  const log = Object.fromEntries(['info', 'warn'].map((level) => [level, (layer, code, message, data) => lines.push([level, code, data.total])]));
  return { n, lines, watch: createWatch(sim, { get grown() { return n.recorder; } }, log) };
}

const ROWS = [
  ['table', 'info', 'world.grown'], ['commands', 'info', 'commands.grown'], ['input', 'info', 'input.grown'],
  ['recorder', 'info', 'recorder.grown'], ['channel', 'info', 'channels.grown'], ['list', 'info', 'lists.grown'],
  ['dropped', 'warn', 'events.dropped'], ['dead', 'warn', 'world.deadOps'], ['retired', 'warn', 'world.retired'],
];

test('every counter is logged once when it changes, at its level, and reported', () => {
  const r = rig();
  r.watch.check();
  assert.deepEqual(r.lines, []);
  for (const [i, [key, level, code]] of ROWS.entries()) {
    r.n[key] = i + 1;
    r.watch.check();
    r.watch.check();
    assert.deepEqual(r.lines.splice(0), [[level, code, i + 1]], code);
  }
  assert.deepEqual(r.watch.counters(), Object.fromEntries(ROWS.map(([, , code], i) => [code, i + 1])));
});
