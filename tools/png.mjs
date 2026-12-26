// PNG out and in, for tests: readbacks become files to look at, screenshots become pixels to check. 8-bit, not interlaced,
// RGB or RGBA in; RGBA out. Rows are top first, as in a readback.
import { deflateSync, inflateSync, crc32 } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}

// rgba: width * height * 4 bytes.
export function encodePng(width, height, rgba) {
  if (rgba.length !== width * height * 4) throw new Error(`png: ${width}x${height} needs ${width * height * 4} bytes, not ${rgba.length}`);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 4 + 1) * height);   // a filter byte, 0, before every row
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// -> { width, height, data }, data being RGBA.
export function decodePng(file) {
  if (!file.subarray(0, 8).equals(SIGNATURE)) throw new Error('png: not a PNG file');
  let width = 0, height = 0, channels = 0;
  const parts = [];
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at), type = file.toString('latin1', at + 4, at + 8), data = file.subarray(at + 8, at + 8 + length);
    if (crc32(file.subarray(at + 4, at + 8 + length)) !== file.readUInt32BE(at + 8 + length)) throw new Error(`png: the ${type} chunk is damaged`);
    at += length + 12;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (data[8] !== 8 || !channels || data[12] !== 0) throw new Error('png: only 8-bit RGB and RGBA, not interlaced');
    } else if (type === 'IDAT') parts.push(data);
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = width * channels;
  if (raw.length !== (stride + 1) * height) throw new Error('png: the picture data has the wrong length');
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], from = y * (stride + 1) + 1, to = y * stride;
    if (filter > 4) throw new Error(`png: unknown filter ${filter}`);
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? rows[to + i - channels] : 0, up = y ? rows[to + i - stride] : 0;
      const corner = y && i >= channels ? rows[to + i - stride - channels] : 0;
      const guess = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner);
      rows[to + i] = raw[from + i] + guess;
    }
  }
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let p = 0; p < width * height; p++) data.set(rows.subarray(p * channels, (p + 1) * channels), p * 4);
  return { width, height, data };
}

export const pixel = ({ width, data }, x, y) => Array.from(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4));
