import { describe, expect, it, vi } from 'vitest';
import { STYLES, charModel } from '../voxchars';
import { BONE_NAMES, DUMMY_BONE_NAMES, INFANTRY_BONES, Bone } from './bones';
import type { IdleScheduler } from '../voxsummons';
import { boneGrains, isCachedSkinGeometry, makeSkeleton, skinModel } from './skin';

const kinds: [string | undefined, boolean][] = [...STYLES.map((s): [string, boolean] => [s, false]), [undefined, false], [undefined, true]];

describe('skinned models', { timeout: 120_000 }, () => {
  it('every vertex rides one bone with weight 1; nothing unmarked; within the triangle budget', () => {
    for (const [style, dummy] of kinds)
      for (const team of [0, 1]) {
        const f = skinModel(style, team, dummy, false), c = skinModel(style, team, dummy, true);
        const nb = dummy ? DUMMY_BONE_NAMES.length : BONE_NAMES.length;
        for (const m of [f, c]) {
          const si = m.geometry.getAttribute('skinIndex'), sw = m.geometry.getAttribute('skinWeight');
          for (let i = 0; i < si.count; i++) {
            expect(si.getX(i)).toBeLessThan(nb);
            expect([si.getY(i), si.getZ(i), si.getW(i)]).toEqual([0, 0, 0]);
            expect([sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)]).toEqual([1, 0, 0, 0]);
          }
          expect(m.unmarked, `${style} ${dummy}`).toBe(0);
        }
        expect(f.triangles, `${style}`).toBeLessThan(26000);
        expect(c.triangles, `${style}`).toBeLessThan(f.triangles / 3);
      }
  });
  it('is cached and shared; the geometry counts as cached', () => {
    const a = skinModel('guardian', 0, false, false);
    expect(skinModel('guardian', 0, false, false)).toBe(a);
    expect(isCachedSkinGeometry(a.geometry)).toBe(true);
  });
  it('grain counts add up; the height is the character height', () => {
    for (const [style, dummy] of kinds) {
      const m = skinModel(style, 1, dummy, false);
      const sum = Object.values(m.grainsPerBone).reduce((s, n) => s + n, 0);
      expect(sum).toBe(boneGrains(style, 1, dummy).length);
      expect(m.height).toBe(charModel(style, 1, dummy, false).height);
    }
  });
  it('a caster glow hangs on weaponR, above the head at rest', () => {
    for (const s of ['pyromancer', 'frostbinder', 'stormcaller']) {
      const m = skinModel(s, 0, false, false);
      expect(m.glow, s).toBeDefined();
      expect(INFANTRY_BONES[Bone.weaponR].at[1] + m.glow!.at[1], s).toBeGreaterThan(1.9);
    }
    expect(skinModel('vanguard', 0, false, false).glow).toBeUndefined();
  });
  it('makeSkeleton: rest pose, inverses of the rest', () => {
    const k = makeSkeleton(INFANTRY_BONES);
    expect(k.skeleton.bones.map((b) => b.name)).toEqual([...BONE_NAMES]);
    expect(k.bones.handR.getWorldPosition(new (k.root.position.constructor as any)()).toArray().map((v: number) => +v.toFixed(6)))
      .toEqual(INFANTRY_BONES[Bone.handR].at.map((v) => +v.toFixed(6)));
  });
});

describe('prewarmSkinModels', { timeout: 120_000 }, () => {
  /** a fresh skin module: its model cache starts empty */
  const fresh = async () => {
    vi.resetModules();
    return import('./skin');
  };
  /** a hand-run idle scheduler: runOne() fires the oldest pending callback */
  const fakeIdle = () => {
    let next = 1;
    const pending = new Map<number, () => void>();
    const sched: IdleScheduler = { request: (cb) => (pending.set(next, cb), next++), cancel: (h) => void pending.delete(h) };
    const runOne = () => {
      const [h, cb] = pending.entries().next().value!;
      pending.delete(h);
      cb();
    };
    return { sched, pending, runOne };
  };
  const keys = [false, true].flatMap((coarse) =>
    [0, 1].flatMap((team) => [...STYLES.map((s) => ({ style: s as string | undefined, team, dummy: false, coarse })), { style: undefined, team, dummy: true, coarse }]),
  );

  it('builds 7 styles and the dummy × 2 teams, fine before coarse, one per idle callback, then reports done', async () => {
    const S = await fresh();
    const cached = () => keys.filter((k) => S.skinModelCached(k.style, k.team, k.dummy, k.coarse));
    const f = fakeIdle();
    let done = 0;
    S.prewarmSkinModels(f.sched, () => done++);
    expect(cached()).toEqual([]);
    for (let i = 1; i <= keys.length; i++) {
      f.runOne();
      expect(cached()).toEqual(keys.slice(0, i));
    }
    expect(f.pending.size).toBe(0);
    expect(done).toBe(1);
  });

  it('cancel drops the rest; finishNow builds the rest at once and reports done once', async () => {
    let S = await fresh();
    let f = fakeIdle();
    let done = 0;
    const a = S.prewarmSkinModels(f.sched, () => done++);
    f.runOne();
    a.cancel();
    expect(f.pending.size).toBe(0);
    expect(done).toBe(0);

    S = await fresh();
    f = fakeIdle();
    const b = S.prewarmSkinModels(f.sched, () => done++);
    f.runOne();
    b.finishNow();
    b.finishNow();
    expect(f.pending.size).toBe(0);
    expect(keys.every((k) => S.skinModelCached(k.style, k.team, k.dummy, k.coarse))).toBe(true);
    expect(done).toBe(1);
  });
});

describe('skin meshing', { timeout: 120_000 }, () => {
  it('keeps the faces at the seams between bones (more faces than meshing each canvas whole)', async () => {
    const { paint } = await import('../voxchars');
    const { meshVoxArrays } = await import('../voxcore');
    const p = paint('vanguard', 0, false);
    let whole = 0;
    for (const cv of [p.torso, p.arm, p.off]) whole += meshVoxArrays(cv.g, 0.022, { jitter: 0.05, columns: true, rows: true }).index.length / 3;
    expect(skinModel('vanguard', 0, false, false).triangles).toBeGreaterThan(whole);
  });
  it('refuses a mesh grain other than the paint grain', async () => {
    vi.resetModules();
    const { VOX } = await import('../voxcore');
    const S = await import('./skin');
    const g = VOX.charGrain;
    VOX.charGrain = 0.011;
    try {
      expect(() => S.skinModel('ranger', 0, false, false)).toThrow('skin: VOX.charGrain must equal CHAR_PAINT_GRAIN');
    } finally {
      VOX.charGrain = g;
    }
  });
});
