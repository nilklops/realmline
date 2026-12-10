import { describe, expect, it } from 'vitest';
import { POST } from './post';
import { SUN_Q } from './sun';

describe('look presets', () => {
  it('低 keeps the phone path: no post chain, no shadow pass', () => {
    expect(POST.low).toMatchObject({ on: false, ao: false, bloom: false });
    expect(SUN_Q.low.on).toBe(false);
  });
  it('中 has the chain without GTAO; 高 has all of it', () => {
    expect(POST.mid).toEqual({ on: true, ao: false, bloom: true, bloomScale: 0.25 });
    // 高 keeps the bloom's resolution as it was; 中 blurs a quarter of the pixels
    expect(POST.high).toEqual({ on: true, ao: true, bloom: true, bloomScale: 0.5 });
    expect(SUN_Q.mid.on && SUN_Q.high.on).toBe(true);
    // one map size for every preset: a switch never resizes (and leaks) the map
    expect(new Set(Object.values(SUN_Q).map((k) => k.size)).size).toBe(1);
    expect(SUN_Q.high.halfM).toBeGreaterThan(SUN_Q.mid.halfM);
  });
});
