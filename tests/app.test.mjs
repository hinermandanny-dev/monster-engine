import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSERS, settle } from '../tools/browser/launch.mjs';
import { builtPage, browser } from './pages.mjs';
import { Schema } from '../src/sim/ecs/schema.js';
import { World } from '../src/sim/ecs/world.js';
import { Sim } from '../src/sim/sim.js';
import { playReplay } from '../src/sim/replay.js';

const key = (page, code) => page.eval(`dispatchEvent(new KeyboardEvent("keydown", { code: "${code}" }))`);

for (const kind of BROWSERS) {
  test(`the running page ticks, pauses, steps and changes speed in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    await settle(page, 600);
    assert.ok(await page.eval('ME.sim.tick') > 5, 'the simulation does not advance');
    assert.ok(Number(await page.eval('ME.panel.get("tick")')) > 0);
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
    const replay = JSON.parse(/^replay: (.*)$/m.exec(report)[1]);
    assert.equal(replay.build, built.id);
    assert.equal(replay.ticks, await page.eval('ME.sim.tick'));
    assert.deepEqual(replay.inputs.map((r) => r.slice(1)), [[7, 1, 2, 0.5, 0, 0]]);
    assert.ok(replay.hashes.length >= 3 && replay.hashes.at(-1)[0] === replay.ticks, JSON.stringify(replay.hashes));
    // The page's run, played here, is the same run.
    const make = (seed) => new Sim(new World(new Schema()), { seed }).build();
    assert.deepEqual(playReplay(replay, make, { build: built.id }), { ok: true, ticks: replay.ticks });
  });
}
