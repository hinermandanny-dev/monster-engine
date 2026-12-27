// Our commander's hands. Usage and mail go to a private channel; nothing here is echoed to the public log.
//   node tools/brain/pm.mjs look                              everything needed to decide, in one call
//   node tools/brain/pm.mjs say <commander|dan> "<text>"      write to the sister project's manager, or page the owner
//   node tools/brain/pm.mjs reply <mail id> "<text>"          answer a message
//   node tools/brain/pm.mjs order <fixer|tester> "<brief>"    send one of them before the pass goes on
//   node tools/brain/pm.mjs selftest                          can the private side be read and written? prints yes or no only
//   node tools/brain/pm.mjs note "<text>"                     guidance the next work session will read
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { open, discover } from './private.mjs';
import { readUsage, mayStart, sessionCost, pace, mailText, field, leaks } from './core.mjs';
const cfg = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const priv = open({ token: process.env.PRIVATE_TOKEN, repo: process.env.PRIVATE_REPO || await discover(process.env.PRIVATE_TOKEN) });
const DIR = process.env.BRAIN_STATE; const [cmd, a, b, c, d] = process.argv.slice(2); const now = Date.now();
const state = () => JSON.parse(readFileSync(join(DIR, 'state.json'), 'utf8'));
const time = (t) => new Date(t).toISOString().slice(0, 16) + 'Z';
if (cmd === 'look') {
  const [raw, ledger, hist, workers, backlog] = await Promise.all([priv.usage(), priv.ledger(), priv.sisterHistory(), priv.variable('FILL_WORKERS_PRO'), priv.openIssues().catch(() => null)]);
  const s = state(), u = readUsage(raw, now, cfg), week = ledger.filter((x) => u && x.at > u.week.resetsAt - 7 * 86400e3);
  console.log(JSON.stringify({
    now: time(now),
    usage: u && { week: `${u.week.pct}% of a ${cfg.maxWeekPct}% cap, resets ${time(u.week.resetsAt)}`, window: `${u.window.pct}% of a ${cfg.maxWindowPct}% cap, resets ${time(u.window.resetsAt)}`, againstEvenPace: `${Math.round(pace(u, now, cfg))} points` },
    ourSessions: { thisWeek: week.length, medianWindowPctEach: sessionCost(ledger, cfg), last: ledger.slice(-6) },
    canStartNow: mayStart({ usage: u, ledger, now, cfg }),
    ourWork: { pass: s.pass, stage: s.stage, sessions: s.sessions, rounds: s.rounds, done: s.done, gate: s.gate, trouble: s.trouble, testsRed: !!s.failure },
    sister: { workersAllowed: workers, openIssues: backlog, recentUsageSamples: (hist?.pace || []).slice(-12) },
    mail: (s.mail || []).map((m) => ({ id: m.id, at: m.at, from: field(m.body, 'from'), answers: field(m.body, 're') || undefined, text: mailText(m.body) })),
    fixerAndTesterReports: s.orders || [],
  }, null, 1));
} else if (cmd === 'say' || cmd === 'reply') {
  if (!b) throw new Error('nothing to say');
  const m = cmd === 'reply' && (state().mail || []).find((x) => String(x.id) === a);
  if (cmd === 'reply' && !m) throw new Error(`no such mail ${a}`);
  const to = m ? field(m.body, 'from') : a;
  if (!m && !['commander', 'dan'].includes(to)) throw new Error('only commander or dan');
  if (leaks(b).length) throw new Error('that text holds a secret');
  await priv.say(to, b, m ? m.id : null); console.log('sent');
} else if (cmd === 'note') {
  if (!a || leaks(a).length) throw new Error('empty, or holds a secret');
  writeFileSync(join(DIR, 'manager-note.md'), a.slice(0, 3000) + '\n'); console.log('left for the next session');
} else if (cmd === 'order') {
  if (!['fixer', 'tester'].includes(a) || !b || leaks(b).length) throw new Error('order <fixer|tester> "<brief>"');
  writeFileSync(join(DIR, 'order.json'), JSON.stringify({ role: a, brief: b.slice(0, 4000) })); console.log(`${a} goes next`);
} else if (cmd === 'selftest') {
  const ok = async (n, f) => { let r = 'no'; try { r = (await f()) ? 'yes' : 'no'; } catch { /* the reason stays private */ } console.log(`[brain] ${n}: ${r}`); };
  await ok('usage is readable and fresh', async () => readUsage(await priv.usage(), now, cfg));
  await ok('mail is readable', async () => Array.isArray(await priv.mail(1, now)));
  await ok('ledger is writable', async () => { const l = await priv.ledger(); await priv.saveLedger(l); return Array.isArray(await priv.ledger()); });
} else { console.log(existsSync(DIR || '') ? 'look | say | reply | order | note' : 'no state'); process.exit(2); }
