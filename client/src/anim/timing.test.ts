import { describe, expect, it } from 'vitest';
import { skill, walkSpeedMps } from '../master';
import { WALK_CYCLE_M, WALK_T, contactTimes, effectiveActive, fadeWeight, mapSkillTime, skillClock, slowedElapsed, walkClipTime } from './timing';

const clip = { duration: 1.0, markers: { windEnd: 0.3, contact: [0.4], followEnd: 0.6 } };
describe('skill timing (spec 6.7)', () => {
  it('multi-hit: the effective active window and contacts', () => {
    const t = skill('triple_cleave')!, s = skill('storm')!;
    const A = effectiveActive(t.active_ms, t.hit_count, t.hit_interval_ms);
    expect(A).toBe(700);
    expect(t.startup_ms + A + t.recovery_ms).toBe(1950);
    expect(contactTimes(t.startup_ms, t.hit_count, t.hit_interval_ms)).toEqual([350, 650, 950]);
    expect(contactTimes(s.startup_ms, s.hit_count, s.hit_interval_ms)).toEqual([700, 1000, 1300]);
    expect(s.startup_ms + effectiveActive(s.active_ms, s.hit_count, s.hit_interval_ms) + s.recovery_ms).toBe(2400);
  });
  it('maps phases onto the markers; monotone', () => {
    const S = 300, A = 100, R = 500;
    expect(mapSkillTime(0, S, A, R, 1, 0, clip)).toBe(0);
    expect(mapSkillTime(S, S, A, R, 1, 0, clip)).toBeCloseTo(0.4, 9);
    expect(mapSkillTime(S - 100, S, A, R, 1, 0, clip)).toBeCloseTo(0.3, 9); // the lead: min(100 ms, S/2)
    expect(mapSkillTime(S + A, S, A, R, 1, 0, clip)).toBeCloseTo(0.6, 9);
    expect(mapSkillTime(S + A + R, S, A, R, 1, 0, clip)).toBeCloseTo(1.0, 9);
    expect(mapSkillTime(5000, S, A, R, 1, 0, clip)).toBeCloseTo(1.0, 9);
    let prev = -1;
    for (let e = 0; e <= S + A + R; e++) { const c = mapSkillTime(e, S, A, R, 1, 0, clip); expect(c).toBeGreaterThanOrEqual(prev); prev = c; }
  });
  it('a self skill with no active and no contact', () => {
    const self = { duration: 1.0, markers: { windEnd: 0.4, contact: [], followEnd: 0.6 } };
    expect(mapSkillTime(200, 200, 0, 450, 1, 0, self)).toBeCloseTo(0.4, 9);
    expect(mapSkillTime(650, 200, 0, 450, 1, 0, self)).toBeCloseTo(1.0, 9);
  });
  it('contacts beyond the clip markers are dropped (D5)', () => {
    const t = mapSkillTime(950, 350, 700, 900, 3, 300, clip);
    expect(t).toBeGreaterThan(0.4);
    expect(t).toBeLessThan(0.6);
  });
  it('walk time from distance; fade', () => {
    expect(WALK_T).toBe(0.36);
    expect(walkClipTime(WALK_CYCLE_M)).toBeCloseTo(0, 9);
    expect(walkClipTime(WALK_CYCLE_M / 2)).toBeCloseTo(0.18, 9);
    expect(WALK_CYCLE_M).toBeCloseTo(walkSpeedMps() * WALK_T, 9);
    expect(fadeWeight(40, 80)).toBeCloseTo(0.5, 9);
    expect(fadeWeight(0, 0)).toBe(1);
    expect(fadeWeight(500, 80)).toBe(1);
  });
});

const R = 0.05, C = 1.5;
describe('skillClock', () => {
  // axe_strike 170/100/850, T = 1120
  const st = [{ at: 170, ms: 70 }];
  it('runs at hitstop_rate inside a stop', () => {
    expect(skillClock(200, 170, 100, 850, st, R, C)).toBeCloseTo(171.5);
    expect(skillClock(200, 170, 100, 850, st, R, C) - skillClock(190, 170, 100, 850, st, R, C)).toBeCloseTo(0.5); // slope 0.05
  });
  it('catches up in recovery and ends exactly at S + A\' + R', () => {
    for (const ms of [40, 70, 100]) {
      const s = [{ at: 170, ms }];
      let prev = -Infinity;
      for (let e = 0; e <= 1120; e++) {
        const c = skillClock(e, 170, 100, 850, s, R, C);
        expect(c).toBeLessThanOrEqual(e + 1e-9);
        expect(c).toBeGreaterThanOrEqual(prev - 1e-9);
        prev = c;
      }
      expect(skillClock(1120, 170, 100, 850, s, R, C)).toBe(1120);
      expect(skillClock(600, 170, 100, 850, s, R, C)).toBeCloseTo(600); // caught up well before the end
    }
  });
  it('two stops at triple_cleave contacts', () => {
    const s = [{ at: 350, ms: 40 }, { at: 650, ms: 40 }]; // S 350, A' 700, R 900, T 1950
    expect(skillClock(1000, 350, 700, 900, s, R, C)).toBeCloseTo(924);
    expect(skillClock(1100, 350, 700, 900, s, R, C)).toBeCloseTo(1049);
    expect(skillClock(1950, 350, 700, 900, s, R, C)).toBe(1950);
  });
  it('jumps at the end when recovery is too short to catch up', () => {
    const s = [{ at: 200, ms: 100 }]; // S 200, A 100, R 100, T 400
    expect(skillClock(399, 200, 100, 100, s, R, C)).toBeCloseTo(353.5);
    expect(skillClock(400, 200, 100, 100, s, R, C)).toBe(400);
  });
  it('slowedElapsed never catches up', () => {
    expect(slowedElapsed(500, [{ at: 100, ms: 70 }], R)).toBeCloseTo(500 - 66.5);
  });
});
