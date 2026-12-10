import { beforeEach, describe, expect, it } from 'vitest';
import { ART, artFor, loadingArt, pickFrom, resetArtPicks } from './art';

describe('art picks', () => {
  beforeEach(() => resetArtPicks());

  it('every kind has real-render shots', () => {
    for (const k of ['key', 'cardWar', 'cardRange', 'cardTutorial', 'loading'] as const) {
      expect(ART[k].length).toBeGreaterThan(1);
      for (const p of ART[k]) expect(p).toMatch(/^\/art\/[a-z0-9-]+\.webp$/);
    }
  });

  it('pickFrom: null for an empty list, never last when there is another', () => {
    expect(pickFrom([])).toBeNull();
    const r = () => 0;
    expect(pickFrom(['a', 'b'], r, 'a')).toBe('b');
    expect(pickFrom(['a'], r, 'a')).toBe('a');
    expect(pickFrom(['a', 'b', 'c'], () => 0.9999)).toBe('c');
  });

  it('artFor picks once per page load', () => {
    let n = 0;
    const r = () => [0.1, 0.9][n++ % 2];
    const first = artFor('key', r);
    expect(artFor('key', r)).toBe(first);
    expect(ART.key).toContain(first);
  });

  it('loadingArt never repeats the last one', () => {
    let prev: string | null = null;
    for (let i = 0; i < 40; i++) {
      const p = loadingArt();
      expect(ART.loading).toContain(p);
      expect(p).not.toBe(prev);
      prev = p;
    }
  });
});
