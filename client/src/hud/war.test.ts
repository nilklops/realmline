import { describe, expect, it } from 'vitest';
import { formatClock, gaugeLayout } from './war';

describe('war HUD gauge', () => {
  it('marks thirds of the full gauge; 3333 of 10000 sits on the first mark', () => {
    const full = gaugeLayout(10000, 10000);
    expect(full.fillPct).toBe(100);
    expect(full.ticksPct[0]).toBeCloseTo(100 / 3, 6);
    expect(full.ticksPct[1]).toBeCloseTo(200 / 3, 6);
    const third = gaugeLayout(3333, 10000);
    expect(third.ticksPct).toEqual(full.ticksPct);
    expect(Math.abs(third.fillPct - third.ticksPct[0])).toBeLessThan(0.01);
    expect(third.segments).toBe(1);
    expect(full.segments).toBe(3);
  });

  it('clamps and counts the remaining thirds', () => {
    expect(gaugeLayout(-5, 10000).fillPct).toBe(0);
    expect(gaugeLayout(0, 10000).segments).toBe(0);
    expect(gaugeLayout(6667, 10000).segments).toBe(3);
    expect(gaugeLayout(6666, 10000).segments).toBe(2);
  });

  it('formats the remaining time', () => {
    expect(formatClock(600000)).toBe('10:00');
    expect(formatClock(61001)).toBe('1:02');
    expect(formatClock(-10)).toBe('0:00');
  });
});

describe('war roster', () => {
  it('names the nation of each side; a ticketless or battle-room war has none', async () => {
    const { warRoster } = await import('./war');
    const r = warRoster([{ team: 0, nation: 0 }, { team: 1, nation: 1 }]);
    expect(r).toEqual([{ nation: 0 }, { nation: 1 }]);
    expect(warRoster([{ team: 0, nation: -1 }])[0].nation).toBe(-1);
  });
});
