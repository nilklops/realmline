import { describe, expect, it } from 'vitest';
import { LookFilter, SETTLE_EVENTS, SETTLE_MS, SPIKE_MIN_PX } from './lookfilter';

describe('mouse-look spike filter', () => {
  it('drops the first moves after a lock change, then passes ordinary moves', () => {
    const f = new LookFilter();
    f.reset(1000);
    expect(f.accept(292, 0, 1001)).toBe(false); // the jump seen after toggling the cursor
    expect(f.accept(5, 1, 1010)).toBe(false);
    for (let i = 0; i < SETTLE_EVENTS; i++) f.accept(1, 1, 1000 + SETTLE_MS + i);
    expect(f.accept(4, -2, 1000 + SETTLE_MS + 20)).toBe(true);
    expect(f.dropped).toBeGreaterThanOrEqual(2);
  });

  it('drops a lone spike mid-lock but keeps a fast flick that ramps up', () => {
    const f = new LookFilter();
    let t = 0;
    for (let i = 0; i < 10; i++) expect(f.accept(6, 2, (t += 8))).toBe(true);
    expect(f.accept(0, 900, (t += 8))).toBe(false); // straight at the sky in one event
    expect(f.accept(-1200, 0, (t += 8))).toBe(false); // about 180° in one event
    expect(f.accept(7, 1, (t += 8))).toBe(true);
    // a hard flick at 125 Hz: 60, 120, 200, 320, 420, 380, 260 px per event
    const flick = [60, 120, 200, 320, 420, 380, 260];
    for (const d of flick) expect(f.accept(d, 10, (t += 8)), `flick ${d}`).toBe(true);
  });

  it('a small move is never a spike, and non-finite moves are dropped', () => {
    const f = new LookFilter();
    expect(f.accept(SPIKE_MIN_PX - 1, 0, 0)).toBe(true);
    expect(f.accept(NaN, 0, 5)).toBe(false);
    expect(f.accept(0, Infinity, 6)).toBe(false);
  });
});
