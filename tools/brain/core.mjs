// The brain's decisions, as pure functions: no network, no disk, no clock of their own. tests/brain.test.mjs proves each one can fail.
const MIN = 60e3;
export const field = (body, k) => ((String(body).match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '').trim();
export const mailText = (body) => String(body).replace(/^(to|from|re|reply|type):.*\n?/gm, '').trim();

/** The shared plan's live numbers, or null when they are missing, failed or old. Null always means "do not start". */
export function readUsage(raw, now, cfg) {
  const a = raw?.accounts && Object.values(raw.accounts).find((x) => x?.ok && x.week && x.window);
  const at = a && Date.parse(a.readAt || raw.at);
  if (!a || !(now - at <= cfg.staleUsageMin * MIN)) return null;
  const live = (x) => ({ pct: Date.parse(x.resets_at) <= now ? 0 : x.pct, resetsAt: Date.parse(x.resets_at) });
  return { at, week: live(a.week), window: live(a.window) };
}

/** What one of our sessions costs in window percent: the median of recent ones that had a clean before and after. */
export function sessionCost(ledger, cfg) {
  const d = ledger.filter((x) => x.stage !== 'commander' && x.windowId && x.windowId === x.windowIdAfter && x.windowAfter > x.windowBefore)
    .slice(-9).map((x) => x.windowAfter - x.windowBefore).sort((a, b) => a - b);
  return d.length >= 3 ? d[d.length >> 1] : cfg.sessionGuessPct;
}

/** The split the two managers signed: so many sessions until it ends, at most so many in one 5-hour window.
 *  Anything unsigned, malformed or out of date falls back to the default half share of the current usage week. */
export function activeAgreement(a, usage, now, cfg) {
  const m = a?.monster, whole = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
  if (a && Array.isArray(a.signed) && a.signed.includes('monster') && a.signed.includes('sister') && whole(m?.sessions, 200) && whole(m?.perWindow, 12) && a.at <= now && Date.parse(a.until) > now) {
    return { sessions: m.sessions, perWindow: m.perWindow, from: a.at, until: Date.parse(a.until), agreed: true, note: a.note || '' };
  }
  const until = usage ? usage.week.resetsAt : now;
  return { sessions: cfg.defaultSessionsPerWeek, perWindow: cfg.defaultSessionsPerWindow, from: until - 7 * 24 * 60 * MIN, until, agreed: false, note: 'default half share' };
}

/** May a session start now? The caps come first and nothing overrides them. */
export function mayStart({ usage, ledger, agreement, now, cfg }) {
  if (!usage) return { ok: false, why: 'usage-unknown', until: now + cfg.tickMin * MIN };
  if (usage.week.pct >= cfg.maxWeekPct) return { ok: false, why: 'week-cap', until: usage.week.resetsAt };
  if (usage.window.pct + sessionCost(ledger, cfg) > cfg.maxWindowPct) return { ok: false, why: 'window-cap', until: usage.window.resetsAt };
  const ours = ledger.filter((x) => x.stage !== 'commander' && !x.stage?.startsWith('story-'));
  const used = ours.filter((x) => x.at >= agreement.from).length;
  if (used >= agreement.sessions) return { ok: false, why: 'share-used', until: agreement.until };
  const windowStart = usage.window.resetsAt > now ? usage.window.resetsAt - 300 * MIN : now;
  if (ours.filter((x) => x.at >= windowStart).length >= agreement.perWindow) return { ok: false, why: 'window-share-used', until: usage.window.resetsAt };
  return { ok: true, used, of: agreement.sessions };
}

/** Points ahead (+) or behind (-) a straight line from 0 to the weekly cap. */
export function pace(usage, now, cfg) {
  if (!usage || usage.week.resetsAt <= now) return 0;
  const gone = 1 - (usage.week.resetsAt - now) / (7 * 24 * 60 * MIN);
  return usage.week.pct - gone * cfg.maxWeekPct;
}

/** Does our commander need to wake? Real changes only: mail, a new week, a new 5-hour window, an ended deal, trouble, or drift. */
export function managerDue({ mail, usage, state, agreement, now, cfg }) {
  const runs = (state.managerRuns || []).filter((t) => now - t < 24 * 60 * MIN);
  if (!usage || usage.week.pct >= cfg.maxWeekPct || usage.window.pct >= cfg.maxWindowPct) return null;
  if (runs.length >= cfg.managerMaxPerDay) return null;
  if (mail.length) return `mail: ${mail.length} message(s) waiting`;
  if (state.trouble && state.troubleTold !== state.trouble) return `trouble: ${state.trouble}`;
  if (state.managerWeek !== usage.week.resetsAt) return 'a new usage week: agree the split with the commander';
  if (usage.window.resetsAt > now && state.managerWindow !== usage.window.resetsAt) return 'a new 5-hour window: check in with the commander and agree who uses it';
  if (runs.length && now - Math.max(...runs) < cfg.managerGapMin * MIN) return null;
  if (state.hadAgreement && !agreement.agreed) return 'the agreement ended: agree a new one';
  const p = pace(usage, now, cfg);
  const off = Math.abs(p) >= cfg.offPacePct ? Math.sign(p) : 0;
  if (off && state.offPaceTold !== off) return `usage is ${Math.abs(Math.round(p))} points ${off > 0 ? 'ahead of' : 'behind'} an even week`;
  return null;
}

/** What follows a session. `r`: {tests, changed, claimed, plan, verdict, handoff}. Red tests can never lead to a merge. */
export function advance(s, r, cfg) {
  const n = { ...s, failure: r.tests || null };
  const calm = r.changed ? 0 : (s.idle || 0) + 1;
  if (s.stage === 'study') return r.plan ? { ...n, stage: 'build', idle: 0 } : calm >= 3 ? { ...n, idle: 0, trouble: `${s.pass}: no plan was written` } : { ...n, idle: calm };
  if (s.stage === 'build' || s.stage === 'rework') {
    const sessions = (s.sessions || 0) + 1, spent = sessions >= cfg.maxBuildSessions;
    if (!r.tests && (r.claimed || spent || calm >= 2)) return { ...n, stage: 'critique', sessions: 0, idle: 0 };
    if (r.tests && (spent || calm >= 3)) return { ...n, sessions: 0, idle: 0, trouble: `${s.pass}: tests stay red after ${sessions} sessions` };
    return { ...n, sessions, idle: calm };
  }
  if (s.stage === 'critique') {
    if (r.verdict === 'PASS' && !r.tests) return { ...n, stage: 'handoff', rounds: 0, idle: 0 };
    const rounds = (s.rounds || 0) + 1;
    return { ...n, stage: 'rework', sessions: 0, idle: 0, rounds, ...(rounds % cfg.maxReviewRounds === 0 ? { trouble: `${s.pass}: the critic has refused it ${rounds} times` } : {}) };
  }
  if (s.stage === 'handoff') {
    if (r.tests) return { ...n, stage: 'rework', sessions: 0, idle: 0 };
    return r.handoff ? { ...n, merge: true } : calm >= 3 ? { ...n, idle: 0, trouble: `${s.pass}: no handoff was written` } : { ...n, idle: calm };
  }
  if (s.stage === 'harden') return { ...n, hardened: (s.hardened || 0) + 1, idle: calm };
  throw new Error(`unknown stage ${s.stage}`);
}

/** The next pass, or the gate that holds it. */
export function nextPass(list, done, approved) {
  for (const p of list) {
    if (!done.includes(p.id)) return { pass: p.id };
    if (p.gate && !approved.includes(p.gate)) return { gate: p.gate };
  }
  return { finished: true };
}

/** Text that must never reach the public repository. Returns what kind was found, never the text. */
export function leaks(text, secrets = []) {
  const out = [];
  for (const [i, s] of secrets.entries()) if (s && s.length > 8 && (text.includes(s) || text.includes(Buffer.from(s).toString('base64').slice(0, 40)))) out.push(`secret ${i}`);
  if (/sk-ant-[a-z0-9]|gh[pousr]_[A-Za-z0-9]{20}|github_pat_[A-Za-z0-9]/.test(text)) out.push('token');
  if (/[\w.+-]+@(gmail|outlook|yahoo|icloud)\.com/i.test(text)) out.push('email');
  return out;
}
/** Files a session may not add: supplied creature files, and the machinery that judges it. */
/** Mail for us: both names of our commander. */
export const ours = (body) => ['monster', 'monster-commander'].includes(field(body, 'to').toLowerCase());
export const forbidden = (files) => files.filter((f) => (/^assets\/creatures\//.test(f) && !/\/README\.md$/.test(f)) || /^(\.github|tools\/brain|brain|\.claude)\//.test(f) || /(^|\/)(\.mcp\.json|\.gitmodules)$/.test(f));
