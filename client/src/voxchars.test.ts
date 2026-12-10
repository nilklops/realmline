import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { CHAR_PAINT_GRAIN, DUMMY_TARGET, FACE, STYLES, TEAM_COLOURS, charGrains, charModel, emblemMask } from './voxchars';
import { VOX } from './voxlook';

const faces = (g: THREE.BufferGeometry) => g.index!.count / 6;
const maxY = (g: THREE.BufferGeometry) => {
  g.computeBoundingBox();
  return g.boundingBox!.max.y;
};

describe('voxel characters', () => {
  it('builds a 1.6–1.8 m body with 2×2 eyes at 2.2 cm grains', () => {
    expect(VOX.charGrain).toBe(0.022);
    const bare = charModel(undefined, 1, false, false); // the shared body has no hat
    expect(maxY(bare.torso)).toBeGreaterThanOrEqual(1.6);
    expect(maxY(bare.torso)).toBeLessThanOrEqual(1.8);
    const m = charModel('pyromancer', 1, false, false);
    expect(m.height).toBeGreaterThan(maxY(bare.torso)); // the hat tip
    expect(m.height).toBeLessThanOrEqual(2.4);
    expect(m.height).toBeCloseTo(maxY(m.torso), 6);
    // the grid steps are whole grains of 2.2 cm
    const p = m.torso.getAttribute('position');
    for (let i = 0; i < p.count; i += 97) expect(Math.abs(p.getY(i) / 0.022 - Math.round(p.getY(i) / 0.022))).toBeLessThan(1e-3);
    expect(FACE.eyes).toHaveLength(2);
    for (const e of FACE.eyes) expect([e.w, e.h]).toEqual([2, 2]);
    expect(FACE.eyeLights).toHaveLength(2);
    for (const [e, l] of FACE.eyes.map((e, i) => [e, FACE.eyeLights[i]] as const)) {
      expect(l.x - e.x).toBeGreaterThanOrEqual(0);
      expect(l.x - e.x).toBeLessThan(2);
      expect(l.y - e.y).toBeGreaterThanOrEqual(0);
      expect(l.y - e.y).toBeLessThan(2);
    }
  });

  it('team colour differs and the emblem shape differs (A triangle, B swallowtail)', () => {
    for (const style of ['guardian', 'pyromancer']) {
      const a = charModel(style, 0, false, false), b = charModel(style, 1, false, false);
      expect(Array.from(a.torso.getAttribute('color').array)).not.toEqual(Array.from(b.torso.getAttribute('color').array));
    }
    const A = emblemMask(0), B = emblemMask(1);
    expect(A).not.toEqual(B);
    const len = (m: string[]) => m.map((r) => r.replace(/\.+$/, '').length);
    // pennant: longest in the middle row, a point at top and bottom
    expect(len(A)[3]).toBe(Math.max(...len(A)));
    expect(len(A)[0]).toBeLessThanOrEqual(2);
    expect(len(A)[6]).toBeLessThanOrEqual(2);
    // swallowtail: full at top and bottom, notched in the middle
    expect(len(B)[0]).toBe(Math.max(...len(B)));
    expect(len(B)[6]).toBe(Math.max(...len(B)));
    expect(len(B)[3]).toBeLessThan(len(B)[0]);
  });

  it('coarse model has about 1/8 the faces', () => {
    for (const style of ['guardian', 'pyromancer']) {
      const f = charModel(style, 0, false, false), c = charModel(style, 0, false, true);
      const fine = faces(f.torso) + faces(f.arm) + faces(f.offArm) + (f.staff ? faces(f.staff.geo) : 0);
      const coarse = faces(c.torso) + faces(c.arm) + faces(c.offArm) + (c.staff ? faces(c.staff.geo) : 0);
      expect(coarse, style).toBeLessThan(fine / 3);
      // fine characters stay around 25k triangles
      expect(fine * 2 + (f.glow ? faces(f.glow.geo) * 2 : 0), style).toBeLessThan(26000);
      // same pivots and height: a switch keeps the pose and the plate in place
      expect(c.armPivot).toEqual(f.armPivot);
      expect(c.offArmPivot).toEqual(f.offArmPivot);
      expect(Math.abs(c.height - f.height)).toBeLessThan(0.05);
    }
  });

  it('caches per style, team, dummy and coarse', () => {
    expect(charModel('guardian', 0, false, false)).toBe(charModel('guardian', 0, false, false));
    expect(charModel('guardian', 0, false, false)).not.toBe(charModel('guardian', 1, false, false));
    expect(charModel('guardian', 0, false, false)).not.toBe(charModel('guardian', 0, false, true));
    expect(charModel('guardian', 0, false, false)).not.toBe(charModel('pyromancer', 0, false, false));
    expect(charModel(undefined, 0, true, false)).not.toBe(charModel(undefined, 0, false, false));
  });

  it('builds every style and team without errors, staffs with a glowing orb above the head', () => {
    for (const style of ['guardian', 'vanguard', 'pyromancer', 'frostbinder', 'stormcaller', 'ranger', 'infiltrator', 'mender', undefined])
      for (const team of [0, 1]) {
        const m = charModel(style, team, false, false);
        expect(faces(m.torso)).toBeGreaterThan(100);
        expect(faces(m.arm)).toBeGreaterThan(50);
      }
    const p = charModel('pyromancer', 0, false, false);
    expect(p.glow?.part).toBe('staff');
    // orb centre (hand + at, standing pose) is above the hat brim
    const orbY = p.armPivot[1] + p.staff!.hand[1] + p.glow!.at[1];
    expect(orbY).toBeGreaterThan(1.9);
  });

  it('every style silhouette differs', () => {
    // the filled grains of torso + arm + off arm, in the painting frame
    const mask = (style: string) => {
      const p = charGrains(style, 0, false).parts;
      return new Set([...p.torso.keys(), ...p.arm.keys(), ...p.offArm.keys()]);
    };
    const masks = STYLES.map(mask);
    for (let i = 0; i < STYLES.length; i++)
      for (let j = i + 1; j < STYLES.length; j++) {
        const a = masks[i], b = masks[j];
        let diff = 0;
        for (const k of a) if (!b.has(k)) diff++;
        for (const k of b) if (!a.has(k)) diff++;
        const union = a.size + b.size - (a.size + b.size - diff) / 2;
        expect(diff / union, `${STYLES[i]} vs ${STYLES[j]}`).toBeGreaterThanOrEqual(0.03);
      }
  });

  it('weapons stay visible beside the body', () => {
    // per grain row of the torso: its x extent and its front. A weapon grain counts as seen when it is
    // ≥ 4 grains beside that row, ≥ 4 grains in front of it, or above the torso altogether.
    for (const style of STYLES) {
      const { parts, weapon } = charGrains(style, 0, false);
      const rows = new Map<number, { x0: number; x1: number; front: number }>();
      for (const k of parts.torso.keys()) {
        const [x, y, z] = k.split(',').map(Number);
        const r = rows.get(y) ?? { x0: x, x1: x, front: z };
        rows.set(y, { x0: Math.min(r.x0, x), x1: Math.max(r.x1, x), front: Math.max(r.front, z) });
      }
      expect(weapon.size, style).toBeGreaterThan(50);
      let seen = 0;
      for (const k of weapon) {
        const [x, y, z] = k.split(',').map(Number);
        const r = rows.get(y);
        if (!r || x <= r.x0 - 4 || x >= r.x1 + 4 || z >= r.front + 4) seen++;
      }
      expect(seen, style).toBeGreaterThanOrEqual(30);
    }
  });

  it('builds the dummy with a target disc in the team colour', () => {
    const centre = `${DUMMY_TARGET.x},${DUMMY_TARGET.y},${DUMMY_TARGET.z}`;
    for (const team of [0, 1]) {
      const { parts } = charGrains(undefined, team, true);
      expect(parts.torso.get(centre)).toBe(parseInt(TEAM_COLOURS[team].slice(1), 16));
      // the disc around it is light, the crossbar spans well past the body
      const ring = parts.torso.get(`${DUMMY_TARGET.x + 6},${DUMMY_TARGET.y},${DUMMY_TARGET.z - 1}`);
      expect(ring).toBeDefined();
      expect(ring).not.toBe(parts.torso.get(centre));
      const xs = [...parts.torso.keys()].map((k) => Number(k.split(',')[0]));
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(40);
      const m = charModel(undefined, team, true, false);
      expect(m.height).toBeGreaterThan(1.4);
      expect(m.height).toBeLessThan(2);
    }
  });

  it('every style stays inside the triangle budget, coarse under a third of fine', () => {
    const tris = (m: ReturnType<typeof charModel>) =>
      2 * (faces(m.torso) + faces(m.arm) + faces(m.offArm) + (m.staff ? faces(m.staff.geo) : 0) + (m.glow ? faces(m.glow.geo) : 0));
    for (const style of [...STYLES, undefined])
      for (const team of [0, 1]) {
        const f = charModel(style, team, false, false), c = charModel(style, team, false, true);
        expect(tris(f), `${style}`).toBeLessThan(26000);
        expect(tris(c), `${style} coarse`).toBeLessThan(tris(f) / 3);
      }
    expect(tris(charModel(undefined, 0, true, false))).toBeLessThan(26000);
  });

  it('the three staff casters hold a glowing staff head above the head', () => {
    for (const style of ['pyromancer', 'frostbinder', 'stormcaller']) {
      const m = charModel(style, 0, false, false);
      expect(m.staff, style).toBeDefined();
      expect(m.glow?.part, style).toBe('staff');
      const headY = m.armPivot[1] + m.staff!.hand[1] + m.glow!.at[1];
      expect(headY, style).toBeGreaterThan(1.9);
    }
  });

  it('a finer grain keeps the model its size in metres (finer grains, same painted detail)', () => {
    expect(CHAR_PAINT_GRAIN).toBe(0.022);
    for (const style of ['pyromancer', 'guardian', undefined]) {
      for (const coarse of [false, true]) {
        const a = charModel(style, 0, false, coarse);
        const b = charModel(style, 0, false, coarse, 0.015);
        expect(Math.abs(b.height - a.height), `${style} height`).toBeLessThanOrEqual(0.05);
        for (const k of [0, 1, 2]) {
          expect(b.armPivot[k]).toBeCloseTo(a.armPivot[k], 6);
          expect(b.offArmPivot[k]).toBeCloseTo(a.offArmPivot[k], 6);
        }
        for (const part of ['arm', 'offArm'] as const) {
          a[part].computeBoundingBox();
          b[part].computeBoundingBox();
          const da = a[part].boundingBox!, db = b[part].boundingBox!;
          for (const ax of ['x', 'y', 'z'] as const) {
            expect(Math.abs(db.min[ax] - da.min[ax]), `${style} ${part} min ${ax}`).toBeLessThanOrEqual(0.05);
            expect(Math.abs(db.max[ax] - da.max[ax]), `${style} ${part} max ${ax}`).toBeLessThanOrEqual(0.05);
          }
        }
        if (a.staff) {
          for (const k of [0, 1, 2]) expect(b.staff!.hand[k]).toBeCloseTo(a.staff.hand[k], 6);
          for (const k of [0, 1, 2]) expect(b.glow!.at[k]).toBeCloseTo(a.glow!.at[k], 6);
        }
      }
      // and it is made of 1.5 cm grains
      const p = charModel(style, 0, false, false, 0.015).torso.getAttribute('position');
      for (let i = 0; i < p.count; i += 97) expect(Math.abs(p.getY(i) / 0.015 - Math.round(p.getY(i) / 0.015))).toBeLessThan(1e-3);
    }
  });
});
