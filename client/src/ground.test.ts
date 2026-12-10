import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { MapData } from './terrain';
import { GROUND, matchGround } from './ground';

describe('matchGround (a map ground.png)', () => {
  const mk = () => ({ grid: 4, water: new Uint8Array(16), buildable: new Uint8Array(16), territory: new Uint8Array(16), heightScale: 0.001 }) as unknown as MapData;
  it('paints the flags cells as paved and keeps the match bands', () => {
    const map = mk();
    const g = new Uint8Array(16);
    g[5] = GROUND.flags;
    g[6] = 7; // unknown: grass
    matchGround(map, g);
    expect(map.paved?.[5]).toBe(GROUND.flags);
    expect(map.paved?.[6]).toBe(0);
    expect(map.bands).toBeUndefined();
  });
  it('leaves a map without ground.png (none), an all-grass or a wrong-sized one alone', () => {
    for (const g of [null, new Uint8Array(16), new Uint8Array(9).fill(1)]) {
      const map = mk();
      matchGround(map, g);
      expect(map.paved).toBeUndefined();
    }
  });
  it('the war maps ship a ground.png', () => {
    for (const id of ['kirinuma_5', 'range_1', 'tutorial_1']) {
      const buf = readFileSync(new URL(`../../maps/${id}/ground.png`, import.meta.url));
      expect(buf.subarray(1, 4).toString()).toBe('PNG');
    }
  });
});
