import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BldState, TerrRows, decodeBinFrame, decodeRadarBin } from './wirebin';

interface Step { hex: string; json: Record<string, unknown> }
const fx: { radar: Step[]; buildings: Step[]; bad: string[] } = JSON.parse(readFileSync(new URL('./testdata/wirebin-fixture.json', import.meta.url), 'utf8'));
const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

describe('binary radar and building frames (server/wirebin.go)', () => {
  it('decodes the fixture radar frames to the JSON the server would send', () => {
    expect(fx.radar.length).toBeGreaterThan(1);
    for (const s of fx.radar) expect(decodeRadarBin(hex(s.hex))).toEqual(s.json);
  });

  it('applies the fixture building frames in order (full, then patches) to the JSON lists', () => {
    const st = new BldState();
    for (const s of fx.buildings) expect(decodeBinFrame(hex(s.hex), st)).toEqual(s.json);
    // -0 survives (JSON.parse keeps it too)
    const first = new BldState().apply(hex(fx.buildings[0].hex));
    expect(Object.is(first.list[1].y, -0)).toBe(true);
  });

  it('refuses malformed frames, truncations and padding', () => {
    for (const h of fx.bad) expect(() => decodeBinFrame(hex(h), new BldState())).toThrow();
    for (const s of [...fx.radar, fx.buildings[0]]) {
      const p = hex(s.hex);
      for (let n = 0; n < p.length; n++) expect(() => decodeBinFrame(p.subarray(0, n), new BldState())).toThrow();
      const pad = new Uint8Array(p.length + 1);
      pad.set(p);
      expect(() => decodeBinFrame(pad, new BldState())).toThrow();
    }
    // a patch needs a full list first; reset() asks for one again
    const st = new BldState();
    expect(() => st.apply(hex(fx.buildings[1].hex))).toThrow();
    st.apply(hex(fx.buildings[0].hex));
    st.reset();
    expect(() => st.apply(hex(fx.buildings[1].hex))).toThrow();
  });

  it('survives random bytes', () => {
    let seed = 5;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
    for (let i = 0; i < 2000; i++) {
      const p = Uint8Array.from({ length: 1 + Math.floor(rnd() * 40) }, () => Math.floor(rnd() * 256));
      p[0] = 1 + (i % 3);
      try { decodeBinFrame(p, new BldState()); } catch { /* refused is fine */ }
    }
  });
});

describe('territory patches (server/wirebin.go broadcastTerritory)', () => {
  it('keeps the rows of a whole message and puts patches back together', () => {
    const t = new TerrRows();
    expect(t.take({ t: 'territory', grid: 3, area: [1, 2], rowIdx: [0], rowData: [[1, 3]] })).toBeNull(); // nothing to patch yet
    const full = { t: 'territory', grid: 3, area: [0.1, 0.2], rows: [[0, 3], [1, 3], [2, 3]] };
    expect(t.take(full)).toBe(full);
    expect(t.take({ t: 'territory', grid: 3, area: [0.3, 0.2], rowIdx: [0, 2], rowData: [[1, 1, 0, 2], [3, 3]] }))
      .toEqual({ t: 'territory', grid: 3, area: [0.3, 0.2], rows: [[1, 1, 0, 2], [1, 3], [3, 3]] });
    expect(t.take({ t: 'territory', grid: 3, area: [0.3, 0.2], rowIdx: [], rowData: [] }))
      .toEqual({ t: 'territory', grid: 3, area: [0.3, 0.2], rows: [[1, 1, 0, 2], [1, 3], [3, 3]] });
    // malformed or of another grid: dropped, the rows stay
    expect(t.take({ t: 'territory', grid: 4, area: [0, 0], rowIdx: [0], rowData: [[0, 4]] })).toBeNull();
    expect(t.take({ t: 'territory', grid: 3, area: [0, 0], rowIdx: [3], rowData: [[0, 3]] })).toBeNull();
    expect(t.take({ t: 'territory', grid: 3, area: [0, 0], rowIdx: [0, 1], rowData: [[0, 3]] })).toBeNull();
    expect((t.take({ t: 'territory', grid: 3, area: [0, 0], rowIdx: [1], rowData: [[2, 3]] }) as { rows: number[][] }).rows)
      .toEqual([[1, 1, 0, 2], [2, 3], [3, 3]]);
    t.reset();
    expect(t.take({ t: 'territory', grid: 3, area: [0, 0], rowIdx: [], rowData: [] })).toBeNull();
  });
});
