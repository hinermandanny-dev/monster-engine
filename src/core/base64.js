// Words <-> base64 text, little-endian, for the snapshot inside a fault report. Cold code. (btoa and Buffer are platform
// things; a recording is made and played by pure code.)
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function encodeWords(words, count = words.length) {
  const bytes = new Uint8Array(words.buffer, words.byteOffset, 4 * count), parts = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2], left = bytes.length - i;
    parts.push(ABC[n >>> 18] + ABC[(n >>> 12) & 63] + (left > 1 ? ABC[(n >>> 6) & 63] : '=') + (left > 2 ? ABC[n & 63] : '='));
  }
  return parts.join('');
}

export function decodeWords(text) {
  const length = (text.length / 4) * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);
  if (text.length % 4 !== 0 || length % 4 !== 0) throw new Error('base64: not a whole number of words');
  const words = new Uint32Array(length / 4), bytes = new Uint8Array(words.buffer);
  for (let i = 0, at = 0; i < text.length; i += 4) {
    let n = 0;
    for (let k = 0; k < 4; k++) {
      const c = text[i + k], v = c === '=' ? 0 : ABC.indexOf(c);
      if (v < 0) throw new Error('base64: a character that does not belong');
      n = (n << 6) | v;
    }
    for (let shift = 16; shift >= 0 && at < length; shift -= 8) bytes[at++] = n >>> shift;
  }
  return words;
}
