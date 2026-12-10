import { describe, expect, it } from 'vitest';
import { MASTER } from '../../master';
import { gripOf } from '../bones';
import type { Pose } from '../author';
import { clipForSkill, SIGNATURE_SKILLS } from '../skillclips';
import { defOf, hullAt } from './cliptest';

const nonSig = (style: string) => MASTER.skills.filter((s) => s.style_ids.includes(style) && !SIGNATURE_SKILLS.includes(s.id));

describe('shield-sword and axe base clips', () => {
  it.each(['guardian', 'vanguard'])('every non-signature %s skill has a real clip', (style) => {
    for (const s of nonSig(style)) expect(clipForSkill(s.id, s.geometry, gripOf(style)), s.id).not.toMatch(/^prov_/);
  });
  it.each([['shieldSword', 'slash_h'], ['axe', 'axe_chop'], ['shieldSword', 'wind_blade'], ['axe', 'wind_blade']] as const)(
    '%s %s reaches ≥ 0.45 m forward at contact', (g, n) => {
      const c = defOf(g, n).markers!.contact[0];
      expect(Math.min(...hullAt(g, n, c).map((p) => p.z))).toBeLessThanOrEqual(-0.45);
    });
  it.each([['shieldSword', 'shield_sweep', 1], ['axe', 'axe_spin', 0]] as const)('%s %s sweeps ≥ 0.6 m out at contact', (g, n, f) => {
    const c = defOf(g, n).markers!.contact[0];
    expect(Math.max(...hullAt(g, n, c, f).map((p) => Math.hypot(p.x, p.z)))).toBeGreaterThanOrEqual(0.6);
  });
  it.each([['shieldSword', 'ground_split'], ['axe', 'ground_split']] as const)('%s %s reaches the ground at contact', (g, n) => {
    const c = defOf(g, n).markers!.contact[0];
    const low = Math.min(...hullAt(g, n, c).map((p) => p.y));
    expect(low).toBeLessThanOrEqual(0.03);
    expect(low).toBeGreaterThanOrEqual(-0.001);
  });
  it('axe_spin turns the hips a full circle between windEnd and followEnd', () => {
    const d = defOf('axe', 'axe_spin'), m = d.markers!;
    let turn = 0, prev = (d.pose(m.windEnd) as Pose).hips[1];
    for (let t = m.windEnd; t <= m.followEnd + 1e-9; t += 1 / 60) {
      const y = (d.pose(t) as Pose).hips[1];
      turn += y - prev;
      prev = y;
    }
    expect(Math.abs(turn)).toBeGreaterThanOrEqual(2 * Math.PI - 0.2);
  });
});

describe('twin dagger clips', () => {
  it('every non-signature infiltrator skill has a real clip', () => {
    for (const s of nonSig('infiltrator')) expect(clipForSkill(s.id, s.geometry, 'daggers'), s.id).not.toMatch(/^prov_/);
  });
  it('the right dagger at contact is ordered low < mid < high, ≥ 0.2 m apart', () => {
    const y = (n: string) => {
      const pts = hullAt('daggers', n, defOf('daggers', n).markers!.contact[0], 0);
      return pts.reduce((k, p) => k + p.y, 0) / pts.length;
    };
    const [lo, mid, hi] = ['daggers_cut_low', 'daggers_cut_mid', 'daggers_cut_high'].map(y);
    expect(mid - lo).toBeGreaterThanOrEqual(0.2);
    expect(hi - mid).toBeGreaterThanOrEqual(0.2);
  });
  // Task 43 fix round 1: leg/armor/arm_cut hit a 95° cone swept right to left (reachfx SWING 'rl'),
  // so the right blade's tip travels round from past the cone's right edge (before contact) to past its
  // left edge (after contact) within the trail window, not a short crescent by the hands
  it.each(['daggers_cut_low', 'daggers_cut_mid', 'daggers_cut_high'])('%s: the right blade sweeps the 95° cone right to left', (n) => {
    const m = defOf('daggers', n).markers!, half = 95 / 2;
    const az = (t: number) => {
      const tip = hullAt('daggers', n, t, 0).reduce((a, p) => (Math.hypot(p.x, p.z) > Math.hypot(a.x, a.z) ? p : a));
      return (Math.atan2(-tip.x, -tip.z) * 180) / Math.PI; // + = to the left of facing (-Z)
    };
    let right = Infinity, left = -Infinity;
    for (let t = m.trail![0]; t <= m.contact[0] + 1e-9; t += 0.01) right = Math.min(right, az(t));
    for (let t = m.contact[0]; t <= m.trail![1] + 1e-9; t += 0.01) left = Math.max(left, az(t));
    expect(right).toBeLessThanOrEqual(-half);
    expect(left).toBeGreaterThanOrEqual(half + 5);
    expect(left - right).toBeGreaterThanOrEqual(95);
  });
  it('the three heights share one key set (same markers and duration)', () => {
    const m = ['daggers_cut_low', 'daggers_cut_mid', 'daggers_cut_high'].map((n) => [defOf('daggers', n).duration, defOf('daggers', n).markers]);
    expect(m[0]).toEqual(m[1]);
    expect(m[1]).toEqual(m[2]);
  });
});
