import { describe, expect, it } from 'vitest';
import { GRIPS } from '../bones';
import { clipEntry } from '../library';
import { sampleClip } from '../testkit';

describe('locomotion clips', () => {
  it('the strafes never cross the feet (the right ankle stays ≥ 0.11 m to the right of the left)', () => {
    for (const grip of GRIPS)
      for (const name of ['strafe_L', 'strafe_R'])
        for (let i = 0; i < 36; i++) {
          const s = sampleClip(grip, name, (i / 36) * clipEntry(grip, name).duration);
          expect(s.footR.p.x - s.footL.p.x, `${grip}:${name} ${i}`).toBeGreaterThanOrEqual(0.11);
        }
  });
  it('crouch lowers the hips about 0.2 m and holds there; the walk family loops', () => {
    for (const grip of GRIPS) {
      const idle = sampleClip(grip, 'idle', 0).hips.p.y, c = clipEntry(grip, 'crouch');
      expect(c.loop).toBe(false);
      expect(idle - sampleClip(grip, 'crouch', c.duration).hips.p.y).toBeCloseTo(0.2, 1);
      for (const name of ['walk', 'walk_back', 'strafe_L', 'strafe_R', 'crouch_walk']) expect(clipEntry(grip, name).loop).toBe(true);
    }
  });
});
