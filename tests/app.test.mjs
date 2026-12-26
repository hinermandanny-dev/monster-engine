import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSERS, settle } from '../tools/browser/launch.mjs';
import { builtPage, browser, variant, withScript } from './pages.mjs';
import { Schema } from '../src/sim/ecs/schema.js';
import { World } from '../src/sim/ecs/world.js';
import { Sim } from '../src/sim/sim.js';
import { playReplay } from '../src/sim/replay.js';
import { build } from '../tools/build.mjs';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tree } from './fixture.mjs';

// The page's verdict on its determinism check, once it has one.
async function verdict(page) {
  for (let i = 0; i < 100; i++) {
    const said = await page.eval('ME.panel.get("determinism")');
    if (said !== 'checking') return said;
    await settle(page, 200);
  }
  return 'still checking after 20 s';
}

const key = (page, code) => page.eval(`dispatchEvent(new KeyboardEvent("keydown", { code: "${code}" }))`);

for (const kind of BROWSERS) {
  test(`the running page ticks, pauses, steps and changes speed in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    await settle(page, 600);
    assert.ok(await page.eval('ME.sim.tick') > 5, 'the simulation does not advance');
    assert.ok(Number(await page.eval('ME.panel.get("tick")')) > 0);
    assert.equal(await page.eval('ME.panel.get("keys")'), 'P pause, O one tick while paused, [ slower, ] faster, ` hide this panel');
    await key(page, 'KeyP');
    const paused = await page.eval('ME.sim.tick');
    await settle(page);
    assert.equal(await page.eval('ME.sim.tick'), paused);
    assert.match(await page.eval('ME.panel.get("time")'), /^paused/);
    await key(page, 'KeyO');
    await settle(page);
    assert.equal(await page.eval('ME.sim.tick'), paused + 1);
    await key(page, 'BracketRight');
    await key(page, 'KeyP');
    assert.match(await page.eval('ME.panel.get("time")'), /^running, speed 2x/);
    await key(page, 'BracketLeft');
    await key(page, 'BracketLeft');
    assert.equal(await page.eval('ME.clock.scale'), 0.5);
    assert.equal(await page.eval('ME.fault()'), null);
    assert.deepEqual(page.console, []);
  });

  test(`the page repeats the build's determinism check after starting, and it matches in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    // What the panel says straight after the program's own script: a check that held up the start would be over already.
    await page.goto(variant(t, withScript(built.html, 'window.atStart = ME.panel.get("determinism");')));
    assert.equal(await page.eval('atStart'), 'checking');
    assert.equal(await verdict(page), 'match');
    assert.deepEqual(page.console, []);
  });

  test(`a page whose result differs from the build's says so in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    const stamp = `"${built.proof}"`, other = '0123456789abcdef';
    assert.ok(built.html.includes(stamp), 'no stamp to alter');
    await page.goto(variant(t, built.html.replaceAll(stamp, `"${other}"`)));
    assert.equal(await verdict(page), `MISMATCH: ${built.proof} here, ${other} at the build`);
    assert.ok(page.console.some((m) => m.text.includes('determinism/mismatch')), JSON.stringify(page.console));
  });

  test(`a fault report carries the state hash and the replay in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    await settle(page, 1300);
    await page.eval('ME.sim.input.push(7, 1, 2, 0.5)');
    await settle(page);
    await page.eval('setTimeout(() => { throw new Error("made by the test"); })');
    await settle(page);
    const report = await page.eval('ME.report()');
    assert.ok(report.includes(`state hash: ${await page.eval('ME.hash()')}\n`), report);
    for (const name of ['determinism', 'workers']) assert.ok(report.includes(`${name}: ${await page.eval(`ME.panel.get("${name}")`)}\n`), report);
    const replay = JSON.parse(/^replay: (.*)$/m.exec(report)[1]);
    assert.equal(replay.build, built.id);
    assert.equal(replay.ticks, await page.eval('ME.sim.tick'));
    assert.deepEqual(replay.inputs.map((r) => r.slice(1)), [[7, 1, 2, 0.5, 0, 0]]);
    assert.ok(replay.start === 0 && replay.hashes.length === 2 && replay.hashes.at(-1)[0] === replay.ticks, JSON.stringify(replay.hashes));
    // The page's run, played here, is the same run.
    const make = (seed) => new Sim(new World(new Schema()), { seed }).build();
    assert.deepEqual(playReplay(replay, make, { build: built.id }), { ok: true, ticks: replay.ticks });
  });
}

test('a saved fault report is played by tools/replay.mjs, and its screen stays small', async (t) => {
  const built = await builtPage(t), page = await browser('chrome');
  await page.goto(built.url);
  await settle(page, 600);
  await page.eval('ME.sim.input.push(7, 1, 2, 0.5)');
  await settle(page);
  await page.eval('setTimeout(() => { throw new Error("made by the test"); })');
  await settle(page);
  const report = await page.eval('ME.report()'), shown = await page.eval('document.querySelector("#fault textarea").value');
  assert.match(shown, /^replay: \(\d+ characters, in the copied or saved report\)$/m);
  assert.ok(!shown.includes('"keyframe"'));
  // Built from this tree, so the tool knows the build.
  const root = tree(t, { 'report.txt': report });
  const run = () => execFileSync(process.execPath, [fileURLToPath(new URL('../tools/replay.mjs', import.meta.url)), join(root, 'report.txt')], { encoding: 'utf8' });
  assert.match(run(), /^ticks 0 to \d+ play the same\n$/);
  writeFileSync(join(root, 'report.txt'), report.replace(/"hashes":\[\[0,"[0-9a-f]+"/, '"hashes":[[0,"0000000000000000"'));
  assert.throws(run, (e) => /differs at tick 0/.test(e.stdout));
});

for (const kind of BROWSERS) {
  test(`log lines carry the tick, and what was only counted is logged and reported in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    await settle(page, 600);
    // A burst past the input queue and the command buffer; a channel, stood in, that lost events.
    await page.eval(`(() => {
      for (let i = 0; i < 200; i++) ME.sim.input.push(1);
      for (let i = 0; i < 3000; i++) ME.sim.commands.push(4, 0, 0);
      ME.sim.commands.apply();
      ME.sim.world.applyAdd(0, { name: 'stand-in', id: 0 });
      ME.sim.channels.push({ name: 'stand-in', count: 0, grown: 0, outbox: { count: 0, dropped: 5, collect() {} } });
    })()`);
    await settle(page, 600);
    await page.eval('setTimeout(() => { throw new Error("made by the test"); })');
    await settle(page);
    const report = await page.eval('ME.report()');
    for (const code of ['input.grown', 'commands.grown', 'events.dropped', 'world.deadOps']) {
      const line = new RegExp(`^#\\d+ tick (\\d+) .* sim/${code.replace('.', '\\.')}: `, 'm').exec(report);
      assert.ok(line && Number(line[1]) > 5, `${code}: ${report}`);
    }
    assert.match(report, /^counters: .*"commands\.grown":2,.*"events\.dropped":5,/m);
  });

  test(`the page asks for one worker fewer than the processors, up to six, in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    for (const [processors, workers] of [[4, 3], [32, 6], [1, 1]]) {
      const told = `<head><script>Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => ${processors} });</script>`;
      await page.goto(variant(t, built.html.replace('<head>', () => told)));
      await verdict(page);
      assert.equal(await page.eval('ME.panel.get("workers")'), `${workers} in use`, `${processors} processors`);
    }
  });

  test(`a determinism check that cannot run leaves the game running in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    const call = 'jobs.run("determinism")';
    assert.ok(built.html.includes(call), 'no call to alter');
    await page.goto(variant(t, built.html.replace(call, 'jobs.run("no-such-job")')));
    assert.match(await verdict(page), /^could not run: .*no-such-job/);
    const tick = await page.eval('ME.sim.tick');
    await settle(page, 600);
    assert.ok(await page.eval('ME.sim.tick') > tick, 'the loop stopped');
    assert.equal(await page.eval('ME.fault()'), null);
    assert.ok(page.console.some((m) => m.text.includes('determinism/not-run')), JSON.stringify(page.console));
  });

  test(`hiding the tab resets the clock of the running page in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    const resets = await page.eval(`(() => {
      let n = 0;
      const reset = ME.clock.reset;
      ME.clock.reset = function () { n += 1; return reset.call(this); };
      document.dispatchEvent(new Event('visibilitychange'));
      return n;
    })()`);
    assert.equal(resets, 1);
  });

  test(`a development build checks every system against its declarations in ${kind}`, async (t) => {
    const out = join(tree(t), 'index.html');
    await build({ root: fileURLToPath(new URL('..', import.meta.url)), out, dev: true });
    const page = await browser(kind);
    await page.goto(pathToFileURL(out).href);
    await settle(page);
    assert.equal(await page.eval('ME.fault()'), null);
    // A stand-in system that emits on a channel it never declared.
    await page.eval(`(() => {
      ME.sim.channels.push({ id: 0, name: 'stand-in', names: [], data: {}, count: 0, grown: 0, outbox: null });
      const context = { name: 'sneak', structural: false, writeChannel: [0], writeResource: [], mayWrite: () => false,
        refuse(what) { throw new Error('system sneak: ' + what); } };
      ME.sim.systems.push({ context, run: () => { ME.sim.channels[0].count += 1; } });
    })()`);
    await settle(page);
    assert.match((await page.eval('ME.fault()'))?.message ?? '', /system sneak: emitted on stand-in without declaring it/);
  });
}
