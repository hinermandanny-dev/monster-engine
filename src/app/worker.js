// The worker's whole program: the executor over the job registry. The build embeds it in the page as text.
import { createExecutor } from '../core/jobs/executor.js';
import { JOBS } from './jobs.js';

// A MessageChannel, not a timer: timers are slowed to 4 ms or more.
const channel = new MessageChannel(), deferred = [];
channel.port1.onmessage = () => deferred.shift()();
const executor = createExecutor({
  kinds: JOBS,
  post: (message, transfer) => postMessage(message, transfer),
  defer: (fn) => { deferred.push(fn); channel.port2.postMessage(0); },
  now: () => performance.now(),
});
onmessage = (e) => executor.receive(e.data);
