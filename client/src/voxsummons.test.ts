import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { SUMMON_TYPES, TUNING } from './master';
import { TEAM_COLOURS, type CharModel } from './voxchars';
import { summonGrains, summonModel } from './voxsummons';

const hex = (s: string) => parseInt(s.slice(1), 16);
const tris = (g: THREE.BufferGeometry | undefined) => (g ? g.index!.count / 3 : 0);
const modelTris = (m: CharModel) =>
  tris(m.torso) + tris(m.arm) + tris(m.offArm) + tris(m.staff?.geo) + tris(m.glow?.geo) + tris(m.translucent) + (m.legs ?? []).reduce((n, l) => n + tris(l.geo), 0);

/** the rest-pose bounds of every part (metres, Rig frame) */
function extent(m: CharModel) {
  const box = new THREE.Box3();
  const add = (g: THREE.BufferGeometry | undefined, at: readonly number[]) => {
    if (!g) return;
    g.computeBoundingBox();
    const b = g.boundingBox!.clone().translate(new THREE.Vector3(at[0], at[1], at[2]));
    box.union(b);
  };
  add(m.torso, [0, 0, 0]);
  add(m.translucent, [0, 0, 0]);
  add(m.arm, m.armPivot);
  add(m.offArm, m.offArmPivot);
  for (const l of m.legs ?? []) add(l.geo, l.pivot);
  return box;
}

describe('voxel summons', { timeout: 60_000 }, () => {
  it('builds the three summons for both teams at their hit heights', () => {
    for (const id of SUMMON_TYPES)
      for (const team of [0, 1]) {
        const m = summonModel(id, team, false);
        expect(Math.abs(m.height - TUNING.summon_hit[id][1]), `${id} ${team} height ${m.height}`).toBeLessThanOrEqual(0.15);
        // the soles (or the hem, lifted by hover) rest on y = 0
        const b = extent(m);
        expect(Math.abs(b.min.y), id).toBeLessThan(0.03);
        expect(tris(m.torso), id).toBeGreaterThan(1000);
      }
    expect([2.6, 3.2, 2.8]).toEqual(SUMMON_TYPES.map((id) => TUNING.summon_hit[id][1]));
  });

  it('the siege beast walks on four legs and is about 4 m long; the war spirit floats; the cavalier horse is see-through', () => {
    const beast = summonModel('siege_beast', 0, false);
    expect(beast.legs).toHaveLength(4);
    const b = extent(beast);
    expect(b.max.z - b.min.z).toBeGreaterThanOrEqual(3.6);
    expect(b.max.z - b.min.z).toBeLessThanOrEqual(4.4);
    // front legs ahead (-Z, the way the rig faces), left legs at -X (the main arm is at +X)
    const [fl, fr, bl, br] = beast.legs!.map((l) => l.pivot);
    expect(fl[2]).toBeLessThan(bl[2]);
    expect(fr[2]).toBeLessThan(br[2]);
    expect(fl[0]).toBeLessThan(fr[0]);
    expect(bl[0]).toBeLessThan(br[0]);
    const spirit = summonModel('war_spirit', 0, false);
    expect(spirit.hover ?? 0).toBeGreaterThanOrEqual(0.2);
    expect(spirit.motes?.count ?? 0).toBeGreaterThan(8);
    expect(spirit.legs).toBeUndefined();
    const cav = summonModel('cavalier', 0, false);
    expect(tris(cav.translucent)).toBeGreaterThan(1000);
    expect(cav.legs).toHaveLength(4);
    expect(cav.legs!.every((l) => l.translucent)).toBe(true);
    expect(beast.translucent).toBeUndefined();
    expect(beast.legs!.some((l) => l.translucent)).toBe(false);
  });

  it('carries the team colour (and not the other team)', () => {
    for (const id of SUMMON_TYPES)
      for (const team of [0, 1]) {
        const g = summonGrains(id, team);
        const all = [g.torso, g.arm, g.offArm, g.translucent, ...g.legs];
        const count = (rgb: number) => all.reduce((n, m) => n + [...m.values()].filter((c) => c === rgb).length, 0);
        expect(count(hex(TEAM_COLOURS[team])), `${id} ${team}`).toBeGreaterThan(20);
        expect(count(hex(TEAM_COLOURS[1 - team])), `${id} ${team} other`).toBe(0);
      }
  });

  it('stays inside the triangle budget; coarse under a third of fine', () => {
    for (const id of SUMMON_TYPES) {
      const f = modelTris(summonModel(id, 1, false));
      const c = modelTris(summonModel(id, 1, true));
      expect(f, id).toBeLessThan(60_000);
      expect(c, `${id} coarse`).toBeLessThan(f / 3);
    }
  });

  it('caches per id, team, coarse and grain; coarse keeps pivots and height', () => {
    expect(summonModel('cavalier', 0, false)).toBe(summonModel('cavalier', 0, false));
    expect(summonModel('cavalier', 0, false)).not.toBe(summonModel('cavalier', 1, false));
    expect(summonModel('cavalier', 0, false)).not.toBe(summonModel('cavalier', 0, true));
    expect(summonModel('cavalier', 0, false)).not.toBe(summonModel('war_spirit', 0, false));
    for (const id of SUMMON_TYPES) {
      const f = summonModel(id, 0, false), c = summonModel(id, 0, true);
      expect(c.armPivot).toEqual(f.armPivot);
      expect(c.legs?.map((l) => l.pivot)).toEqual(f.legs?.map((l) => l.pivot));
      expect(Math.abs(c.height - f.height)).toBeLessThan(0.05);
    }
  });

  it('every summon silhouette from above differs', () => {
    // the xz shadow of every painted grain (all parts), in the painting frame
    const mask = (id: string) => {
      const g = summonGrains(id, 0);
      const s = new Set<string>();
      for (const m of [g.torso, g.arm, g.offArm, g.translucent, ...g.legs])
        for (const k of m.keys()) {
          const [x, , z] = k.split(',');
          s.add(`${x},${z}`);
        }
      return s;
    };
    const masks = SUMMON_TYPES.map(mask);
    for (let i = 0; i < masks.length; i++)
      for (let j = i + 1; j < masks.length; j++) {
        const a = masks[i], b = masks[j];
        let diff = 0;
        for (const k of a) if (!b.has(k)) diff++;
        for (const k of b) if (!a.has(k)) diff++;
        const union = a.size + b.size - (a.size + b.size - diff) / 2;
        expect(diff / union, `${SUMMON_TYPES[i]} vs ${SUMMON_TYPES[j]}`).toBeGreaterThanOrEqual(0.03);
      }
  });
});
