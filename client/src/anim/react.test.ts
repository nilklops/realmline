import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { GRIPS } from './bones';
import { clipEntry } from './library';
import { sampleClip } from './testkit';

describe('reaction clips', () => {
  it('additive hits start at identity', () => {
    for (const grip of [...GRIPS, 'dummy'] as const)
      for (const side of ['F', 'B', 'L', 'R']) {
        const e = clipEntry(grip, `hit_${side}`);
        expect(e.additive).toBe(true);
        for (const tr of e.clip.tracks) {
          const v = Array.from(tr.values.slice(0, tr.getValueSize()));
          const id = tr.name.endsWith('.quaternion') ? [0, 0, 0, 1] : [0, 0, 0];
          v.forEach((x, i) => expect(Math.abs(x - id[i]), `${grip} hit_${side} ${tr.name}`).toBeLessThan(1e-4));
        }
      }
  });
  it('a death ends lying (hips below 0.5 m); the dummy post ends low', () => {
    for (const grip of GRIPS) for (const n of ['death_F', 'death_B'])
      expect(sampleClip(grip, n, clipEntry(grip, n).duration).hips.p.y, `${grip} ${n}`).toBeLessThan(0.5);
    const s = sampleClip('dummy', 'death', 0.7);
    expect(s.head.p.y).toBeLessThan(0.5);
  });
  it('the dummy swing strikes at 0.4', () => {
    expect(clipEntry('dummy', 'swing').markers!.contact).toEqual([0.4]);
  });
  it('a fall ends flat (hips at most 0.3 m up); lying stays flat; hits and getting up end where they began', () => {
    for (const grip of GRIPS) {
      for (const n of ['down_F', 'down_B', 'lie_F', 'lie_B'])
        expect(sampleClip(grip, n, clipEntry(grip, n).duration).hips.p.y, `${grip} ${n}`).toBeLessThanOrEqual(0.3);
      // a backward fall lands behind the feet, a forward one in front
      expect(sampleClip(grip, 'down_F', 0.35).hips.p.z).toBeGreaterThan(0.3);
      expect(sampleClip(grip, 'down_B', 0.35).hips.p.z).toBeLessThan(-0.3);
      const idle = sampleClip(grip, 'idle', 0);
      for (const n of ['getup_F', 'getup_B']) {
        const s = sampleClip(grip, n, clipEntry(grip, n).duration);
        expect(s.hips.p.distanceTo(idle.hips.p), `${grip} ${n}`).toBeLessThan(0.08);
        expect(s.footR.p.distanceTo(idle.footR.p), `${grip} ${n}`).toBeLessThan(0.08);
        expect(s.chest.q.angleTo(idle.chest.q), `${grip} ${n}`).toBeLessThan(0.1);
      }
    }
    for (const grip of [...GRIPS, 'dummy'] as const)
      for (const side of ['F', 'B', 'L', 'R']) {
        const e = clipEntry(grip, `hit_${side}`);
        for (const tr of e.clip.tracks) {
          const k = tr.values.length / tr.getValueSize() - 1, n = tr.getValueSize();
          const v = Array.from(tr.values.slice(k * n, k * n + n));
          const id = tr.name.endsWith('.quaternion') ? [0, 0, 0, 1] : [0, 0, 0];
          v.forEach((x, i) => expect(Math.abs(x - id[i]), `${grip} hit_${side} end ${tr.name}`).toBeLessThan(2e-3));
        }
      }
  });
  it('the dummy rocks away from the attacker', () => {
    const tipAt = (n: string) => sampleClip('dummy', n, 0.1).head.p;
    expect(tipAt('hit_F').z).toBeGreaterThan(0.1); // back, away from an attacker in front (-Z)
    expect(tipAt('hit_B').z).toBeLessThan(-0.1);
    expect(tipAt('hit_L').x).toBeGreaterThan(0.1); // attacker at -X: toward +X
    expect(tipAt('hit_R').x).toBeLessThan(-0.1);
  });
});

