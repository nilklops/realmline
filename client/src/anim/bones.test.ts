import { describe, expect, it } from 'vitest';
import { CHAR_PAINT_GRAIN } from '../voxchars';
import { BONE_NAMES, Bone, DUMMY_BONES, DUMMY_BONE_NAMES, G, GRIPS, GRIP_OF_STYLE, INFANTRY_BONES, art, gripOf, weaponFrames } from './bones';

describe('bones', () => {
  it('25 unique infantry bones; parents first; skinIndex = list position', () => {
    expect(G).toBe(CHAR_PAINT_GRAIN);
    expect(BONE_NAMES).toHaveLength(25);
    expect(new Set(BONE_NAMES).size).toBe(25);
    INFANTRY_BONES.forEach((b, i) => {
      expect(b.name).toBe(BONE_NAMES[i]);
      expect(Bone[b.name as (typeof BONE_NAMES)[number]]).toBe(i);
      if (b.parent) expect(INFANTRY_BONES.findIndex((p) => p.name === b.parent)).toBeLessThan(i);
    });
    expect(INFANTRY_BONES[0]).toEqual({ name: 'root', parent: null, at: [0, 0, 0] });
  });
  it('rest positions and parents follow spec 6.1', () => {
    const at = (n: string) => INFANTRY_BONES.find((b) => b.name === n)!;
    expect(at('upperArmR').at).toEqual(art(-14, 59.5));
    expect(at('hips').at).toEqual(art(0, 32));
    expect(at('footL').at).toEqual(art(3.5, 4, 0.5));
    expect(at('skirtF').at).toEqual(art(0, 31, 4));
    expect(at('arrowNock')).toMatchObject({ parent: 'handR', at: art(-14, 37.5) });
    expect(at('prop')).toMatchObject({ parent: 'chest', at: art(0, 52) });
    expect(at('weaponL')).toMatchObject({ parent: 'handL', at: art(14, 37.5) });
    expect(DUMMY_BONES.map((b) => b.name)).toEqual([...DUMMY_BONE_NAMES]);
    expect(DUMMY_BONES.find((b) => b.name === 'armL')).toEqual({ name: 'armL', parent: 'post', at: art(14, 56) });
  });
  it('grips per style', () => {
    expect(GRIP_OF_STYLE).toEqual({ guardian: 'shieldSword', vanguard: 'axe', pyromancer: 'staff', frostbinder: 'staff', stormcaller: 'staff', ranger: 'bow', infiltrator: 'daggers', mender: 'staff' });
    expect(gripOf(undefined)).toBe('shieldSword');
    expect(gripOf('nope')).toBe('shieldSword');
    expect([...GRIPS].sort()).toEqual(['axe', 'bow', 'daggers', 'shieldSword', 'staff']);
  });
  it('weapon frames sit on the right bones, tips beyond hilts, unit rest axes', () => {
    const bones = Object.fromEntries(GRIPS.map((g) => [g, weaponFrames(g).map((f) => f.bone)]));
    expect(bones).toEqual({ shieldSword: ['weaponR', 'weaponL'], axe: ['weaponR'], staff: ['weaponR'], bow: ['weaponL'], daggers: ['weaponR', 'weaponL'] });
    for (const g of GRIPS)
      for (const f of weaponFrames(g)) {
        const len = (v: number[]) => Math.hypot(v[0], v[1], v[2]);
        expect(len(f.trail[1]), g).toBeGreaterThan(len(f.trail[0]));
        expect(len(f.dir)).toBeCloseTo(1, 6);
        expect(len(f.up)).toBeCloseTo(1, 6);
        expect(Math.abs(f.dir[0] * f.up[0] + f.dir[1] * f.up[1] + f.dir[2] * f.up[2])).toBeLessThan(1e-6);
        expect(f.hull.length).toBeGreaterThanOrEqual(4);
      }
    expect(weaponFrames('axe')).toBe(weaponFrames('axe')); // cached
  });
});
