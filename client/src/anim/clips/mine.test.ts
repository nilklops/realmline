import { describe, expect, it } from 'vitest';
import { GRIPS, G } from '../bones';
import { emptyStats, solvePose } from '../solve';
import { PICK_ORIGIN, pickaxeGeometry, pickaxeGrid, pickaxeShape } from '../pickaxe';
import { CLIP_DEFS } from './index';
import { MINE_MARKS, MINE_T, minePose } from './mine';

/** the pick's point (model space) at clip time t */
const tipAt = (t: number) => solvePose(minePose(t), 'axe').weaponPts[2];

describe('the mining clip (Task 39 addition)', () => {
  it('every grip has a looping mine clip of one swing in 0.8–1 s with its strike marker', () => {
    for (const g of GRIPS) {
      const d = CLIP_DEFS.find((c) => c.grip === g && c.name === 'mine');
      expect(d, g).toBeDefined();
      expect(d!.loop).toBe(true);
      expect(d!.additive).toBe(false);
      expect(d!.duration).toBeGreaterThanOrEqual(0.8);
      expect(d!.duration).toBeLessThanOrEqual(1);
      expect(d!.markers!.contact).toHaveLength(1);
      expect(d!.markers!.windEnd).toBeLessThan(d!.markers!.contact[0]);
      expect(d!.markers!.contact[0]).toBeLessThan(d!.markers!.followEnd);
    }
  });
  it('holds the pickaxe, not the weapon, at every frame', () => {
    for (let t = 0; t <= MINE_T; t += 0.05) expect(minePose(t).pick).toBe(1);
  });
  it('loops: the last frame is the first', () => {
    const flat = (v: unknown): number[] => (typeof v === 'number' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(flat) : []);
    const a = flat(minePose(MINE_T)), b = flat(minePose(0));
    expect(a.length).toBe(b.length);
    a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 9));
  });
  it('both hands reach the haft and the pick stays clear of the head, the body and the ground (every grip)', () => {
    for (const g of GRIPS) {
      const st = emptyStats();
      for (let t = 0; t <= MINE_T + 1e-9; t += 1 / 60) solvePose(minePose(t), g, st);
      expect(st.mainMiss, g).toBeLessThan(0.01);
      expect(st.offMiss, g).toBeLessThan(0.03);
      expect(st.headGap, g).toBeGreaterThan(0);
      expect(st.bodyGap, g).toBeGreaterThan(-0.005);
      expect(st.weaponLow, g).toBeGreaterThanOrEqual(0);
    }
  });
  it('raises the point over the head, then strikes low in front at the contact marker, then recoils up', () => {
    const top = tipAt(0), hit = tipAt(MINE_MARKS.contact[0]), after = tipAt(MINE_MARKS.followEnd);
    expect(top.y).toBeGreaterThan(1.8);
    expect(hit.y).toBeLessThan(0.45);
    expect(hit.z).toBeLessThan(-0.6); // in front (the body faces -Z)
    expect(after.y).toBeGreaterThan(hit.y + 0.15);
    // the strike is the lowest the point goes in the loop
    for (let t = 0; t <= MINE_T; t += 1 / 60) expect(tipAt(t).y).toBeGreaterThanOrEqual(hit.y - 0.02);
  });
  it('the pick hull: butt below the hand, head above it, the point forward', () => {
    const { hull, tip } = pickaxeShape();
    expect(hull[0][1]).toBeLessThan(-10 * G);
    expect(hull[1][1]).toBeGreaterThan(24 * G);
    expect(tip[2]).toBeLessThan(-12 * G);
  });
  it('the pick is 2.2 cm grains: every vertex on the grain lattice, a wooden haft and an iron head', () => {
    const pos = pickaxeGeometry().getAttribute('position');
    for (let i = 0; i < pos.count; i++)
      for (const [a, o] of [[pos.getX(i), PICK_ORIGIN[0]], [pos.getY(i), PICK_ORIGIN[1]], [pos.getZ(i), PICK_ORIGIN[2]]]) {
        const k = (a - o) / G;
        expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-3);
      }
    expect(G).toBeCloseTo(0.022, 6);
    const g = pickaxeGrid();
    const cols = new Set(Array.from(g.data).filter((c) => c));
    expect(cols.has(0x8a5a2e) || cols.has(0x7b4f28)).toBe(true); // wood
    expect(cols.has(0x9aa3ab) || cols.has(0x8d969e)).toBe(true); // iron
    expect(pickaxeGeometry().getAttribute('normal')).toBeDefined();
  });
});
