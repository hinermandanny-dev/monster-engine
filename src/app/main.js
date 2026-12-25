// The composition root: the only place that wires the layers together.
import { isLittleEndian } from '../core/endian.js';
import { createLog, formatEntry } from '../core/log.js';
import { createPanel } from './diagnostics.js';

const fault = window.ME_FAULT;

function boot() {
  const status = document.getElementById('status');
  if (!isLittleEndian()) {
    status.textContent = 'Monster Engine cannot run on a big-endian processor.';
    fault.fatal(status.textContent);
    return;
  }
  const verbose = new URLSearchParams(location.search).get('log') === 'debug';
  const log = createLog({
    now: () => performance.now(),
    sinkLevel: verbose ? 'debug' : 'warn',
    sink: (entry) => (console[entry.level] ?? console.log)(formatEntry(entry)),
  });
  fault.setContext(() => ({ 'last log lines': log.entries(50).map(formatEntry) }));
  log.info('boot', 'start', `build ${__BUILD_ID__}`);

  const panel = createPanel(document.getElementById('panel'));
  panel.set('build', __BUILD_ID__);
  panel.set('browser', navigator.userAgent);
  addEventListener('keydown', (e) => { if (e.code === 'Backquote' && !e.repeat) panel.toggle(); });

  status.textContent = `Monster Engine, build ${__BUILD_ID__}`;
  window.ME = { build: __BUILD_ID__, log, panel, fault: () => fault.state(), report: () => fault.report() };
}

boot();
fault.booted();
