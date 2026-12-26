// Number bits are read through typed arrays (dmath, hashing), which is only right on a little-endian machine.
export function isLittleEndian() {
  return new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
}
