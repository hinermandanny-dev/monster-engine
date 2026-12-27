// Device and context loss (plan.md section 12): ready -> lost -> restoring -> ready, or dead. Whatever a backend holds dies
// with its device, so a loss throws the whole backend away and recovery opens a new one: no cache in either backend has to
// know of loss. Between the two the rhi talks to a stand-in that takes every call and does nothing.
import { RhiError } from './types.js';

export const RETRY_MS = [0, 250, 1000, 4000];
// How long WebGL2 is given to hand its context back before the canvas is replaced.
export const RESTORE_WAIT_MS = 4000;
// More losses than this within the window and the graphics are given up: the page has to be loaded again.
export const LOSS_LIMIT = Object.freeze({ count: 3, window: 60_000 });

const nothing = () => {};
const gone = (label) => Promise.reject(new RhiError('lost', 'the read failed: the graphics device is lost', label));
const RECORDS = ['begin', 'beginPass', 'beginComputePass', 'setPipeline', 'setBindGroup', 'setVertexBuffer', 'setIndexBuffer',
  'setViewport', 'setScissorRect', 'setBlendConstant', 'setStencilReference', 'draw', 'drawIndexed', 'drawIndirect',
  'drawIndexedIndirect', 'dispatchWorkgroups', 'dispatchWorkgroupsIndirect', 'endPass', 'copyBufferToBuffer',
  'copyBufferToTexture', 'copyTextureToBuffer', 'copyTextureToTexture', 'finish'];
// An encoder that records nothing.
export const NO_ENCODER = Object.freeze(Object.fromEntries(RECORDS.map((name) => [name, nothing])));

// The backend while there is none. What describes the lost one stays, for the report and for what is created meanwhile.
export function lostDevice({ name, info, features, limits, supported, caps, screen }) {
  return { name, info, features, limits, supported, caps, screen, drain: nothing, drainErrors: async () => {},
    create: () => null, destroy: nothing, createView: () => null, writeBuffer: nothing, writeTexture: nothing, beginFrame: nothing,
    createEncoder: () => NO_ENCODER, submit: nothing, surfaceTexture: () => null,
    readTexture: gone, readBuffer: (label) => gone(label), readCanvas: (label) => gone(label),
    // Pipelines asked for now are built with the others, when there is a device again.
    compile: null,
    checked: () => Promise.resolve(), isLost: () => true, lose: nothing, restored: null, abandon: nothing, detach: nothing, dispose: nothing };
}

// host: { timers, now, diag, limit, restoreWait, disposed(), current() -> device, open(onLost) -> Promise<device>,
// lacks(device) -> what the first device had and this one has not,
// dropped(standIn): everything made on the device is gone and the stand-in is in place, adopt(device): the new backend is in place,
// remake() -> Promise: every resource made again and its pipelines built, refill() -> Promise: its contents written again;
// each fails where the device stops answering, and discard() then gives back what was made on it,
// replaceCanvas() -> boolean, ready(), lost(info), dead(reason) }.
export function createRecovery(host) {
  const { timers, now, diag } = host;
  const losses = [];
  let state = 'ready', generation = 0, ticket = 0, refilling = false;
  // Resolves at the next change of state, and is then another one.
  let changed, announce;
  const arm = () => { changed = new Promise((done) => { announce = done; }); };
  arm();
  function to(next) {
    state = next;
    const tell = announce;
    arm();
    tell();
  }
  const delay = (ms) => new Promise((done) => timers.setTimeout(done, ms));
  // A generation that is no longer the current one has nothing more to do.
  const stale = (mine) => mine !== generation || host.disposed();

  // What a backend is given to call when its device goes. A backend that was thrown away is not listened to.
  function listener() {
    const mine = ++ticket;
    return (info) => { if (mine === ticket) lose(info); };
  }

  function die(reason) {
    ticket++;
    diag.error('dead', `the graphics are given up: ${reason}. Load the page again`, '');
    to('dead');
    host.dead(reason);
  }

  function lose({ reason = 'unknown', message = '' } = {}) {
    if (host.disposed() || state === 'lost' || state === 'dead') return;
    const at = now();
    losses.push({ at, reason, message, during: state });
    diag.warn('lost', `the graphics device was lost (${reason})${message && `: ${message}`}`);
    const mine = ++generation, old = host.current();
    refilling = false;
    ticket++;
    // The stand-in is in place before anyone is told.
    host.dropped(lostDevice(old));
    old.abandon();
    to('lost');
    host.lost({ reason, message });
    const recent = losses.filter((l) => at - l.at < host.limit.window).length;
    if (recent > host.limit.count) die(`lost ${recent} times in ${Math.round(host.limit.window / 1000)} s`);
    else recover(mine, old).catch((e) => { if (!stale(mine)) die(`recovery failed: ${e.message}`); });
  }

  // A device that opened and then failed to answer: given up, and the try counted like any other.
  function giveUp(device, why) {
    diag.warn('lost', `no device yet: ${why}`);
    ticket++;
    host.discard();
    host.dropped(lostDevice(device));
    device.abandon();
    device.detach();
    device.dispose();
    to('lost');
  }

  async function recover(mine, old) {
    // WebGL2 gives the same context back, if it gives it back; a new canvas has a new one.
    if (old.restored) {
      const came = await Promise.race([old.restored.then(() => true), delay(host.restoreWait).then(() => false)]);
      if (stale(mine)) return;
      if (!came) {
        diag.warn('lost', 'the context did not come back: the canvas is replaced');
        old.detach();
        if (!host.replaceCanvas()) return die('the context did not come back and the canvas cannot be replaced');
      }
    }
    let why = '';
    for (let attempt = 0; attempt < RETRY_MS.length; attempt++) {
      // Always a task apart from the loss: what listens to the old device has had its say.
      await delay(RETRY_MS[attempt]);
      if (stale(mine)) return;
      old.detach();
      if (attempt && old.restored) host.replaceCanvas();
      // Restoring from here: a loss of the device being opened starts again.
      to('restoring');
      let device;
      try {
        device = await host.open(listener());
        const missing = host.lacks(device);
        if (missing.length) {
          ticket++;   // its own loss, at dispose, is nobody's
          device.detach();
          device.dispose();
          throw new Error(`the new device lacks ${missing.join(', ')}`);
        }
      } catch (e) {
        if (stale(mine)) return;
        why = e.message;
        diag.warn('lost', `no device yet: ${why}`);
        ticket++;
        to('lost');
        continue;
      }
      if (stale(mine)) return device.dispose();
      host.adopt(device);
      // Lost again before it was in place, and nobody listened yet.
      if (device.isLost()) return lose({ reason: 'lost again', message: 'the new device was lost at once' });
      try {
        await host.remake();
        if (stale(mine)) return;
        refilling = true;
        to('restoring');
        await host.refill();
      } catch (e) {
        if (stale(mine)) return;
        refilling = false;
        why = e.message;
        giveUp(device, why);
        continue;
      }
      if (stale(mine)) return;
      refilling = false;
      to('ready');
      host.ready();
      return;
    }
    die(`no device after ${RETRY_MS.length} tries: ${why}`);
  }

  return {
    listener, lose,
    get state() { return state; },
    get generation() { return generation; },
    // The contents are being written again: the upload queue may move.
    get refilling() { return refilling; },
    get losses() { return losses.map((l) => ({ ...l })); },
    get changed() { return changed; },
    // A disposed rhi waits for nothing.
    stop() { generation++; ticket++; to(state); },
  };
}
