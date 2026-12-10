import { describe, expect, it } from 'vitest';
import { READY } from './author';
import { decodeF, decodeQ, encodeF, encodeQ } from './codec';
import { emptyStats, solvePose } from './solve';

describe('solve and codec', () => {
  it('a solve nested inside another keeps each one its own stats', () => {
    const outer = emptyStats(), inner = emptyStats();
    const low = { ...READY.axe, main: { ...READY.axe.main, p: [0.2, 0.05, -0.3] as [number, number, number] } };
    solvePose(READY.axe, 'axe', outer);
    const before = { ...outer };
    solvePose(low, 'axe', inner);
    expect(outer).toEqual(before);
    expect(inner.weaponLow).not.toBe(outer.weaponLow);
  });
  it('codec round trip', () => {
    const q = [0.1, -0.7, 0.3, 0.6, 1, 0, -1, 0];
    const back = decodeQ(encodeQ(q));
    q.forEach((v, i) => expect(Math.abs(back[i] - v)).toBeLessThanOrEqual(1 / 32767));
    expect(Array.from(decodeF(encodeF([0.5, -1.25, 3])))).toEqual([0.5, -1.25, 3]);
  });
});

describe('bake paths', () => {
  it('a dummy clip bakes Euler keys per dummy bone, no hips and no stats; constant tracks are one key', async () => {
    const { bakeClip } = await import('./bake');
    const { decodeQ: dq } = await import('./codec');
    const c = bakeClip({
      name: 't', grip: 'dummy', duration: 0.5, fps: 30, loop: false, additive: true, fadeInMs: 0,
      pose: (t: number) => ({ root: [0, 0, 0], post: [t, 0, 0], head: [0, 0, 0], armR: [0, 0, 0], armL: [0, 0, 0] }),
    });
    expect(Object.keys(c.tracks)).toEqual(['post', 'head', 'armR', 'armL']);
    expect(c.hips).toBeUndefined();
    expect(c.stats).toBeUndefined();
    expect(dq(c.tracks.post).length).toBe(16 * 4);
    expect(dq(c.tracks.head).length).toBe(4);
  });
  it('sampled idle keeps the feet on the ground and the weapons clear of the body', async () => {
    const { sampleClip } = await import('./testkit');
    const { ANKLE_Y } = await import('./author');
    const { clipEntry } = await import('./library');
    for (const g of ['shieldSword', 'axe', 'staff', 'bow', 'daggers'] as const) {
      const s = sampleClip(g, 'idle', 0.7);
      expect(Math.abs(s.footR.p.y - ANKLE_Y)).toBeLessThan(1e-3);
      expect(Math.abs(s.footL.p.y - ANKLE_Y)).toBeLessThan(1e-3);
      const st = clipEntry(g, 'idle').stats!;
      expect(Math.min(st.headGap, st.bodyGap), g).toBeGreaterThanOrEqual(0);
      expect(Math.max(st.mainMiss, st.offMiss), g).toBeLessThan(1e-3);
    }
  });
});
