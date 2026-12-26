// One behaviour suite for jobs, run inline in Node and on real workers and inline in the browsers. It returns what happened;
// jobs.test says what should have.
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
// For a job to be under way. Nothing outside its thread can see that it is, and a loaded machine is slow to get there.
const SETTLE_MS = 300;
// How a job ended, as data.
const end = (job) => job.promise.then((result) => ({ result }), (e) => ({ code: e.code, message: e.message, stack: e.stack }));
const code = async (job) => { const r = await end(job); return r.code ?? `resolved ${r.result}`; };

// jobs: a scheduler with one worker (or inline), already being pumped if it needs it.
export async function suite(jobs) {
  const run = (kind, payload, options) => jobs.run(kind, payload, options);
  const get = (kind, payload, options) => run(kind, payload, options).promise;
  const out = {};
  await get('reset');
  out.echo = await get('echo', { a: [1, 2], b: 'c', d: new Map([[1, 2]]).get(1) });
  out.later = await get('later', 1);
  out.generator = await get('count', 40);

  // Priority: the first is sent at once; the others wait, and run by priority, then by order of asking.
  const order = ['first', 'low', 'high', 'mid', 'high2', 'raised'].map((name) => run('note', name,
    { priority: { first: 0, low: 1, high: 9, mid: 5, high2: 9, raised: 0 }[name] }));
  order[5].setPriority(7);
  await Promise.all(order.map((j) => j.promise));
  out.order = await get('noted');

  const failed = await end(run('fail'));
  out.threw = [failed.code, failed.message];
  out.stack = /kinds|fail/.test(failed.stack);
  out.threwText = (await end(run('failText'))).message;
  out.rejected = (await end(run('failLater'))).message;
  out.unknown = await code(run('toString'));
  out.badPayload = await code(run('echo', () => {}));
  out.badResult = await code(run('uncloneable'));
  out.afterErrors = await get('echo', 'still working');

  // Transfer: the buffer leaves the side that gives it.
  const moved = new Uint8Array([1, 2, 3, 4]).buffer, copied = new Uint8Array([5, 6]).buffer;
  out.movedSum = await get('sum', moved, { transfer: [moved] });
  out.copiedSum = await get('sum', copied);
  out.callerLengths = [moved.byteLength, copied.byteLength];
  const given = await get('give', 8);
  out.given = [given.byteLength, new Uint8Array(given)[7], await get('keptLength')];

  // Cancel: queued, running between slices, running to the end, and by signal.
  await get('reset');
  const endless = run('endless'), queued = run('note', 'cancelled while queued');
  queued.cancel();
  out.queued = await code(queued);
  await wait(SETTLE_MS);
  endless.cancel();
  out.endless = await code(endless);
  out.stopped = await get('finished');   // only answered if the endless job let go of the worker
  out.neverRan = await get('noted');

  const late = run('later', 10);
  late.cancel();
  late.cancel();
  out.lateResult = await code(late);
  const aborted = new AbortController();
  aborted.abort();
  out.abortedBefore = await code(run('note', 'aborted before', { signal: aborted.signal }));
  const abort = new AbortController(), holding = run('endless'), waiting = run('note', 'aborted while queued', { signal: abort.signal });
  await wait(SETTLE_MS);   // the worker may still be busy with a cancelled job
  abort.abort();
  out.abortedQueued = await code(waiting);
  holding.cancel();
  await code(holding);
  const running = new AbortController(), aimed = run('endless', null, { signal: running.signal });
  await wait(SETTLE_MS);
  running.abort();
  out.abortedRunning = await code(aimed);
  out.end = [await get('noted'), await get('finished'), jobs.status().queued, jobs.status().running];
  return out;
}

// What needs a thread of its own: a crash, and a job that never yields.
export async function threadSuite(jobs) {
  const out = {};
  const crash = jobs.run('crash'), behind = jobs.run('echo', 'behind the crash');
  const crashed = await end(crash);
  out.crash = [crashed.code, /made to crash/.test(crashed.message)];
  out.behind = await behind.promise;
  out.respawns = jobs.status().respawns;
  const spin = jobs.run('spin'), next = jobs.run('echo', 'after the spin');
  await wait(100);
  spin.cancel({ hard: true });
  out.hard = await code(spin);
  out.next = await next.promise;
  out.after = [jobs.status().mode, jobs.status().workers, jobs.status().respawns];
  // A worker that closes itself raises no event anywhere: only the time limit ends the job.
  const gone = jobs.run('vanish', null, { timeLimit: 1500 }), then = jobs.run('echo', 'after the silence');
  out.silent = await Promise.race([code(gone), wait(8000).then(() => 'still waiting')]);
  out.then = await then.promise;
  // Long and never yielding, but inside its limit: left alone.
  out.busy = await code(jobs.run('busy', 1500));
  out.respawns2 = jobs.status().respawns;
  return out;
}
