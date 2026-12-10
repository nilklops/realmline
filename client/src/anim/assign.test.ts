import { describe, expect, it } from 'vitest';
import { type Canvas, STYLES, centre, paint, toRig } from '../voxchars';
import { boneOf, dummyBoneOf, majorityBone, robeBone, rowBone, skirtBone, type CanvasPart } from './assign';
import { Bone, G, INFANTRY_BONES, type V3, weaponFrames, gripOf } from './bones';

const parts = (p: ReturnType<typeof paint>): [CanvasPart, Canvas][] =>
  [['torso', p.torso], ['arm', p.arm], ['off', p.off], ...(p.staff ? [['staff', p.staff.cv] as [CanvasPart, Canvas]] : [])];
const each = (cv: Canvas, f: (x: number, y: number, z: number) => void) => { for (const k of cv.grains().keys()) { const [x, y, z] = k.split(',').map(Number); f(x, y, z); } };
const bonesOf = (style: string | undefined, team = 0) => {
  const p = paint(style, team, false), n: Record<string, number> = {};
  for (const [part, cv] of parts(p)) each(cv, (x, y, z) => { const b = boneOf(part, x, y, z, cv.markAt(x, y, z)).bone; n[b] = (n[b] ?? 0) + 1; });
  return { p, n };
};

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * For each weapon frame of the style's grip: the hull's box on the axes (dir, up, dir×up) in bone
 * space, grown by G on every side. Counts the grains marked with that frame's bone whose bone-space
 * centre (toRig(centre) minus the bone's rest position) lies outside it. arrowNock is not a frame.
 */
function weaponCoverage(style: string): number {
  const p = paint(style, 0, false);
  let outside = 0;
  for (const f of weaponFrames(gripOf(style))) {
    const rest = INFANTRY_BONES[Bone[f.bone]].at;
    const axes: V3[] = [f.dir, f.up, cross(f.dir, f.up)];
    const lo = axes.map((a) => Math.min(...f.hull.map((h) => dot(h, a))) - G - 1e-9);
    const hi = axes.map((a) => Math.max(...f.hull.map((h) => dot(h, a))) + G + 1e-9);
    for (const [, cv] of parts(p))
      each(cv, (x, y, z) => {
        if (cv.markAt(x, y, z) !== f.bone) return;
        const w = toRig(centre(x, y, z));
        const q: V3 = [w[0] - rest[0], w[1] - rest[1], w[2] - rest[2]];
        if (axes.some((a, i) => dot(q, a) < lo[i] || dot(q, a) > hi[i])) outside++;
      });
  }
  return outside;
}

describe('part marks', () => {
  it('every painted grain is marked, for every style × team, the plain body and the dummy', () => {
    for (const style of [...STYLES, undefined])
      for (const team of [0, 1]) {
        const p = paint(style, team, false);
        for (const [part, cv] of parts(p)) each(cv, (x, y, z) => expect(boneOf(part, x, y, z, cv.markAt(x, y, z)).marked, `${style} ${team} ${part} ${x},${y},${z}`).toBe(true));
      }
    const d = paint(undefined, 0, true);
    for (const [part, cv] of parts(d)) each(cv, (x, y, z) => expect(dummyBoneOf(part, x, y, cv.markAt(x, y, z)).marked).toBe(true));
  }, 30000); // heavy: builds every look; slow under a loaded machine
  it('weapons go to their bones', () => {
    const g = paint('guardian', 0, false);
    for (const k of g.arm.weaponKeys) { const [x, y, z] = k.split(',').map(Number); expect(g.arm.markAt(x, y, z)).toBe('weaponR'); }
    for (const k of g.off.weaponKeys) { const [x, y, z] = k.split(',').map(Number); expect(g.off.markAt(x, y, z)).toBe('weaponL'); }
    expect(bonesOf('vanguard').n.weaponL ?? 0).toBe(0);
    const r = paint('ranger', 0, false);
    for (const k of r.arm.weaponKeys) { const [x, y, z] = k.split(',').map(Number); expect(r.arm.markAt(x, y, z)).toBe('arrowNock'); }
    for (const k of r.off.weaponKeys) { const [x, y, z] = k.split(',').map(Number); expect(r.off.markAt(x, y, z)).toBe('weaponL'); }
    expect(r.torso.markAt(-2, 46, -12)).toBe('prop'); // the quiver's middle
    for (const s of ['pyromancer', 'frostbinder', 'stormcaller']) expect(Object.keys(bonesOf(s).n)).toContain('weaponR');
  });
  it('robe front, legs and skirts', () => {
    const py = paint('pyromancer', 0, false);
    let zf = -99; each(py.torso, (x, y, z) => { if (x === 0 && y === 25) zf = Math.max(zf, z); });
    expect(py.torso.markAt(0, 25, zf)).toBe('skirtF');
    const v = paint('vanguard', 0, false);
    expect([v.torso.markAt(-3, 2, 0), v.torso.markAt(-3, 10, 0), v.torso.markAt(-3, 17, 0), v.torso.markAt(3, 17, 0)]).toEqual(['footR', 'shinR', 'thighR', 'thighL']);
    expect(paint('guardian', 0, false).torso.markAt(-3, 16, 0)).toBe('shinR'); // greaves
    expect(skirtBone(0, 25, 9)).toBe('hips');
    expect(skirtBone(-3, 25, 0)).toBe('thighR');
    expect(skirtBone(9, 25, 0)).toBe('skirtL');
    expect(robeBone(0, 25, 8)).toBe('skirtF');
    expect(robeBone(2, 25, -9)).toBe('skirtB');
    expect(robeBone(-11, 25, 0)).toBe('skirtR');
    // the front and back panels run round to the sides, the side panels are narrow strips (|z + 0.5| < 3)
    expect(robeBone(-11, 25, 3)).toBe('skirtF');
    expect(robeBone(11, 25, -4)).toBe('skirtB');
    expect(robeBone(11, 25, 2)).toBe('skirtL');
    expect(robeBone(-11, 25, -3)).toBe('skirtR');
    expect(robeBone(7, 25, 2)).toBe('skirtF');
    expect(robeBone(-3, 10, 0)).toBe('shinR');
    expect(robeBone(0, 25, 0)).toBe('hips');
    expect(robeBone(0, 12, 2)).toBe('skirtF');
    expect(robeBone(0, 12, -2)).toBe('skirtB');
  });
  it('per-part spot checks: wraps, sleeves, pauldrons, heads, skirts', () => {
    // infiltrator shin wraps above the knee row still ride the shin
    const inf = paint('infiltrator', 0, false);
    expect([inf.torso.markAt(-3, 18, 0), inf.torso.markAt(3, 15, 0), inf.torso.markAt(-3, 17, 0)]).toEqual(['shinR', 'shinL', 'thighR']);
    // caster sleeve cuffs (T3a)
    expect([paint('pyromancer', 0, false).arm.markAt(-14, 41, 0), paint('pyromancer', 0, false).off.markAt(14, 41, 0)]).toEqual(['forearmR', 'forearmL']);
    expect(paint('frostbinder', 0, false).arm.markAt(-14, 42, 0)).toBe('forearmR');
    expect(paint('stormcaller', 0, false).off.markAt(14, 41, 0)).toBe('forearmL');
    // pauldrons and shoulder capes ride the chest (T3a)
    expect(paint('guardian', 0, false).torso.markAt(-17, 59, 0)).toBe('chest');
    expect(paint('vanguard', 1, false).torso.markAt(20, 61, 0)).toBe('chest');
    expect(paint('stormcaller', 0, false).torso.markAt(-15, 57, 0)).toBe('chest');
    // heads, hats, helmets, crests
    expect(paint('pyromancer', 0, false).torso.markAt(0, 95, -3)).toBe('head');
    expect(paint('guardian', 0, false).torso.markAt(0, 85, -2)).toBe('head');
    expect(paint('vanguard', 0, false).torso.markAt(2, 74, -10)).toBe('head'); // headband end
    expect(paint(undefined, 0, true).torso.markAt(0, 61, 0)).toBe('head'); // the dummy's neck tie
    // skirts and robes split
    expect(paint('guardian', 0, false).torso.markAt(-10, 28, 0)).toBe('skirtR');
    expect(paint('ranger', 0, false).torso.markAt(9, 26, 0)).toBe('skirtL');
    expect(paint('frostbinder', 0, false).torso.markAt(0, 25, -8)).toBe('skirtB');
    expect(paint('stormcaller', 0, false).torso.markAt(12, 20, 0)).toBe('skirtL');
    // the shield's grip strap stays with the hand
    expect(paint('guardian', 0, false).off.markAt(14, 38, 6)).toBe('handL');
  });
  it('row fallback and majority', () => {
    expect(rowBone('torso', -1, 3, 0)).toBe('footR');
    expect(rowBone('torso', 1, 43, 0)).toBe('hips');
    expect(rowBone('torso', 1, 51, 0)).toBe('spine');
    expect(rowBone('off', 14, 48, 0)).toBe('upperArmL');
    expect(rowBone('arm', -14, 40, 0)).toBe('handR');
    expect(rowBone('staff', -14, 90, 0)).toBe('weaponR');
    expect(majorityBone([3, 3, 5, 5, 7])).toBe(3);
    expect(majorityBone([9, 2, 9])).toBe(9);
  });
  it('unmarked grains fall back to rows; dummy fallback', () => {
    expect(boneOf('torso', -3, 10, 0, undefined)).toEqual({ bone: 'shinR', marked: false });
    expect(boneOf('arm', -14, 50, 0, 'post')).toEqual({ bone: 'upperArmR', marked: false });
    expect(boneOf('off', 14, 50, 0, 'weaponL')).toEqual({ bone: 'weaponL', marked: true });
    expect(dummyBoneOf('arm', -14, 50, undefined)).toEqual({ bone: 'armR', marked: false });
    expect(dummyBoneOf('off', 14, 50, undefined)).toEqual({ bone: 'armL', marked: false });
    expect(dummyBoneOf('torso', 0, 2, undefined)).toEqual({ bone: 'root', marked: false });
    expect(dummyBoneOf('torso', 9, 60, undefined)).toEqual({ bone: 'head', marked: false });
    expect(dummyBoneOf('torso', 10, 60, undefined)).toEqual({ bone: 'post', marked: false });
    expect(dummyBoneOf('torso', 0, 30, 'post')).toEqual({ bone: 'post', marked: true });
    const d = paint(undefined, 0, true);
    expect([d.torso.markAt(0, 1, 0), d.torso.markAt(0, 30, 0), d.arm.markAt(-14, 50, 0), d.off.markAt(14, 50, 0)]).toEqual(['root', 'post', 'armR', 'armL']);
  });
  it('the glow is not marked (separate mesh) and the weapon frames cover the painted weapon grains', () => {
    const py = paint('pyromancer', 0, false);
    let n = 0; each(py.staff!.glow!.cv, (x, y, z) => { n++; expect(py.staff!.glow!.cv.markAt(x, y, z)).toBeUndefined(); });
    expect(n).toBeGreaterThan(0);
    // every grain marked to a weapon bone lies within 1 grain of its frame's hull box (bone space, frame axes)
    for (const style of STYLES) expect(weaponCoverage(style), style).toBe(0);
  });
});
