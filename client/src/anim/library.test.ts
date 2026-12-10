import { describe, expect, it } from 'vitest';
import { stepTiming, walkSpeedMps } from '../master';
import { GRIPS } from './bones';
import { clipEntry, clipNames } from './library';
import { WALK_CYCLE_M, WALK_T } from './clips/locomotion';

// the §2 foot-slide, seam (D2) and weapon-in-body limits are asserted in measure.test.ts (ruling T32)

describe('every baked clip', () => {
  it('the walk cycle is matched to the tuned walk speed', () => {
    expect(WALK_T).toBe(0.36);
    expect(WALK_CYCLE_M).toBeCloseTo(walkSpeedMps() * WALK_T, 9);
  });
  it('the baked side step matches the tuned step timing: ready = startup, step = move + recovery (Task 38)', () => {
    const { startupMs, moveMs, recoveryMs } = stepTiming();
    for (const grip of GRIPS) {
      expect(clipEntry(grip, 'step_ready').duration * 1000).toBeCloseTo(startupMs, 6);
      for (const s of ['L', 'R']) expect(clipEntry(grip, `step_${s}`).duration * 1000).toBeCloseTo(moveMs + recoveryMs, 6);
    }
  });
  it('every clip ends at its declared duration', () => {
    for (const grip of [...GRIPS, 'dummy'] as const)
      for (const name of clipNames(grip)) {
        const e = clipEntry(grip, name);
        expect(e.clip.duration).toBeCloseTo(e.duration, 6);
        for (const tr of e.clip.tracks) if (tr.times.length > 1) expect(tr.times[tr.times.length - 1]).toBeCloseTo(e.duration, 5);
      }
  });
});
