import { describe, expect, it } from 'vitest';
import { INPUT_REC_SIZE, MSG_INPUT, lastInputSeq, trimInputs } from './inputtrim';
import { INPUT_REC_SIZE as P_SIZE, MSG_INPUT as P_MSG, encodeInputs } from './protocol';

it('uses the input layout of protocol.ts', () => {
  expect(MSG_INPUT).toBe(P_MSG);
  expect(INPUT_REC_SIZE).toBe(P_SIZE);
});

describe('trimInputs (sim.TrimInputs)', () => {
  const recs = [7, 8, 9, 10].map((seq) => ({ seq, buttons: seq, yaw: 0.5, pitch: 0, slot: 1, gx: 0, gz: 0 }));
  const b = new Uint8Array(encodeInputs(recs));
  it('keeps only the records after a seq', () => {
    expect(trimInputs(b, 0)).toBe(b);
    expect(trimInputs(b, 6)).toBe(b);
    const t = trimInputs(b, 8)!;
    expect(t[0]).toBe(MSG_INPUT);
    expect(t[1]).toBe(2);
    expect([...t.subarray(2)]).toEqual([...b.subarray(2 + 2 * INPUT_REC_SIZE)]);
    expect(trimInputs(b, 10)).toBeNull();
    expect(trimInputs(b, 99)).toBeNull();
    expect(lastInputSeq(b)).toBe(10);
  });
  it('is wrap-safe and refuses what is not an input datagram', () => {
    const w = new Uint8Array(encodeInputs([0xffffffff, 0, 1].map((seq) => ({ seq, buttons: 0, yaw: 0, pitch: 0, slot: 0, gx: 0, gz: 0 }))));
    expect(trimInputs(w, 0xfffffffe)![1]).toBe(3);
    expect(trimInputs(w, 0)![1]).toBe(1);
    expect(lastInputSeq(w)).toBe(1);
    for (const bad of [new Uint8Array(0), Uint8Array.of(MSG_INPUT), Uint8Array.of(MSG_INPUT, 0), Uint8Array.of(MSG_INPUT, 1, 0), b.subarray(0, b.length - 1)]) {
      expect(trimInputs(bad, 0)).toBeNull();
      expect(lastInputSeq(bad)).toBeNull();
    }
  });
});
