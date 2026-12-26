import { createExecutor } from '../../src/core/jobs/executor.js';
import { KINDS } from './kinds.js';

const channel = new MessageChannel(), deferred = [];
channel.port1.onmessage = () => deferred.shift()();
const executor = createExecutor({
  kinds: KINDS,
  post: (message, transfer) => postMessage(message, transfer),
  defer: (fn) => { deferred.push(fn); channel.port2.postMessage(0); },
  now: () => performance.now(),
});
onmessage = (e) => executor.receive(e.data);
