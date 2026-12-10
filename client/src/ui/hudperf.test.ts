import { describe, expect, it } from 'vitest';
import { HudPerf, hudStats } from './hudperf';

describe('hudStats (nearest rank, as perfstats.mjs)', () => {
  it('1..100 gives p50 50, p95 95, p99 99, max 100', () => {
    const ms = Array.from({ length: 100 }, (_, i) => 100 - i); // unsorted on purpose
    expect(hudStats(ms)).toEqual({ n: 100, p50: 50, p95: 95, p99: 99, max: 100 });
  });

  it('an empty sample is all zero', () => {
    expect(hudStats([])).toEqual({ n: 0, p50: 0, p95: 0, p99: 0, max: 0 });
  });

  it('does not reorder the input', () => {
    const ms = [3, 1, 2];
    hudStats(ms);
    expect(ms).toEqual([3, 1, 2]);
  });
});

describe('HudPerf (?perf)', () => {
  it('records per-frame HUD cost and stops at the cap; reset clears', () => {
    const p = new HudPerf(3);
    for (const v of [0.1, 0.2, 0.3, 0.4, 0.5]) p.add(v);
    expect(p.ms).toEqual([0.1, 0.2, 0.3]);
    p.reset();
    expect(p.ms).toEqual([]);
    p.add(0.7);
    expect(p.ms).toEqual([0.7]);
  });
});
