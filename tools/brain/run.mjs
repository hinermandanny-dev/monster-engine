// One shift of the brain. It reads the shared usage, wakes the commander when something real changed, runs work sessions
// one after another while the caps allow it, and leaves. State lives on the brain-state branch.
//   node tools/brain/run.mjs          (inside .github/workflows/brain.yml)
// The log of this program is public: it prints stage names and exit codes only.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { open, discover } from './private.mjs';
import { nextStory, finished } from './story.mjs';
import { readUsage, mayStart, managerDue, advance, nextPass, leaks, forbidden, field } from './core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

export async function shift({ root, stateDir, env = process.env, priv, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log }) {
  const cfg = JSON.parse(read(join(HERE, 'config.json')));
  const secrets = [env.CLAUDE_TOKEN, env.PRIVATE_TOKEN, env.GIT_TOKEN].map((s) => (s || '').trim());
  const statePath = join(stateDir, 'state.json'), started = now();
  let state = existsSync(statePath) ? JSON.parse(read(statePath)) : { done: [], managerRuns: [], mailCursor: 0 };
  let ledger = null;
  // This repository is public, so its state branch carries only the fields named here. Everything else (what the commanders and the
  // owner wrote, timings tied to usage, session output) and the commander's note and order files are kept on the private side.
  const PUBLIC = ['done', 'gate', 'pass', 'stage', 'sessions', 'rounds', 'idle', 'hardened'], HELD = ['manager-note.md', 'order.json'];
  const only = (keep) => Object.fromEntries(Object.entries(state).filter(([k]) => keep(k)));
  const kept = await priv.state();
  let keptText = JSON.stringify(kept);
  if (kept) {
    Object.assign(state, kept.fields);
    for (const f of HELD) if (kept.files[f] != null) writeFileSync(join(stateDir, f), kept.files[f]);
  }

  const run = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...o });
  // Work sessions, and every program they wrote, run as a separate user that cannot read this process, its tokens or the state folder.
  // The checkout is lent to that user and taken back; its git configuration is restored and hooks never run, so nothing left behind
  // in it can act with our rights.
  const worker = env.BRAIN_WORKER || '', me = worker ? run('id', ['-un']).stdout.trim() : '';
  const own = (who) => { if (worker && run('sudo', ['chown', '-R', `${who}:`, root]).status !== 0) throw new Error('could not hand over the checkout'); };
  const lent = (cmd, args, o) => {
    if (!worker) return run(cmd, args, o);
    const { env: e, shell, ...rest } = o, keep = Object.entries(e).filter(([k]) => /^(CLAUDE_CODE_OAUTH_TOKEN|BASH_\w+_TIMEOUT_MS|PATH|LANG|CI)$/.test(k)).map(([k, v]) => `${k}=${v}`);
    const conf = join(root, '.git', 'config'), before = read(conf);
    own(worker);
    try { return run('sudo', ['-u', worker, '-H', 'env', '-i', `HOME=/home/${worker}`, `USER=${worker}`, ...keep, ...(shell ? ['bash', '-c', cmd] : [cmd, ...args])], rest); }
    finally { run('sudo', ['pkill', '-KILL', '-u', worker]); own(me); rmSync(join(root, '.git', 'index.lock'), { force: true }); writeFileSync(conf, before); }
  };
  const git = (dir, ...a) => { const r = run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...a], { cwd: dir }); if (r.status !== 0) throw new Error(`git ${a[0]} failed`); return r.stdout.trim(); };
  const auth = secrets[2] ? ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`x-access-token:${secrets[2]}`).toString('base64')}`] : [];
  const push = (dir, ref, force) => { const r = run('git', ['-c', 'core.hooksPath=/dev/null', ...auth, 'push', '-q', ...(force ? ['-f'] : []), 'origin', ref], { cwd: dir }); if (r.status !== 0) throw new Error(`push of ${ref} failed`); };
  const fetchMain = () => { run('git', ['-c', 'core.hooksPath=/dev/null', ...auth, 'fetch', '-q', 'origin', 'main'], { cwd: root }); };
  /** A plain page for the owner. Public, so it says what the work is doing and nothing about usage. */
  const page = () => {
    const step = { study: 'being designed', build: 'being built', critique: 'being judged by a critic', rework: 'being repaired after criticism', handoff: 'being closed', harden: 'built; testers are attacking everything under it' };
    const all = existsSync(join(root, 'passes')) ? passes() : [];
    return `# How it is going\n\nUpdated ${new Date(now()).toISOString().slice(0, 16).replace('T', ' ')} UTC.\n\n${state.gate ? `**Waiting for your sign-off: ${state.gate}.**\n\n` : ''}Now: ${state.pass ? `\`${state.pass}\` is ${step[state.stage] || state.stage}.` : 'between passes.'}${state.trouble ? ` The commander is dealing with a problem: ${state.trouble}.` : ''}\n\n${all.map((p) => `- [${state.done.includes(p.id) ? 'x' : ' '}] ${p.id}${p.gate ? ' (your sign-off)' : ''}`).join('\n')}\n`;
  };
  const save = async () => {
    const hidden = { fields: only((k) => !PUBLIC.includes(k) && k !== 'mail'), files: Object.fromEntries(HELD.filter((f) => existsSync(join(stateDir, f))).map((f) => [f, read(join(stateDir, f))])) };
    if (JSON.stringify(hidden) !== keptText) { await priv.saveState(hidden); keptText = JSON.stringify(hidden); }
    const status = page(), open = JSON.stringify(only((k) => PUBLIC.includes(k)), null, 1);
    if (leaks(status + open, secrets).length) throw new Error('the public state held a secret');
    writeFileSync(join(stateDir, 'STATUS.md'), status);
    writeFileSync(statePath, open);
    git(stateDir, 'rm', '-q', '--cached', '--ignore-unmatch', ...HELD);
    git(stateDir, 'add', 'STATUS.md', 'state.json');
    if (git(stateDir, 'diff', '--cached', '--name-only')) { git(stateDir, 'commit', '-q', '-m', 'state'); push(stateDir, 'HEAD:brain-state'); }
    writeFileSync(statePath, JSON.stringify(state, null, 1));   // the commander reads the whole state from this local copy
  };
  // tests run without any login in their environment, because they run code a session wrote
  const clean = () => { const e = { ...env }; for (const k of ['CLAUDE_TOKEN', 'PRIVATE_TOKEN', 'GIT_TOKEN', 'PRIVATE_REPO']) delete e[k]; return e; };
  const test = () => { const t = lent(env.BRAIN_TEST || 'npm test', [], { cwd: root, shell: true, env: clean(), timeout: 40 * 60e3 }); return t.status === 0 ? null : `${t.stdout}\n${t.stderr}`.trim().slice(-3000) || 'npm test failed'; };

  // before work can close, every check has to prove that it can fail
  const prove = () => { const t = lent(env.BRAIN_PROVE || 'node tools/brain/prove.mjs', [], { cwd: root, shell: true, env: clean(), timeout: 60 * 60e3 }); return t.status === 0 ? null : `node tools/brain/prove.mjs is red\n${t.stdout}`.slice(0, 3000); };

  const claude = (stage, prompt, extra) => {
    const e = { ...clean(), ...(extra || {}), CLAUDE_CODE_OAUTH_TOKEN: secrets[0], BASH_DEFAULT_TIMEOUT_MS: '600000', BASH_MAX_TIMEOUT_MS: '1500000' };
    const tools = stage === 'commander' ? ['--tools', 'Bash,Read,ToolSearch', '--strict-mcp-config', '--disable-slash-commands', '--allowedTools', 'Read,Bash(node tools/brain/pm.mjs:*)', '--disallowedTools', 'Agent,Task,Edit,Write,WebFetch,WebSearch']
      : ['--permission-mode', 'bypassPermissions', '--tools', 'Bash,Read,Edit,Write,Grep,Glob,WebSearch,WebFetch', '--strict-mcp-config', '--disable-slash-commands', '--disallowedTools', 'Agent,Task'];   // every turn re-reads the tool definitions: load only what work uses
    const r = (stage === 'commander' ? run : lent)(env.CLAUDE_BIN || 'claude', ['-p', '--model', cfg.model, '--effort', cfg.effort[stage], '--max-turns', String(cfg.maxTurns[stage]), '--output-format', 'json', ...tools],
      { cwd: root, env: e, input: prompt, timeout: cfg.sessionLimitMin * 60e3 });
    let j = null; try { j = JSON.parse(r.stdout); } catch { /* judged by the exit code */ }
    const text = `${j?.result ?? r.stdout ?? ''}`, all = `${text}\n${r.stderr || ''}`;
    const limit = (r.status !== 0 || j?.is_error) && /limit (reached|exceeded)|hit your .*limit|usage limit/i.test(all);
    const login = (r.status !== 0 || j?.is_error) && /401|authenticat|invalid.*token|please run \/login/i.test(all);
    return { failed: (r.status !== 0 || j?.is_error === true) && j?.subtype !== 'error_max_turns', limit, login, text, usd: j?.total_cost_usd ?? null };
  };
  // Read twice before giving up: a session blocks this process for minutes, the kept-alive connection dies meanwhile, and the first request
  // afterwards fails. That left every work session in the ledger without its cost.
  const usageNow = async () => readUsage(await priv.usage().catch(() => priv.usage()).catch(() => null), now(), cfg);
  const book = async (stage, before, at, r) => {
    const after = await usageNow();
    ledger.push({ at, min: Math.round((now() - at) / 60e3), pass: state.pass || null, stage, usd: r.usd, windowId: before.window.resetsAt, windowIdAfter: after?.window.resetsAt, windowBefore: before.window.pct, windowAfter: after?.window.pct, weekBefore: before.week.pct, weekAfter: after?.week.pct });
    await priv.saveLedger(ledger);
  };
  const passes = () => existsSync(join(root, 'passes')) && readdirSync(join(root, 'passes')).filter((f) => /^\d\d-.*\.md$/.test(f)).sort()
    .map((f) => ({ id: f.slice(0, -3), gate: (/^Gate: (.+)$/m.exec(read(join(root, 'passes', f))) || [])[1]?.trim() }));

  async function commander(why, usage) {
    log('[brain] commander starts');
    // the commander holds the private token, so it only ever stands on the merged main branch, never on a session's work
    git(root, 'checkout', '-q', '-f', 'main'); git(root, 'reset', '-q', '--hard', 'origin/main'); git(root, 'clean', '-ffdxq', '-e', 'node_modules');
    const at = now();
    state.managerRuns = [...(state.managerRuns || []).filter((t) => at - t < 86400e3), at]; await save();
    const r = claude('commander', `${read(join(HERE, 'stages', 'commander.md'))}\n\nWhy you were woken: ${why}\n`, { PRIVATE_TOKEN: secrets[1], PRIVATE_REPO: env.PRIVATE_REPO, BRAIN_STATE: stateDir });
    await book('commander', usage, at, r);
    if (r.login) await loginLost();
    if (!r.failed) {
      state.mailCursor = Math.max(state.mailCursor || 0, ...(state.mail || []).map((m) => m.id)); state.mail = [];
      state.managerWeek = usage.week.resetsAt; state.managerWindow = usage.window.resetsAt; if (state.trouble) state.troubleTold = state.trouble;
      const p = usage.week.pct - (1 - (usage.week.resetsAt - now()) / (7 * 86400e3)) * cfg.maxWeekPct;
      state.offPaceTold = Math.abs(p) >= cfg.offPacePct ? Math.sign(p) : 0;
    }
    await save(); log(`[brain] commander ends ${r.failed ? 'failed' : 'ok'}`);
  }
  async function loginLost() {
    if (state.loginTold) return;
    state.loginTold = true; await save();
    await priv.say('dan', 'Monster game: the Claude login in the repo secrets was refused, so nothing can run. Make a new one and replace the secret CLAUDE_TOKEN (TURN-ON.cmd).');
  }

  /** One work session on the current pass. Returns false when the shift should stop. */
  async function work(usage) {
    const list = passes(), next = nextPass(list, state.done, readdirSync(join(root, 'passes', 'approved')).filter((f) => f !== 'README.md'));
    if (next.finished) { state.gate = null; state.trouble = 'every pass is done'; await save(); return false; }
    if (next.gate) {
      if (state.gate !== next.gate) { Object.assign(state, { gate: next.gate, pass: `gate-${next.gate}`, stage: 'harden', hardened: 0, idle: 0, failure: null }); await priv.say('dan', `Monster game: the ${next.gate} gate is built and waits for your eyes. Meanwhile I keep testing everything under it.`); }
      if (state.hardened >= cfg.maxHardenSessions || state.idle >= 2) { await save(); return false; }
    } else if (state.pass !== next.pass) Object.assign(state, { gate: null, pass: next.pass, stage: 'study', sessions: 0, rounds: 0, idle: 0, hardened: 0, failure: null, trouble: null, troubleTold: null });

    const orderFile = join(stateDir, 'order.json'), order = existsSync(orderFile) ? JSON.parse(read(orderFile)) : null;   // the commander sent a fixer or a tester first
    const id = state.pass, branch = `pass/${id}`, folder = `passes/log/${id}`, stage = order ? order.role : state.stage;
    git(root, 'checkout', '-q', '-f', 'main'); git(root, 'reset', '-q', '--hard', 'origin/main'); git(root, 'clean', '-fdq', '-e', 'node_modules');
    const there = run('git', ['-c', 'core.hooksPath=/dev/null', ...auth, 'fetch', '-q', 'origin', `${branch}:refs/remotes/origin/${branch}`], { cwd: root }).status === 0;
    git(root, 'checkout', '-q', '-B', branch, there ? `origin/${branch}` : 'origin/main');
    if (there && run('git', ['-c', 'core.hooksPath=/dev/null', 'merge', '-q', '--no-edit', 'origin/main'], { cwd: root }).status !== 0) { run('git', ['-c', 'core.hooksPath=/dev/null', 'merge', '--abort'], { cwd: root }); state.trouble = `${id}: main moved and does not merge into the pass`; await save(); return false; }
    if (existsSync(join(root, 'package-lock.json'))) lent('npm', ['ci', '--no-audit', '--no-fund'], { cwd: root, env: clean(), timeout: 15 * 60e3 });
    mkdirSync(join(root, folder), { recursive: true });
    const base = git(root, 'rev-parse', 'HEAD'), file = (n) => join(root, folder, n);
    const at0 = list.findIndex((p) => p.id === id), prev = at0 > 0 ? `passes/log/${list[at0 - 1].id}/handoff.md` : 'none, this is the first pass';
    const note = read(join(stateDir, 'manager-note.md'));
    const prompt = `${read(join(HERE, 'stages', `${stage}.md`))}\n\nStage: ${stage}. Pass folder: ${folder}. Previous handoff: ${prev}.\n${state.failure ? `\nFIRST: npm test is red.\n${state.failure}\n` : ''}${note ? `\nFrom the commander:\n${note}\n` : ''}\n${order ? `Your brief from the commander:\n${order.brief}\n\n` : ''}${state.gate ? `The gate waiting for the owner: ${state.gate}` : read(join(root, 'passes', `${id}.md`))}`;
    log(`[brain] ${id} ${stage} starts`);
    const at = now(), r = claude(stage, prompt);
    await book(stage, usage, at, r);
    if (r.login) { await loginLost(); return false; }
    state.loginTold = false;

    // Commit what is there. Files a session may not touch go back to what they were.
    git(root, 'add', '-A');
    const touched = git(root, 'diff', '--cached', '--name-only', base).split('\n').filter(Boolean);
    for (const f of forbidden(touched)) { if (run('git', ['cat-file', '-e', `${base}:${f}`], { cwd: root }).status === 0) git(root, 'checkout', '-q', base, '--', f); else git(root, 'rm', '-q', '-f', '--cached', f); }
    if (git(root, 'diff', '--cached', '--name-only')) git(root, 'commit', '-q', '-m', `${id}: ${stage}`);
    const found = leaks(git(root, 'log', '-p', '--no-color', '--format=%B', `${base}..HEAD`), secrets);
    // the check covers forbidden files inside the session's own commits as well, since those would be pushed with their history
    const hidden = forbidden(git(root, 'log', '--name-only', '--format=', `${base}..HEAD`).split('\n').filter(Boolean)).filter((f) => f.startsWith('assets/'));
    if (found.length || hidden.length) { git(root, 'reset', '-q', '--hard', base); state.trouble = `${id}: a session's work held ${[...found, ...(hidden.length ? ['creature files'] : [])].join(', ')}; it was thrown away before any push`; await save(); log(`[brain] ${id} ${stage} blocked by the leak guard`); return false; }
    if (r.failed) {
      if (git(root, 'rev-parse', 'HEAD') !== base) push(root, `${branch}:${branch}`);
      state.errors = r.limit ? 0 : (state.errors || 0) + 1;
      if (state.errors >= 3) { state.errors = 0; state.trouble = `${id}: three sessions in a row ended with errors`; await save(); return false; }
      await save(); log(`[brain] ${id} ${stage} ended ${r.limit ? 'at a usage limit' : 'with an error'}`); return !r.limit;
    }
    state.errors = 0;
    git(root, 'clean', '-fdq', '-e', 'node_modules');
    const facts = { tests: test() || (stage === 'critique' || stage === 'handoff' ? prove() : null), changed: git(root, 'rev-parse', 'HEAD') !== base, claimed: /^complete/i.test(read(file('status')).trim()), plan: existsSync(file('plan.md')), handoff: existsSync(file('handoff.md')), verdict: (/VERDICT: (PASS|FAIL)\s*$/.exec(r.text.trim()) || [])[1] };
    git(root, 'checkout', '-q', '--', '.'); git(root, 'clean', '-fdq', '-e', 'node_modules');
    if (note) rmSync(join(stateDir, 'manager-note.md'));
    if (order) { rmSync(orderFile); state.orders = [...(state.orders || []).slice(-5), { role: order.role, brief: order.brief.slice(0, 200), testsRed: !!facts.tests, changed: facts.changed, said: r.text.trim().slice(-600) }]; }
    if (stage === 'critique' && facts.verdict !== 'PASS' && existsSync(file('status'))) { git(root, 'rm', '-q', '-f', `${folder}/status`); git(root, 'commit', '-q', '-m', `${id}: reopened`); }
    state = order ? { ...state, failure: facts.tests } : advance(state, facts, cfg);
    push(root, `${branch}:${branch}`);
    if (state.merge) {
      delete state.merge; fetchMain();
      git(root, 'checkout', '-q', '-B', 'main', 'origin/main'); git(root, 'merge', '-q', '--no-ff', branch, '-m', `Pass ${id}`);
      const red = test(); git(root, 'checkout', '-q', '--', '.'); git(root, 'clean', '-fdq', '-e', 'node_modules');
      if (red) { git(root, 'reset', '-q', '--hard', 'origin/main'); Object.assign(state, { stage: 'rework', failure: red, sessions: 0, idle: 0 }); }
      else { push(root, 'main:main'); state.done = [...state.done, id]; state.pass = null; log(`[brain] ${id} merged`); }
    } else if (!order && stage === 'harden' && !facts.tests && facts.changed) {
      fetchMain(); git(root, 'checkout', '-q', '-B', 'main', 'origin/main'); git(root, 'merge', '-q', '--no-ff', branch, '-m', `Hardening before ${state.gate}`); push(root, 'main:main');
    }
    await save(); log(`[brain] ${id} ${stage} ends, next ${state.pass ? state.stage : 'pass'}`);
    return true;
  }

  /** The story lane: its own runner beside the pass line, on the capacity the other project leaves free. Only the hard caps hold it back.
   *  It works on the `story` branch and can only change story/, so it never collides with the pass; the finished set goes to main once. */
  async function storyLane() {
    let errors = 0;
    const force = env.BRAIN_FORCE === '1';   // the owner's order: one step now, whatever the 5-hour window says; the weekly cap still holds
    const g = (...a) => run('git', ['-c', 'core.hooksPath=/dev/null', ...auth, ...a], { cwd: root });
    // the pass line runs beside this lane, so what is merged is read afresh from the published state; unreadable counts as nothing merged
    const doneNow = () => { try { g('fetch', '-q', 'origin', '+brain-state:refs/remotes/origin/brain-state'); return JSON.parse(g('show', 'origin/brain-state:state.json').stdout).done || []; } catch { return []; } };
    while (true) {
      fetchMain();
      const power = git(root, 'show', 'origin/main:brain/switch');
      if (!/^on$/.test(power)) { log('[brain] story: switched off'); return 'off'; }
      const there = g('fetch', '-q', 'origin', '+story:refs/remotes/origin/story').status === 0;
      git(root, 'checkout', '-q', '-f', '-B', 'story', there ? 'origin/story' : 'origin/main'); git(root, 'clean', '-fdq', '-e', 'node_modules');
      git(root, 'checkout', '-q', 'origin/main', '--', 'story/BRIEF.md');   // the owner's brief is always main's, also for a track already begun
      const step = nextStory(root);
      if (!step) break;
      const t = now();
      if (t - started >= cfg.shiftMin * 60e3) return 'again';
      // the owner's order, engine first: no story step until that pass is merged, or the hold runs out. A forced step still goes.
      const hold = cfg.storyHold;
      if (!force && hold && t < Date.parse(hold.until) && existsSync(join(root, 'passes', `${hold.pass}.md`)) && !doneNow().includes(hold.pass)) { log('[brain] story waiting: engine first'); await sleep(cfg.tickMin * 60e3); continue; }
      const usage = await usageNow();
      const may = mayStart({ usage, ledger: await priv.ledger(), now: t, cfg });
      if (!may.ok && !(force && may.why === 'window-cap')) { log(`[brain] story waiting: ${may.why}`); await sleep(cfg.tickMin * 60e3); continue; }
      const base = git(root, 'rev-parse', 'HEAD');
      log(`[brain] ${step.stage} ${step.n || ''} starts`);
      const at = now(), r = claude(step.stage, `${read(join(HERE, 'stages', `${step.stage}.md`))}\nStage: ${step.stage}. Story number: ${step.n || 'all'}. Output file: ${step.out}\n`);
      ledger = await priv.ledger(); await book(step.stage, usage, at, r).catch(() => log('[brain] story session not booked'));
      if (r.login) return 'login';
      // whatever the session committed or touched, only story/ survives, and never the owner's brief
      git(root, 'reset', '-q', base); git(root, 'add', '-A', '--', 'story'); git(root, 'reset', '-q', '--', 'story/BRIEF.md'); git(root, 'checkout', '-q', '--', '.'); git(root, 'clean', '-fdq', '-e', 'node_modules');
      const wrote = !!git(root, 'diff', '--cached', '--name-only');
      if (leaks(git(root, 'diff', '--cached'), secrets).length) { git(root, 'reset', '-q', '--hard', base); log('[brain] story blocked by the leak guard'); return 'stuck'; }
      const done = finished(root, step);
      if (wrote) { git(root, 'commit', '-q', '-m', `Story: ${step.stage} ${step.n || ''}`.trim()); push(root, 'story:story'); }
      log(`[brain] ${step.stage} ${done ? 'done' : 'not finished'}`);
      if (force) return 'forced';
      if (r.limit) { await sleep(cfg.tickMin * 60e3); continue; }
      errors = done || (wrote && !r.failed) ? 0 : errors + 1;
      if (errors >= 3) { await priv.say('dan', 'Monster game: the story track failed three times in a row and stopped. The game work goes on.'); return 'stuck'; }
    }
    git(root, 'checkout', '-q', '-f', '-B', 'main', 'origin/main'); git(root, 'checkout', '-q', 'story', '--', 'story'); git(root, 'checkout', '-q', 'origin/main', '--', 'story/BRIEF.md');
    if (git(root, 'status', '--porcelain', '--', 'story')) { git(root, 'commit', '-q', '-m', 'Story: five finished stories'); push(root, 'main:main'); await priv.say('dan', 'Monster game: all five stories are written, argued over and finished. Start at story/README.md in the repository.'); }
    return 'done';
  }
  if (env.BRAIN_LANE === 'story') return storyLane();

  let worked = false;
  while (true) {
    fetchMain();
    if (git(root, 'show', 'origin/main:brain/switch') !== 'on') { log('[brain] switched off'); return 'off'; }
    const t = now(), limit = (worked ? cfg.shiftMin : cfg.idleShiftMin) * 60e3;
    if (t - started >= limit) return 'again';
    ledger ??= await priv.ledger();
    const usage = await usageNow();
    try { state.mail = await priv.mail(state.mailCursor, t); } catch { state.mail ||= []; }
    if (!state.mailCursor && !state.mail.length) state.mailCursor = 1;
    // With no usage reading nothing may run, not even the commander, so the owner's mail would sit unanswered. Say so without a session, once per message.
    const asked = !usage && state.mail.filter((m) => field(m.body, 'from').toLowerCase() === 'dan' && m.id > (state.pausedTold || 0)).pop();
    if (asked) { await priv.say('dan', 'Monster game is paused: the shared usage reading is unavailable (usually an expired Claude login), so no session can start. Your message is kept and will be answered when the reading is back.', asked.id); state.pausedTold = asked.id; await save(); }
    const why = managerDue({ mail: state.mail, usage, state, now: t, cfg });
    if (why) { await commander(why, usage); worked = true; continue; }
    const may = mayStart({ usage, ledger, now: t, cfg });
    const stuck = state.trouble && state.troubleTold === state.trouble && !existsSync(join(stateDir, 'manager-note.md')) && !existsSync(join(stateDir, 'order.json'));
    if (may.ok && !stuck) { if (state.trouble && !stuck && state.troubleTold === state.trouble) { state.trouble = null; state.troubleTold = null; } if (await work(usage)) { worked = true; continue; } worked = true; }
    else log(`[brain] waiting: ${stuck ? 'needs a decision' : may.why}`);
    await save();
    if (worked && t - started >= cfg.idleShiftMin * 60e3) return 'again';
    await sleep(cfg.tickMin * 60e3);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = (process.env.PRIVATE_TOKEN || '').trim(), repo = await discover(token).catch(() => null);
  if (!repo) { console.log('[brain] the private side cannot be found'); process.exit(0); }
  process.env.PRIVATE_REPO = repo;
  const priv = open({ token, repo });
  shift({ root: process.cwd(), stateDir: process.env.STATE_DIR, priv })
    .then((r) => { writeFileSync(process.env.GITHUB_OUTPUT || '/dev/null', `result=${r}\n`, { flag: 'a' }); console.log(`[brain] shift over: ${r}`); })
    .catch(async (e) => {   // the public log gets the kind of failure only; the detail goes to the private side
      console.log('[brain] shift failed'); writeFileSync(process.env.GITHUB_OUTPUT || '/dev/null', 'result=failed\n', { flag: 'a' });
      await priv.say('log', `monster brain shift failed: ${String(e.message).slice(0, 200)}`).catch(() => {});
    });
}
