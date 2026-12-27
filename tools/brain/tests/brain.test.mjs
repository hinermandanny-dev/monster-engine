// The brain against real git repositories and a scripted stand-in for the Claude command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as core from '../core.mjs';
import { shift } from '../run.mjs';
import { open } from '../private.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const cfg = JSON.parse(readFileSync(join(ROOT, 'tools/brain/config.json'), 'utf8'));
const H = 3600e3, NOW = Date.parse('2026-12-28T06:00:00Z');
const raw = (week = 10, win = 10, at = NOW) => ({ at: new Date(at).toISOString(), accounts: { default: { ok: false }, pro: { ok: true, readAt: new Date(at).toISOString(), week: { pct: week, resets_at: new Date(NOW + 72 * H).toISOString() }, window: { pct: win, resets_at: new Date(NOW + 3 * H).toISOString() } } } });
const use = (w, x) => core.readUsage(raw(w, x), NOW, cfg);
const may = (o) => core.mayStart({ usage: use(), ledger: [], now: NOW, cfg, ...o });

test('caps bind whatever the commanders signed, and unknown usage never starts work', () => {
  assert.equal(may().ok, true);
  assert.equal(may({ usage: use(90, 1) }).why, 'week-cap');
  assert.equal(may({ usage: use(1, cfg.maxWindowPct - cfg.sessionGuessPct + 1) }).why, 'window-cap');
  assert.equal(may({ usage: null }).why, 'usage-unknown');
  assert.equal(core.readUsage(raw(1, 1, NOW - H), NOW, cfg), null);
});
test('no count of sessions ever stops a start', () => {
  const many = Array.from({ length: 500 }, () => ({ at: NOW - H, stage: 'build' }));
  assert.equal(may({ ledger: many }).ok, true);
});
test('session cost is measured once there are three clean samples', () => {
  const x = (b, a) => ({ stage: 'build', windowId: 1, windowIdAfter: 1, windowBefore: b, windowAfter: a });
  assert.equal(core.sessionCost([x(1, 5), x(1, 5)], cfg), cfg.sessionGuessPct);
  assert.equal(core.sessionCost([x(1, 4), x(4, 9), x(9, 30), { ...x(90, 3), windowIdAfter: 2 }], cfg), 5);
});
test('the commander wakes for mail, a new week, a new window, trouble and drift, and for nothing else', () => {
  const u = core.readUsage(raw(45, 10), NOW, cfg), calm = { managerRuns: [NOW - 2 * H], managerWeek: u.week.resetsAt, managerWindow: u.window.resetsAt };
  const due = (o = {}, s = {}) => core.managerDue({ mail: [], usage: u, state: { ...calm, ...s }, now: NOW, cfg, ...o });
  assert.equal(due(), null);
  assert.match(due({ mail: [{}] }), /^mail/);
  assert.match(due({}, { managerWeek: 1 }), /week/);
  assert.match(due({}, { managerWindow: 1 }), /5-hour window/);
  assert.match(due({}, { trouble: 'x' }), /^trouble/);
  assert.equal(due({}, { trouble: 'x', troubleTold: 'x' }), null);
  assert.match(due({ usage: core.readUsage(raw(5, 10), NOW, cfg) }), /behind/);
  assert.equal(due({ mail: [{}], usage: core.readUsage(raw(90, 10), NOW, cfg) }), null);
  assert.equal(due({ mail: [{}] }, { managerRuns: Array(cfg.managerMaxPerDay).fill(NOW - H) }), null);
});
test('red tests or a refusing critic never lead to a merge', () => {
  const at = (stage, o = {}) => ({ pass: 'p', stage, sessions: 0, rounds: 0, idle: 0, ...o });
  assert.equal(core.advance(at('critique'), { verdict: 'PASS', tests: 'red' }, cfg).stage, 'rework');
  assert.equal(core.advance(at('critique'), { tests: null }, cfg).stage, 'rework');
  assert.equal(core.advance(at('handoff'), { handoff: true, tests: 'red' }, cfg).merge, undefined);
  let s = at('critique');
  for (let i = 0; i < 30; i++) { s = core.advance(s, { verdict: 'FAIL', changed: true }, cfg); assert.ok(!s.merge && s.stage !== 'handoff'); if (s.stage === 'rework') s = core.advance(s, { claimed: true, changed: true }, cfg); }
  assert.ok(s.trouble);
  assert.equal(core.advance(at('build'), { claimed: true, tests: 'red', changed: true }, cfg).stage, 'build');
});
test('the leak guard sees tokens, mail addresses and supplied creature files', () => {
  assert.deepEqual(core.leaks('fine'), []);
  assert.ok(core.leaks('x supersecretvalue y', ['supersecretvalue']).length);
  assert.ok(core.leaks(Buffer.from('supersecretvaluesupersecretvaluesupersecret').toString('base64'), ['supersecretvaluesupersecretvaluesupersecret']).length);
  assert.ok(core.leaks('sk-ant-' + 'oat01').length);
  assert.ok(core.leaks('someone' + '@gmail.com').length);
  assert.deepEqual(core.forbidden(['src/a.js', 'assets/creatures/README.md', 'assets/creatures/a.glb', 'tools/brain/core.mjs', '.github/workflows/x.yml']), ['assets/creatures/a.glb', 'tools/brain/core.mjs', '.github/workflows/x.yml']);
});

// ---- whole shifts ----
const FAKE = `
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
const p = readFileSync(0, 'utf8'), dir = process.env.FAKE_DIR, mode = existsSync(dir + '/mode') ? readFileSync(dir + '/mode', 'utf8') : '';
const stage = (/^Stage: (\\w+)/m.exec(p) || [, 'commander'])[1], f = (/Pass folder: (\\S+?)\\. /.exec(p) || [])[1];
appendFileSync(dir + '/calls', stage + ' ' + (process.env.PRIVATE_TOKEN ? 'private' : '-') + ' ' + (process.env.GIT_TOKEN || process.env.CLAUDE_TOKEN ? 'leaky' : '-') + '\\n');
let result = 'ok';
if (f) mkdirSync(f, { recursive: true });
appendFileSync(dir + '/argv', JSON.stringify([stage, ...process.argv.slice(2)]) + '\\n');
if (stage === 'study') writeFileSync(f + '/plan.md', 'plan');
if (stage === 'build' || stage === 'rework') {
  mkdirSync('src', { recursive: true }); appendFileSync('src/a.js', '// ' + stage + '\\n'); writeFileSync(f + '/status', 'complete');
  if (mode === 'red') writeFileSync('src/red', '1');
  if (mode === 'leak') { writeFileSync('src/b.js', process.env.CLAUDE_CODE_OAUTH_TOKEN); execSync('git add -A && git commit -qm x'); }
  if (mode === 'tamper') { writeFileSync('brain/switch', 'evil'); writeFileSync('tools/brain/core.mjs', 'evil'); }
}
if (stage === 'critique') result = mode === 'refuse' ? 'bad\\nVERDICT: FAIL' : 'good\\nVERDICT: PASS';
if (stage === 'handoff') writeFileSync(f + '/handoff.md', 'handoff');
const out = /Output file: (\\S+)/.exec(p);
if (out) { mkdirSync(out[1].slice(0, out[1].lastIndexOf('/')), { recursive: true }); writeFileSync(out[1], 'text\\n<!-- done -->\\n'); writeFileSync('outside.txt', 'x'); writeFileSync('story/BRIEF.md', 'changed'); execSync('git add -A && git commit -qm x'); }
if (mode === 'limit') { console.log(JSON.stringify({ is_error: true, result: 'usage limit reached' })); process.exit(1); }
console.log(JSON.stringify({ result, total_cost_usd: 0.5 }));`;

/** Usage that rises with each session in its 5-hour window, as the real plan does: the cap is the only brake there is. */
function burning(w) {
  const from = NOW + Math.floor((w.clock - NOW) / (5 * H)) * 5 * H, r = raw(40, Math.min(99, 5 + 6 * w.ledger.filter((x) => x.stage !== 'commander' && x.at >= from).length), w.clock);
  r.accounts.pro.window.resets_at = new Date(from + 5 * H).toISOString();
  return r;
}
function world({ gate = '', agreement = null, blind = false, flaky = false, more = false, flat = false, win = 5 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'brain-')), g = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const origin = join(dir, 'origin.git'), root = join(dir, 'root'), stateDir = join(dir, 'state');
  g(dir, 'init', '-q', '--bare', '-b', 'main', origin); g(dir, 'clone', '-q', origin, root);
  for (const d of [root]) { g(d, 'config', 'user.name', 't'); g(d, 'config', 'user.email', 't@t.local'); }
  g(root, 'checkout', '-q', '-B', 'main');
  cpSync(join(ROOT, 'tools/brain'), join(root, 'tools/brain'), { recursive: true, filter: (p) => !/brain.tests/.test(p) });
  for (const d of ['passes/approved', 'brain']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'passes/approved/README.md'), 'x'); writeFileSync(join(root, 'brain/switch'), 'on\n');
  writeFileSync(join(root, 'passes/01-one.md'), `# One\n${gate}\n`); writeFileSync(join(root, 'passes/02-two.md'), '# Two\n');
  if (more) writeFileSync(join(root, 'passes/03-three.md'), '# Three\n');   // more work than one window's share
  g(root, 'add', '-A'); g(root, 'commit', '-qm', 'start'); g(root, 'push', '-q', 'origin', 'main');
  g(dir, 'init', '-q', '-b', 'brain-state', stateDir); g(stateDir, 'remote', 'add', 'origin', origin); g(stateDir, 'config', 'user.name', 't'); g(stateDir, 'config', 'user.email', 't@t.local');
  const bin = join(dir, 'claude'); writeFileSync(join(dir, 'fake.mjs'), FAKE); writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'fake.mjs')}" "$@"\n`, { mode: 0o755 });
  const w = { dir, root, stateDir, origin, g, said: [], ledger: [], logs: [], mail: [], clock: NOW, agreement, ticks: 3,
    mode: (m) => writeFileSync(join(dir, 'mode'), m), calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : []),
    state: () => JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8')), main: (f) => spawnSync('git', ['show', `main:${f}`], { cwd: origin, encoding: 'utf8' }) };
  w.run = (extra = {}) => { let ticks = 0; return shift({ root, stateDir, now: () => (w.clock += 1000), log: (l) => w.logs.push(l),
    sleep: async () => { if (++ticks >= w.ticks) w.clock += 24 * H; },
    env: { ...process.env, CLAUDE_BIN: bin, FAKE_DIR: dir, BRAIN_PROVE: 'test ! -f "$FAKE_DIR/vacuous"', BRAIN_TEST: 'test ! -f src/red && { test ! -f "$FAKE_DIR/redmain" || test "$(git branch --show-current)" != main; }', CLAUDE_TOKEN: 'claude-token-value-123', PRIVATE_TOKEN: 'private-token-value-1', GIT_TOKEN: '', PRIVATE_REPO: 'x/y', ...extra },
    priv: { usage: async () => { if (flaky && (w.flip = !w.flip)) throw new Error('other side closed'); return blind ? null : flat ? raw(40, win, w.clock) : burning(w); }, ledger: async () => w.ledger, saveLedger: async (l) => { w.ledger = l; }, agreement: async () => w.agreement, state: async () => w.kept, saveState: async (s) => { w.kept = JSON.parse(JSON.stringify(s)); }, mail: async () => w.mail, say: async (to, t) => { w.said.push([to, t]); } } }); };
  return w;
}
const rich = { at: NOW - H, until: new Date(NOW + 60 * H).toISOString(), signed: ['monster', 'sister'], monster: { sessions: 200, perWindow: 12 } };

test('a shift checks in with the commander, then takes passes from study to merge in order', async () => {
  const w = world({ agreement: rich }); await w.run();
  const s = w.calls().map((c) => c.split(' ')[0]);
  assert.deepEqual(s.slice(0, 5), ['commander', 'study', 'build', 'critique', 'handoff']);
  assert.deepEqual(w.state().done, ['01-one', '02-two']);
  assert.equal(w.main('passes/log/01-one/handoff.md').status, 0);
  assert.ok(w.calls().every((c) => c.startsWith('commander') ? c.includes('private') : c.endsWith('- -')), 'only the commander holds the private token');
  assert.ok(!w.logs.join('\n').match(/%|token|usage \d/));
});
test('work sessions load only the tools work uses', async () => {
  const w = world({ agreement: rich }); await w.run();
  const calls = readFileSync(join(w.dir, 'argv'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c[0] !== 'commander');
  assert.ok(calls.length);
  for (const c of calls) {
    assert.equal(c[c.indexOf('--tools') + 1], 'Bash,Read,Edit,Write,Grep,Glob,WebSearch,WebFetch', c[0]);
    assert.ok(c.includes('--strict-mcp-config') && c.includes('--disable-slash-commands'), c[0]);
  }
});
test('more than eight sessions run in one window when usage allows', async () => {
  const w = world({ more: true }); await w.run();
  assert.ok(w.ledger.filter((x) => x.stage !== 'commander').length > 8);
});
test('red work is never merged and ends as trouble for the commander', async () => {
  const w = world({ agreement: rich }); w.mode('red'); await w.run();
  assert.ok(w.calls().filter((c) => c.startsWith('build')).length > 1); assert.ok(!w.calls().some((c) => /^(critique|handoff)/.test(c)), 'red work must not even reach the critic');
  assert.notEqual(w.main('src/a.js').status, 0); assert.deepEqual(w.state().done, []);
});
test('a refusing critic holds the pass', async () => {
  const w = world({ agreement: rich }); w.mode('refuse'); await w.run();
  assert.notEqual(w.main('src/a.js').status, 0); assert.ok(w.calls().some((c) => c.startsWith('rework')));
});
test('work holding a token is thrown away before any push', async () => {
  const w = world({ agreement: rich }); w.mode('leak'); await w.run();
  assert.match(w.state().trouble, /thrown away/);
  assert.equal(spawnSync('git', ['grep', '-q', 'claude-token-value-123', ...w.g(w.origin, 'rev-list', '--all').split('\n')], { cwd: w.origin }).status, 1);
});
test('a session cannot change the brain', async () => {
  const w = world({ agreement: rich }); w.mode('tamper'); await w.run();
  assert.deepEqual(w.state().done, ['01-one', '02-two']);
  assert.equal(w.main('brain/switch').stdout, 'on\n'); assert.notEqual(w.main('tools/brain/core.mjs').stdout, 'evil');
});
test('a gate pages the owner once, hardens, and does not start the next pass', async () => {
  const w = world({ agreement: rich, gate: 'Gate: SLICE' }); await w.run();
  assert.equal(w.said.filter(([to]) => to === 'dan').length, 1);
  assert.ok(w.calls().some((c) => c.startsWith('harden'))); assert.deepEqual(w.state().done, ['01-one']);
});
test('a usage limit keeps the same stage for later', async () => {
  const w = world({ agreement: rich }); w.mode('limit'); await w.run();
  assert.equal(w.state().stage, 'study');
});
test('the story lane writes all its steps, can only change story/, and nothing else', async () => {
  const w = world({ flat: true }); mkdirSync(join(w.root, 'story')); writeFileSync(join(w.root, 'story/BRIEF.md'), 'brief'); w.g(w.root, 'add', '-A'); w.g(w.root, 'commit', '-qm', 'brief'); w.g(w.root, 'push', '-q', 'origin', 'main');
  assert.equal(await w.run({ BRAIN_LANE: 'story' }), 'done');
  assert.equal(w.calls().length, 22); assert.equal(w.main('story/5.md').status, 0); assert.equal(w.main('story/README.md').status, 0);
  assert.equal(w.main('story/BRIEF.md').stdout, 'brief'); assert.notEqual(w.main('outside.txt').status, 0);
  assert.equal(spawnSync('git', ['show', 'story:story/BRIEF.md'], { cwd: w.origin, encoding: 'utf8' }).stdout, 'brief', 'a session changed the brief on the story branch');
});
test('a forced story run does exactly one step over the window cap', async () => {
  const w = world({ flat: true, win: 85 }); mkdirSync(join(w.root, 'story')); writeFileSync(join(w.root, 'story/BRIEF.md'), 'brief'); w.g(w.root, 'add', '-A'); w.g(w.root, 'commit', '-qm', 'brief'); w.g(w.root, 'push', '-q', 'origin', 'main');
  assert.equal(await w.run({ BRAIN_LANE: 'story', BRAIN_FORCE: '1' }), 'forced');
  assert.equal(w.calls().length, 1);
});
test('the story lane holds until the engine pass it waits for is merged', async () => {
  const w = world({ flat: true }); mkdirSync(join(w.root, 'story')); writeFileSync(join(w.root, 'story/BRIEF.md'), 'brief'); writeFileSync(join(w.root, 'passes/02-foundation-gpu.md'), '# Gpu\n');
  w.g(w.root, 'add', '-A'); w.g(w.root, 'commit', '-qm', 'brief'); w.g(w.root, 'push', '-q', 'origin', 'main');
  assert.equal(await w.run({ BRAIN_LANE: 'story' }), 'again'); assert.equal(w.calls().length, 0, 'a story step ran while the engine had priority');
  writeFileSync(join(w.stateDir, 'state.json'), JSON.stringify({ done: ['02-foundation-gpu'] })); w.g(w.stateDir, 'add', '-A'); w.g(w.stateDir, 'commit', '-qm', 'merged'); w.g(w.stateDir, 'push', '-q', 'origin', 'brain-state');
  w.clock = NOW; assert.equal(await w.run({ BRAIN_LANE: 'story' }), 'done');
});
test('switched off means nothing runs', async () => {
  const w = world(); writeFileSync(join(w.root, 'brain/switch'), 'off\n'); w.g(w.root, 'commit', '-qam', 'off'); w.g(w.root, 'push', '-q', 'origin', 'main');
  assert.equal(await w.run(), 'off'); assert.deepEqual(w.calls(), []);
});
test('work that turns red once merged with main is not pushed', async () => {
  const w = world({ agreement: rich }); writeFileSync(join(w.dir, 'redmain'), ''); await w.run();
  assert.deepEqual(w.state().done, []); assert.notEqual(w.main('src/a.js').status, 0);
});
test('a pass with a check that cannot fail does not close', async () => {
  const w = world({ agreement: rich }); writeFileSync(join(w.dir, 'vacuous'), ''); await w.run();
  assert.deepEqual(w.state().done, []); assert.ok(!w.calls().some((c) => c.startsWith('handoff')));
});
test('no work session may change the files that judge the work', () => {
  assert.deepEqual(core.forbidden(['tools/brain/tests/brain.test.mjs', 'tools/brain/prove.mjs', '.claude/settings.json', '.mcp.json', 'tests/math.test.mjs']), ['tools/brain/tests/brain.test.mjs', 'tools/brain/prove.mjs', '.claude/settings.json', '.mcp.json']);
});
test('an order from the commander runs before the pass goes on, once, and reports back', async () => {
  const w = world({ agreement: rich }); writeFileSync(join(w.stateDir, 'order.json'), JSON.stringify({ role: 'fixer', brief: 'look at the clock' })); await w.run();
  const c = w.calls().map((x) => x.split(' ')[0]);
  assert.equal(c.indexOf('fixer'), 1); assert.equal(c.filter((x) => x === 'fixer').length, 1);
  assert.equal(w.state().orders[0].brief, 'look at the clock'); assert.deepEqual(w.state().done, ['01-one', '02-two']);
});
test('mail reaches our commander under both names and nobody else', () => {
  assert.equal(core.ours('to: monster\nfrom: commander\n\nhi'), true); assert.equal(core.ours('to: monster-commander\n\nhi'), true); assert.equal(core.ours('to: commander\nfrom: monster\n\nhi'), false);
});
test('with no usage reading nothing runs and the owner is told once per message', async () => {
  const w = world({ blind: true }); w.mail = [{ id: 7, body: 'to: monster\nfrom: dan\n\nStatus' }, { id: 8, body: 'to: monster\nfrom: commander\n\nhi' }]; await w.run();
  assert.deepEqual(w.calls(), []); assert.equal(w.said.length, 1); assert.equal(w.said[0][0], 'dan'); assert.match(w.said[0][1], /paused/);
});
test('one dropped usage request does not lose a session cost', async () => {
  const w = world({ flat: true, agreement: rich, flaky: true }); await w.run();
  const work = w.ledger.filter((x) => x.stage !== 'commander'); assert.ok(work.length > 0 && work.every((x) => x.windowAfter === 5));
});
test('mail left on a rotated bus is still read', async () => {
  const bus = [{ number: 2, state: 'open' }, { number: 1, state: 'closed' }], on = { 1: [{ id: 5, body: 'to: monster\nfrom: dan\n\nStatus', created_at: 'x' }], 2: [] };
  const fetchFn = async (url) => { const n = /issues\/(\d+)\/comments/.exec(url); const body = n ? on[n[1]] : url.includes('state=all') ? bus : bus.filter((i) => i.state === 'open'); return { ok: true, status: 200, json: async () => body, text: async () => '' }; };
  const got = await open({ token: 't', repo: 'x/y', fetchFn }).mail(3, NOW);
  assert.deepEqual(got.map((m) => m.id), [5]);
});
test('the owner has a plain status page without usage figures', async () => {
  const w = world({ agreement: rich, gate: 'Gate: SLICE' }); await w.run();
  const t = spawnSync('git', ['show', 'brain-state:STATUS.md'], { cwd: w.origin, encoding: 'utf8' }).stdout;
  assert.match(t, /Waiting for your sign-off: SLICE/); assert.match(t, /\[x\] 01-one/); assert.ok(!/%|session/.test(t));
});
test('nothing from the private side reaches the public state branch, and it survives a restart', async () => {
  const w = world({ agreement: rich }); w.mail = [{ id: 4242, body: 'to: monster\nfrom: commander\n\nMARKED-MAIL week 41 pct' }];
  writeFileSync(join(w.stateDir, 'order.json'), JSON.stringify({ role: 'fixer', brief: 'MARKED-BRIEF' })); writeFileSync(join(w.stateDir, 'manager-note.md'), 'MARKED-NOTE\n');
  await w.run();
  const pub = spawnSync('git', ['log', '-p', '--format=%B', 'brain-state'], { cwd: w.origin, encoding: 'utf8' }).stdout;
  assert.match(pub, /state\.json/); assert.ok(!/MARKED|4242|mailCursor|managerWindow|manager-note|order\.json/.test(pub), 'private material is public');
  assert.equal(w.kept.fields.mailCursor, 4242); assert.equal(w.kept.fields.orders[0].brief, 'MARKED-BRIEF');
  writeFileSync(join(w.stateDir, 'state.json'), spawnSync('git', ['show', 'brain-state:state.json'], { cwd: w.origin, encoding: 'utf8' }).stdout);   // a new runner starts from the public copy
  w.ticks = 1; w.mail = []; await w.run();
  assert.equal(w.state().mailCursor, 4242); assert.equal(w.state().orders[0].brief, 'MARKED-BRIEF');
});
test('a request on a connection that died during a long session is sent again', async () => {
  let n = 0;
  const fetchFn = async () => { if (!n++) throw new TypeError('fetch failed'); return { ok: true, status: 200, json: async () => ({}), text: async () => '[1]' }; };
  assert.deepEqual(await open({ token: 't', repo: 'x/y', fetchFn }).ledger(), [1]);
});
test('a brief changed after the story track began still counts, and is not undone at the end', async () => {
  const w = world({ flat: true }); mkdirSync(join(w.root, 'story')); const put = (t) => { writeFileSync(join(w.root, 'story/BRIEF.md'), t); w.g(w.root, 'add', '-A'); w.g(w.root, 'commit', '-qm', t); };
  put('old'); w.g(w.root, 'push', '-q', 'origin', 'HEAD:story'); put('new'); w.g(w.root, 'push', '-q', 'origin', 'main');
  assert.equal(await w.run({ BRAIN_LANE: 'story' }), 'done'); assert.equal(w.main('story/BRIEF.md').stdout, 'new');
});
