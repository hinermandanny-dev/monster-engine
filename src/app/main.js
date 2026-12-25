// The composition root: the only place that wires the layers together.
import { isLittleEndian } from '../core/endian.js';

const status = document.getElementById('status');
status.textContent = isLittleEndian()
  ? `Monster Engine, build ${__BUILD_ID__}`
  : 'Monster Engine cannot run on a big-endian processor.';
