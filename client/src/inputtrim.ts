// Input datagrams on the WebSocket (net.worker.ts): no dependencies, so the worker stays small. The layout is
// protocol.ts encodeInputs (sim.EncodeInputs); inputtrim.test.ts checks these constants against protocol.ts.
export const MSG_INPUT = 1;
export const INPUT_REC_SIZE = 23;

/**
 * sim.TrimInputs: the MSG_INPUT datagram b with only the records whose seq comes after `after` (wrap-safe), null
 * when none is left or b is not one. On the WebSocket (reliable) each record needs sending once.
 */
export function trimInputs(b: Uint8Array, after: number): Uint8Array | null {
  if (b.length < 2 || b[0] !== MSG_INPUT) return null;
  const n = b[1];
  if (n === 0 || b.length !== 2 + n * INPUT_REC_SIZE) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let k = 0;
  while (k < n && ((v.getUint32(2 + k * INPUT_REC_SIZE, true) - after) | 0) <= 0) k++;
  if (k === n) return null;
  if (k === 0) return b;
  const out = new Uint8Array(2 + (n - k) * INPUT_REC_SIZE);
  out[0] = MSG_INPUT;
  out[1] = n - k;
  out.set(b.subarray(2 + k * INPUT_REC_SIZE), 2);
  return out;
}

/** the seq of the last record of a MSG_INPUT datagram (null: not one) */
export function lastInputSeq(b: Uint8Array): number | null {
  if (b.length < 2 + INPUT_REC_SIZE || b[0] !== MSG_INPUT || b.length !== 2 + b[1] * INPUT_REC_SIZE) return null;
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(2 + (b[1] - 1) * INPUT_REC_SIZE, true);
}

