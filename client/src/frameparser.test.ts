import { describe, expect, it } from 'vitest';
import { FR_BINARY, FR_JSON, FrameParser, MAX_FRAME, encodeFrame, encodeJSON } from './frameparser';

function collect(p: FrameParser, chunks: Uint8Array[]) {
  const out: { type: number; bytes: number[] }[] = [];
  for (const c of chunks) p.push(c, (type, buf) => out.push({ type, bytes: [...new Uint8Array(buf)] }));
  return out;
}

describe('FrameParser', () => {
  it('parses frames split at every byte boundary', () => {
    const all = new Uint8Array([...encodeFrame(FR_BINARY, new Uint8Array([1, 2, 3])), ...encodeFrame(FR_JSON, new Uint8Array())]);
    for (let cut = 0; cut <= all.length; cut++) {
      const got = collect(new FrameParser(), [all.subarray(0, cut), all.subarray(cut)]);
      expect(got).toEqual([{ type: FR_BINARY, bytes: [1, 2, 3] }, { type: FR_JSON, bytes: [] }]);
    }
  });

  it('grows past its initial buffer', () => {
    const big = new Uint8Array(10000).map((_, i) => i & 255);
    const f = encodeFrame(FR_BINARY, big);
    const got = collect(new FrameParser(), [f.subarray(0, 3000), f.subarray(3000, 7000), f.subarray(7000)]);
    expect(got).toHaveLength(1);
    expect(got[0].bytes).toEqual([...big]);
  });

  it('rejects an oversized length', () => {
    const hdr = new Uint8Array(5);
    hdr[0] = FR_JSON;
    new DataView(hdr.buffer).setUint32(1, MAX_FRAME + 1, true);
    expect(() => new FrameParser().push(hdr, () => {})).toThrow();
  });

  it('encodes JSON frames little-endian', () => {
    const f = encodeJSON({ t: 'join' });
    const body = new TextEncoder().encode('{"t":"join"}');
    expect(f[0]).toBe(FR_JSON);
    expect(new DataView(f.buffer).getUint32(1, true)).toBe(body.length);
    expect([...f.subarray(5)]).toEqual([...body]);
  });
});
