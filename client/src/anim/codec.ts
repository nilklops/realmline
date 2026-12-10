// Compact text encodings for baked clip tracks (plan decision 5): quaternions as Int16 (×32767),
// positions as Float32, both little-endian and base64 (btoa of a binary string), so a baked file
// is plain JSON and decodes in the browser and in Node alike.

const toB64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s: string): DataView => {
  const bin = atob(s), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new DataView(bytes.buffer);
};

/** unit-range values (quaternion components) -> Int16 ×32767, LE, base64 */
export function encodeQ(v: ArrayLike<number>): string {
  const dv = new DataView(new ArrayBuffer(v.length * 2));
  for (let i = 0; i < v.length; i++) dv.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, v[i])) * 32767), true);
  return toB64(new Uint8Array(dv.buffer));
}

export function decodeQ(s: string): Float32Array {
  const dv = fromB64(s), out = new Float32Array(dv.byteLength / 2);
  for (let i = 0; i < out.length; i++) out[i] = dv.getInt16(i * 2, true) / 32767;
  return out;
}

/** Float32, LE, base64 */
export function encodeF(v: ArrayLike<number>): string {
  const dv = new DataView(new ArrayBuffer(v.length * 4));
  for (let i = 0; i < v.length; i++) dv.setFloat32(i * 4, v[i], true);
  return toB64(new Uint8Array(dv.buffer));
}

export function decodeF(s: string): Float32Array {
  const dv = fromB64(s), out = new Float32Array(dv.byteLength / 4);
  for (let i = 0; i < out.length; i++) out[i] = dv.getFloat32(i * 4, true);
  return out;
}
