import { describe, expect, it } from 'vitest';
import { TIPS, pickTip } from './tips';

describe('loading tips', () => {
  it('ten lines, none with 仮称', () => {
    expect(TIPS.length).toBe(10);
    for (const t of TIPS) {
      expect(t).not.toContain('仮称');
      expect(t.length).toBeGreaterThan(5);
    }
    expect(new Set(TIPS).size).toBe(TIPS.length);
  });
  it('never the same tip twice in a row', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let last: string | undefined;
    for (let i = 0; i < 50; i++) {
      const t = pickTip(rand, last);
      expect(TIPS).toContain(t);
      expect(t).not.toBe(last);
      last = t;
    }
    // a rand that always lands on the last one still moves on
    expect(pickTip(() => 0, TIPS[0])).not.toBe(TIPS[0]);
    expect(pickTip(() => 0.9999, TIPS[9])).not.toBe(TIPS[9]);
  });
});
