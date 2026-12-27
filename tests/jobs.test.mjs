import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { BROWSERS, settle } from '../tools/browser/launch.mjs';
import { builtPage, browser, variant, withScript } from './pages.mjs';
import { createScheduler, JOB_TIME_LIMIT_MS, READY_TIMEOUT_MS, READY_SLICES } from '../src/core/jobs/scheduler.js';
import { createInline } from '../src/core/jobs/inline.js';
import { PROTOCOL } from '../src/core/jobs/protocol.js';
import { JOBS } from '../src/app/jobs.js';
import { createCheck } from '../src/sim/proving/check.js';
import { KINDS } from './jobs/kinds.js';
import { suite } from './jobs/suite.js';

const real = fileURLToPath(new URL('..', import.meta.url));
const now = () => performance.now();
const noTimers = { set: () => 0, clear() {} };

// What the suite must see, wherever the jobs run.
const EXPECTED = {
  echo: { a: [1, 2], b: 'c', d: 2 }, later: 2, generator: 40,
  order: ['first', 'high', 'high2', 'raised', 'mid', 'low'],
  threw: ['threw', 'RangeError: made to fail'], stack: true, threwText: 'just a string', rejected: 'Error: failed later',
  unknown: 'unknown-kind', badPayload: 'clone', badResult: 'clone', afterErrors: 'still working',
  movedSum: 10, copiedSum: 11, callerLengths: [0, 2], given: [8, 3, 0],
  queued: 'cancelled', endless: 'cancelled', stopped: 1, neverRan: [],
  lateResult: 'cancelled', abortedBefore: 'cancelled', abortedQueued: 'cancelled', abortedRunning: 'cancelled', end: [[], 3, 0, 0],
};

test('the behaviour suite holds inline in Node', { timeout: 20_000 }, async () => {
  const jobs = createScheduler({ size: 0, inline: () => createInline({ kinds: KINDS, now }), timers: noTimers });
  const pumping = setInterval(() => jobs.pump(4), 1);
  try { assert.deepEqual(await suite(jobs), EXPECTED); } finally { clearInterval(pumping); }
});

// A page holding the suite, with the game's own content policy.
async function suitePage(t) {
  const bundle = async (entry, define) => (await esbuild.build({ absWorkingDir: real, entryPoints: [entry], bundle: true,
    write: false, format: 'iife', define, logLevel: 'silent' })).outputFiles[0].text;
  const worker = await bundle('tests/jobs/worker.js');
  const main = await bundle('tests/jobs/page.js', { __WORKER__: JSON.stringify(worker) });
  const policy = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(readFileSync(`${real}/src/app/page.html`, 'utf8'))[0];
  return variant(t, `<!doctype html><html><head><meta charset="utf-8">${policy}</head><body><script>\n${main}</script></body></html>`);
}

for (const kind of BROWSERS) {
  test(`the behaviour suite holds on a real worker in ${kind}`, async (t) => {
    const page = await browser(kind);
    await page.goto(await suitePage(t));
    const got = await page.eval('runSuite(1)');
    assert.equal(got.mode, 'workers');
    assert.deepEqual(got.result, EXPECTED);
    assert.deepEqual(got.errors, []);
  });

  test(`the behaviour suite holds inline in ${kind}`, async (t) => {
    const page = await browser(kind);
    await page.goto(await suitePage(t));
    const got = await page.eval('runSuite(0)');
    assert.equal(got.mode, 'inline');
    assert.deepEqual(got.result, EXPECTED);
  });

  test(`a crashed worker is replaced and a stuck one can be ended in ${kind}`, async (t) => {
    const page = await browser(kind);
    await page.goto(await suitePage(t));
    const got = await page.eval('runSuite(1, "thread")');
    assert.deepEqual(got.result, { crash: ['crashed', true], behind: 'behind the crash', respawns: 1,
      hard: 'cancelled', next: 'after the spin', after: ['workers', 1, 1],
      silent: 'crashed', then: 'after the silence', busy: 'resolved done', respawns2: 2 });
    assert.deepEqual(got.errors, [], 'the crash reached the page');
  });

  // The game's own page: its check is a job, so its verdict shows that the job ran to the end.
  const gamePage = async (t, change, query = '') => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(variant(t, change(built.html)) + query);
    let said = 'checking';
    for (let i = 0; i < 100 && said === 'checking'; i++) {
      await settle(page, 200);
      said = await page.eval('ME.panel.get("determinism")');
    }
    return { page, said, workers: await page.eval('ME.panel.get("workers")'), status: await page.eval('ME.jobs.status()'),
      fault: await page.eval('ME.fault()') };
  };

  test(`the game runs its check on workers in ${kind}`, async (t) => {
    const got = await gamePage(t, (html) => html);
    assert.equal(got.said, 'match');
    assert.equal(got.status.mode, 'workers');
    assert.match(got.workers, /^[1-6] in use$/);
    assert.deepEqual(got.page.console, []);
  });

  test(`a main thread busy for longer than the ready wait keeps its workers in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    // Right after the program's own script, before any worker can have been heard.
    await page.goto(variant(t, withScript(built.html, 'const until = performance.now() + 7000; while (performance.now() < until);')));
    let status;
    for (let i = 0; i < 50 && (status = await page.eval('ME.jobs.status()')).mode === 'starting'; i++) await settle(page, 200);
    await settle(page, 1000);
    status = await page.eval('ME.jobs.status()');
    assert.equal(status.mode, 'workers', status.reason);
    assert.ok(status.workers >= 1);
    assert.deepEqual(page.console, []);
  });

  test(`a cancelled job nobody listens to is no fault, another rejection still is, in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    await settle(page);
    // Alone, and with a then but no catch: both leave a rejection unhandled.
    await page.eval(`(() => {
      ME.jobs.run('determinism').cancel();
      const job = ME.jobs.run('determinism');
      job.promise.then(() => {});
      job.cancel();
    })()`);
    await settle(page);
    assert.equal(await page.eval('ME.fault()'), null);
    assert.equal(await page.eval('ME.loop.running'), true);
    assert.deepEqual(page.console, []);
    await page.eval('(() => { const e = new Error("not asked for"); e.name = "JobError"; e.code = "crashed"; Promise.reject(e); })()');
    await settle(page);
    assert.match((await page.eval('ME.fault()'))?.message ?? '', /not asked for/);
  });

  test(`with workers refused the game finishes its jobs itself in ${kind}`, async (t) => {
    const got = await gamePage(t, (html) => html.replace('worker-src blob:', "worker-src 'none'"));
    assert.equal(got.status.mode, 'inline');
    assert.match(got.workers, /^inline: a worker (did not start|could not be made)/);
    assert.equal(got.said, 'match');
    assert.equal(got.fault, null, 'a refusal that is handled is not a fault');
  });

  test(`jobs on the page's thread still finish behind the fault screen in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(variant(t, built.html) + '?workers=off');
    const got = await page.eval(`(async () => {
      ME_FAULT.fatal('made to fail');
      const late = new Promise((done) => setTimeout(done, 15000, 'still waiting'));
      const hash = await Promise.race([ME.jobs.run('determinism').promise, late]);
      return { hash, running: ME.loop.running, fault: ME.fault().message };
    })()`);
    assert.equal(got.running, false);
    assert.equal(got.fault, 'made to fail');
    assert.match(got.hash, /^[0-9a-f]{16}$/);
  });

  test(`?workers=off runs the jobs on the page's thread in ${kind}`, async (t) => {
    const got = await gamePage(t, (html) => html, '?workers=off');
    assert.equal(got.workers, 'inline: workers are switched off');
    assert.equal(got.said, 'match');
    assert.deepEqual(got.page.console, []);
  });
}

// A transport the test drives by hand, to fail in every way a worker can.
function faulty() {
  const made = [], timers = [];
  const spawn = () => {
    const w = { sent: [], dead: false, handlers: null,
      post(message) { this.sent.push(message); }, listen(h) { this.handlers = h; }, terminate() { this.dead = true; },
      ready(protocol = PROTOCOL) { this.handlers.message({ type: 'ready', protocol }); },
      ok(result, id = this.sent.at(-1).id) { this.handlers.message({ type: 'ok', id, result }); },
      crash(text = 'boom') { this.handlers.error(text); },
    };
    made.push(w);
    return w;
  };
  // Ids start at 1, as a browser's do.
  return { made, spawn,
    timers: { set: (fn, ms) => timers.push({ fn, ms }), clear: (id) => { timers[id - 1] = null; } },
    waiting: () => timers.filter(Boolean).map((t) => t.ms),
    // Fires the timers that are set now, not the ones those set.
    expire: () => timers.slice().forEach((t, i) => { if (t && timers[i]) { timers[i] = null; t.fn(); } }) };
}
function scheduler(options = {}) {
  const net = faulty(), reports = [];
  const inline = () => createInline({ kinds: KINDS, now });
  const jobs = createScheduler({ spawn: net.spawn, size: 1, inline, timers: net.timers, report: (...r) => reports.push(r), ...options });
  return { jobs, net, reports };
}
const outcome = (job) => job.promise.then((r) => r, (e) => e.code);
const drain = async (jobs) => { for (let i = 0; i < 50; i++) { jobs.pump(100); await null; } };
const sentTo = (w) => w.sent.filter((m) => m.type === 'run').map((m) => m.payload);

test('jobs wait for a ready worker and go one at a time, the most urgent first', async () => {
  const { jobs, net } = scheduler({ size: 2 });
  const all = [1, 5, 3, 5, 0].map((priority, i) => jobs.run('echo', i, { priority }));
  assert.deepEqual(net.made.map(sentTo), [[], []], 'sent before the worker said ready');
  assert.equal(jobs.status().mode, 'starting');
  net.made[0].ready();
  assert.deepEqual(sentTo(net.made[0]), [1], 'more than one job in flight, or the wrong one');
  net.made[1].ready();
  assert.deepEqual(sentTo(net.made[1]), [3]);
  net.made[0].ok('a');
  all[4].setPriority(9);
  net.made[1].ok('b');
  assert.deepEqual(sentTo(net.made[0]), [1, 2]);
  assert.deepEqual(sentTo(net.made[1]), [3, 4]);
  assert.equal(await all[1].promise, 'a');
});

test('a worker that never gets ready is given up and no queued job is lost', async () => {
  for (const fail of [(net) => { for (let i = 0; i < READY_SLICES; i++) net.expire(); }, (net) => net.made[0].crash('refused'), (net) => net.made[0].ready(PROTOCOL + 1)]) {
    const { jobs, net, reports } = scheduler();
    const all = [1, 2, 3].map((i) => outcome(jobs.run('later', i)));
    fail(net);
    assert.equal(jobs.status().mode, 'inline');
    assert.ok(net.made[0].dead);
    await drain(jobs);
    assert.deepEqual(await Promise.all(all), [2, 3, 4]);
    assert.equal(reports.at(-1)[1], 'inline');
  }
});

test('the ready wait is many short timers in a row, so that a stall costs one of them', () => {
  const { jobs, net } = scheduler();
  assert.equal(READY_SLICES, 10);
  for (let i = 1; i < READY_SLICES; i++) {
    assert.deepEqual(net.waiting(), [READY_TIMEOUT_MS / READY_SLICES], `slice ${i}`);
    net.expire();
    assert.equal(jobs.status().mode, 'starting', `given up after ${i} slices`);
  }
  net.made[0].ready();
  assert.deepEqual(net.waiting(), [], 'a ready worker leaves no timer');
  assert.equal(jobs.status().mode, 'workers');
});

// The order of "the overdue timer fired" and "the ready arrived" is the browser's to choose after a stall, so it is chosen
// here. The page test of a busy main thread is only the smoke test of this.
test('a ready heard just after the timer that a stall held back is still taken', () => {
  const { jobs, net } = scheduler();
  net.expire();
  net.made[0].ready();
  assert.equal(jobs.status().mode, 'workers', jobs.status().reason);
  assert.ok(!net.made[0].dead);
});

test('a job that is over no longer listens to its abort signal', () => {
  const { jobs, net } = scheduler();
  net.made[0].ready();
  const abort = new AbortController();
  let listening = 0;
  const { signal } = abort, add = signal.addEventListener.bind(signal), remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...a) => { listening += 1; add(...a); };
  signal.removeEventListener = (...a) => { listening -= 1; remove(...a); };
  jobs.run('echo', 1, { signal });
  assert.equal(listening, 1);
  net.made[0].ok('done');
  assert.equal(listening, 0);
});

test('a worker that cannot be made at all leads to inline running', async () => {
  const { jobs } = scheduler({ spawn: () => { throw new Error('no workers here'); }, size: 3 });
  const job = outcome(jobs.run('echo', 'done'));
  assert.equal(jobs.status().mode, 'inline');
  assert.match(jobs.status().reason, /no workers here/);
  await drain(jobs);
  assert.equal(await job, 'done');
});

test('one worker of two failing leaves the other in use', () => {
  const { jobs, net } = scheduler({ size: 2 });
  net.made[0].ready();
  net.made[1].crash('did not load');
  assert.deepEqual([jobs.status().mode, jobs.status().workers], ['workers', 1]);
});

test('a crash fails the running job, respawns three times, then moves inline', async () => {
  const { jobs, net } = scheduler();
  const all = [0, 1, 2, 3, 4].map((i) => outcome(jobs.run('later', i)));
  for (let i = 0; i < 4; i++) {
    net.made[i].ready();
    net.made[i].crash();
  }
  assert.equal(net.made.length, 4);
  assert.ok(net.made.every((w) => w.dead));
  assert.equal(jobs.status().mode, 'inline');
  await drain(jobs);
  assert.deepEqual(await Promise.all(all), ['crashed', 'crashed', 'crashed', 'crashed', 5]);
});

test('a worker that goes silent fails its job at the time limit and is replaced', async () => {
  const { jobs, net } = scheduler();
  net.made[0].ready();
  assert.deepEqual(net.waiting(), [], 'the ready timeout is over and nothing runs');
  const lost = outcome(jobs.run('echo', 'lost')), next = outcome(jobs.run('echo', 'next'));
  assert.deepEqual(net.waiting(), [JOB_TIME_LIMIT_MS]);
  net.expire();
  assert.equal(await lost, 'crashed');
  assert.ok(net.made[0].dead);
  assert.equal(jobs.status().respawns, 1);
  net.made[1].ready();
  net.made[1].ok('served');
  assert.equal(await next, 'served');
  assert.deepEqual(net.waiting(), [], 'an answered job leaves no timer');
});

test('a job sets its own time limit, and a cancelled one is still watched', async () => {
  const { jobs, net } = scheduler();
  net.made[0].ready();
  const short = jobs.run('echo', 1, { timeLimit: 50 });
  assert.deepEqual(net.waiting(), [50]);
  short.cancel();
  assert.equal(await outcome(short), 'cancelled');
  assert.deepEqual(net.waiting(), [50], 'the worker has not answered yet');
  net.expire();
  assert.ok(net.made[0].dead, 'the silent worker was kept');
  net.made[1].ready();
  jobs.run('echo', 2, { timeLimit: Infinity });
  assert.equal(sentTo(net.made[1]).length, 1);
  assert.deepEqual(net.waiting(), []);
  assert.throws(() => jobs.run('echo', 3, { timeLimit: 0 }), /timeLimit/);
});

test('a late or unasked reply is not delivered', async () => {
  const { jobs, net } = scheduler();
  net.made[0].ready();
  const first = jobs.run('echo', 'first');
  const old = net.made[0], id = old.sent.at(-1).id;
  first.cancel({ hard: true });
  assert.ok(old.dead, 'a hard cancel ends the worker');
  const second = jobs.run('echo', 'second');
  net.made[1].ready();
  old.ok('from the ended worker', net.made[1].sent.at(-1).id);
  old.crash('the ended worker again');
  net.made[1].ok('for another job', id);
  net.made[1].ok('right');
  assert.equal(await outcome(first), 'cancelled');
  assert.equal(await second.promise, 'right');
  assert.equal(jobs.status().respawns, 0, 'a hard cancel is not a crash');
});

test('a cancelled running job is told, stays cancelled, and holds the worker until it answers', async () => {
  const { jobs, net } = scheduler();
  net.made[0].ready();
  const first = jobs.run('echo', 1), second = jobs.run('echo', 2);
  first.cancel();
  assert.deepEqual(net.made[0].sent.at(-1), { type: 'cancel', id: 1 });
  assert.equal(await outcome(first), 'cancelled');
  assert.deepEqual(sentTo(net.made[0]), [1], 'the worker is still busy');
  net.made[0].ok('too late', 1);
  assert.deepEqual(sentTo(net.made[0]), [1, 2]);
  net.made[0].ok('two');
  assert.equal(await second.promise, 'two');
});

test('without a fallback, and after shutdown, jobs fail as having no worker', async () => {
  const bare = scheduler({ inline: null });
  const waiting = outcome(bare.jobs.run('echo', 1));
  bare.net.made[0].crash('refused');
  assert.equal(await waiting, 'no-worker');
  assert.equal(await outcome(bare.jobs.run('echo', 2)), 'no-worker');

  const { jobs, net } = scheduler();
  net.made[0].ready();
  const running = outcome(jobs.run('echo', 1)), queued = outcome(jobs.run('echo', 2));
  jobs.dispose();
  assert.ok(net.made[0].dead);
  assert.deepEqual([await running, await queued, await outcome(jobs.run('echo', 3))], ['no-worker', 'no-worker', 'no-worker']);
});

test('the inline pump keeps to its budget but always moves on', () => {
  let time = 0;
  const inline = createInline({ kinds: { echo: (x) => x }, now: () => (time += 3) });
  const replies = [];
  inline.listen({ message: (m) => replies.push(m.type) });
  for (let id = 1; id <= 3; id++) inline.post({ type: 'run', id, kind: 'echo', payload: id }, []);
  assert.ok(inline.pump(0) > 0);
  assert.deepEqual(replies, ['ready']);
  inline.pump(1000);
  assert.deepEqual(replies, ['ready', 'ok', 'ok', 'ok']);
});

test('the determinism job of the game ends in the hash of this machine', async () => {
  const jobs = createScheduler({ size: 0, inline: () => createInline({ kinds: JOBS, now }), timers: noTimers });
  const pumping = setInterval(() => jobs.pump(20), 1);
  try { assert.equal(await jobs.run('determinism').promise, createCheck()(600)); } finally { clearInterval(pumping); }
});
