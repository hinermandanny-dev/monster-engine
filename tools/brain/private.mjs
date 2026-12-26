// The private side: shared usage, mail between the two project managers, our ledger and the signed split. All of it lives in the
// sister project's private repository, because this repository and its logs are public. Never print what these return.
import { ours } from './core.mjs';
const API = 'https://api.github.com';
/** The private repository is not named here: it is the one private repository the token reaches that publishes the shared usage. */
export async function discover(token, fetchFn = fetch) {
  const get = (p) => fetchFn(API + p, { signal: AbortSignal.timeout(30e3), headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } });
  const r = await get('/user/repos?per_page=100&visibility=private'); if (!r.ok) throw new Error(`listing answered ${r.status}`);
  for (const x of await r.json()) if ((await get(`/repos/${x.full_name}/contents/usage.json?ref=usage-data`)).ok) return x.full_name;
  throw new Error('no private repository with shared usage');
}
export function open({ token, repo, fetchFn = fetch, branch = 'monster-engine' }) {
  const call = async (method, path, body, raw) => {
    const send = () => fetchFn(API + path, { method, signal: AbortSignal.timeout(30e3), body: body ? JSON.stringify(body) : undefined,
      headers: { authorization: `Bearer ${token}`, accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', 'content-type': 'application/json' } });
    // a session or a test run blocks this process for minutes, the kept-alive connection dies meanwhile, and the next request fails once
    const r = await send().catch(send);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`private ${method} answered ${r.status}`);
    return raw ? r.text() : r.status === 204 ? {} : r.json();
  };
  const R = `/repos/${repo}`;
  const read = async (path, ref) => { const t = await call('GET', `${R}/contents/${path}?ref=${ref}`, null, true); try { return t == null ? null : JSON.parse(t); } catch { return null; } };
  const ensureBranch = async () => {
    if (await call('GET', `${R}/git/ref/heads/${branch}`)) return;
    // an empty root commit: this branch shares nothing with the sister project's code
    const tree = await call('POST', `${R}/git/trees`, { tree: [{ path: 'README.md', mode: '100644', type: 'blob', content: 'Private data of the monster-engine brain: usage ledger and the split agreed by the two project managers.\n' }] });
    const c = await call('POST', `${R}/git/commits`, { message: 'monster-engine private data', tree: tree.sha, parents: [] });
    await call('POST', `${R}/git/refs`, { ref: `refs/heads/${branch}`, sha: c.sha });
  };
  const write = async (path, value) => {
    await ensureBranch();
    const old = await call('GET', `${R}/contents/${path}?ref=${branch}`);
    await call('PUT', `${R}/contents/${path}`, { message: `monster-engine: ${path}`, branch, sha: old?.sha, content: Buffer.from(JSON.stringify(value, null, 1)).toString('base64') });
  };
  // newest first: [the open bus, the one before it]. The bus is rotated, and mail sent just before a rotation stays on the closed one.
  const buses = async () => { const l = await call('GET', `${R}/issues?labels=bus&state=all&sort=created&direction=desc&per_page=2`); if (!l?.some((i) => i.state !== 'closed')) throw new Error('no open bus'); return l; };
  const bus = async () => (await buses()).find((i) => i.state !== 'closed').number;
  return {
    usage: () => read('usage.json', 'usage-data'),
    sisterHistory: () => read('home/history.json', 'usage-data'),
    variable: async (n) => (await call('GET', `${R}/actions/variables/${n}`))?.value ?? null,
    openIssues: async () => (await call('GET', `/search/issues?q=${encodeURIComponent(`repo:${repo} is:issue is:open`)}&per_page=1`))?.total_count ?? null,
    ledger: async () => (await read('ledger.json', branch)) || [],
    saveLedger: (l) => write('ledger.json', l.slice(-400)),
    agreement: () => read('agreement.json', branch),
    saveAgreement: (a) => write('agreement.json', a),
    state: () => read('state.json', branch),
    saveState: (s) => write('state.json', s),
    /** Mail to us after the cursor, across bus rotations (a comment id only ever grows). */
    mail: async (cursor, now) => {
      const since = new Date(cursor ? now - 3 * 86400e3 : now - 3600e3).toISOString();
      const out = [];
      for (const { number } of (await buses()).reverse()) for (let page = 1; page <= 5; page++) {
        const l = await call('GET', `${R}/issues/${number}/comments?since=${since}&per_page=100&page=${page}`);
        out.push(...(l || [])); if (!l || l.length < 100) break;
      }
      return out.filter((c) => c.id > (cursor || 0) && ours(c.body)).map((c) => ({ id: c.id, at: c.created_at, body: c.body }));
    },
    say: async (to, text, re) => call('POST', `${R}/issues/${await bus()}/comments`, { body: `to: ${to}\nfrom: monster\n${re ? `re: ${re}\n` : ''}\n${text}` }),
  };
}
