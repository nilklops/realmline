import * as THREE from 'three/webgpu';
import { pickaxeGeometry } from './anim/pickaxe';
import { TOOL_IDS, toolGeometry } from './anim/tools';
import { describe, expect, it, vi } from 'vitest';
import { Rig } from './actors';
import { type ActorRig, makeRig, refreshRig, rigOutdated } from './rigs';
import { isCachedSkinGeometry } from './anim/skin';
import { SkinRig } from './anim/skinrig';
import { STYLES, burnFlameGeometry } from './voxchars';
import { skill } from './master';
import { ProjectileLayer } from './projectiles';
import { Kind, readPlayerMeta } from './protocol';
import { TelegraphLayer } from './telegraph';
import { moteGeometry, summonModel } from './voxsummons';
import { SUMMON_TYPES } from './master';

describe('GPU resource teardown', () => {
  it('projectiles share geometry/material and free them once', () => {
    const geoDispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const matDispose = vi.spyOn(THREE.Material.prototype, 'dispose');
    const L = new ProjectileLayer();
    for (let i = 1; i <= 200; i++) L.add(i, skill(i % 2 ? 'ice_bolt' : 'basic_bow'), [0, 1, 0], [0, 0, -60], 0);
    expect(L.count).toBe(200);
    expect(L.shared).toEqual({ geometries: 2, materials: 2, halos: 1 });
    for (let i = 1; i <= 100; i++) L.remove(i); // projEnd path
    L.update(10_000); // the rest expire
    expect(L.count).toBe(0);
    // only the crystal's instanced halo stays (hidden, no draw) until dispose
    expect(L.group.children.map((o) => [o.name, o.visible])).toEqual([['halo-crystal', false]]);
    // more projectiles reuse the same resources
    L.add(500, skill('ice_bolt'), [0, 1, 0], [0, 0, -60], 0);
    expect(L.shared).toEqual({ geometries: 2, materials: 2, halos: 1 });
    geoDispose.mockClear();
    matDispose.mockClear();
    L.dispose();
    expect(geoDispose).toHaveBeenCalledTimes(3); // 2 heads + 1 halo
    expect(matDispose).toHaveBeenCalledTimes(3);
    expect(L.group.children.length).toBe(0);
    geoDispose.mockRestore();
    matDispose.mockRestore();
  });

  it('a rig frees its own geometry and every material exactly once, and leaves the shared models cached', () => {
    // every style and the dummy: staffs, glows and halo sprites included
    const kinds: [string | undefined, boolean][] = [...STYLES.map((s): [string, boolean] => [s, false]), [undefined, true]];
    for (const [style, dummy] of kinds) {
      const rig = makeRig(1, style, dummy);
      const geos = new Set<THREE.BufferGeometry>(), mats = new Set<THREE.Material>();
      for (const o of [rig.root, rig.shadow]) {
        o.traverse((x) => {
          const m = x as THREE.Mesh;
          if (m.geometry) geos.add(m.geometry);
          if (m.material) mats.add(m.material as THREE.Material);
        });
      }
      // shared: the cached skin geometries (body fine and coarse, glow), the burn flame, the pickaxe and the P2 tools, and
      // three.js's one quad geometry for every Sprite
      const quad = new THREE.Sprite().geometry;
      const isShared = (g: THREE.BufferGeometry) => isCachedSkinGeometry(g) || g === burnFlameGeometry() || g === quad || g === pickaxeGeometry() || TOOL_IDS.some((t) => g === toolGeometry(t));
      const shared = new Set([...geos].filter(isShared));
      const gd = new Map<unknown, number>(), md = new Map<unknown, number>();
      for (const g of geos) g.addEventListener('dispose', () => gd.set(g, (gd.get(g) ?? 0) + 1));
      for (const m of mats) m.addEventListener('dispose', () => md.set(m, (md.get(m) ?? 0) + 1));
      rig.dispose();
      expect(geos.size, `${style}`).toBeGreaterThanOrEqual(3);
      expect(mats.size, `${style}`).toBeGreaterThanOrEqual(3);
      // every geometry is either the rig's own (freed once) or a shared cached one (kept)
      for (const g of geos) expect(gd.get(g) ?? 0, `${style} ${g.type}`).toBe(shared.has(g) ? 0 : 1);
      expect([...geos].filter((g) => !shared.has(g)).length, `${style}`).toBeGreaterThan(0);
      expect(md.size, `${style}`).toBe(mats.size);
      expect([...md.values()].every((n) => n === 1), `${style}`).toBe(true);
    }
  });

  it('a summon rig frees every material it owns once and leaves the shared summon models cached', () => {
    for (const id of SUMMON_TYPES) {
      const rig = new Rig(0, undefined, false, id);
      expect(rig.summon).toBe(id);
      expect(rig.height).toBe(summonModel(id, 0, false).height);
      const geos = new Set<THREE.BufferGeometry>(), mats = new Set<THREE.Material>();
      for (const o of [rig.root, rig.shadow])
        o.traverse((x) => {
          const m = x as THREE.Mesh;
          if (m.geometry) geos.add(m.geometry);
          if (m.material) for (const k of Array.isArray(m.material) ? m.material : [m.material]) mats.add(k);
        });
      const shared = new Set<THREE.BufferGeometry>([burnFlameGeometry(), moteGeometry()]);
      for (const coarse of [false, true]) {
        const m = summonModel(id, 0, coarse);
        for (const g of [m.torso, m.arm, m.offArm, m.staff?.geo, m.glow?.geo, m.translucent, ...(m.legs ?? []).map((l) => l.geo)]) if (g) shared.add(g);
      }
      // the parts drawn are the summon's (not a character's)
      const fine = summonModel(id, 0, false);
      expect(geos.has(fine.torso), id).toBe(true);
      for (const l of fine.legs ?? []) expect(geos.has(l.geo), id).toBe(true);
      if (fine.translucent) expect(geos.has(fine.translucent), id).toBe(true);
      const gd = new Map<unknown, number>(), md = new Map<unknown, number>();
      for (const g of geos) g.addEventListener('dispose', () => gd.set(g, (gd.get(g) ?? 0) + 1));
      for (const m of mats) m.addEventListener('dispose', () => md.set(m, (md.get(m) ?? 0) + 1));
      rig.dispose();
      for (const g of geos) expect(gd.get(g) ?? 0, `${id} ${g.type}`).toBe(shared.has(g) ? 0 : 1);
      expect(md.size, id).toBe(mats.size);
      expect([...md.values()].every((n) => n === 1), id).toBe(true);
      // the cache still hands out the same models
      expect(summonModel(id, 0, false)).toBe(fine);
    }
  });

  it('the moving range preview and a following telegraph rewrite vertices instead of new geometry', () => {
    const T = new TelegraphLayer((x) => x * 0.1);
    const sk = skill('arrow_rain')!;
    const shapes = (x: number) => [
      { kind: 'ring' as const, x, z: 0, r: sk.range_m, width: 0.12 },
      { kind: 'disc' as const, x: x + 10, z: 5, r: sk.radius_or_half_width_m },
    ];
    T.preview(shapes(0), '#ffffff');
    const made = T.stats.created;
    for (let i = 1; i < 50; i++) T.preview(shapes(i * 0.3), '#ffffff');
    expect(T.stats.created).toBe(made);
    let cx = 0;
    T.add('c', [{ kind: 'cone', x: 0, z: 0, yaw: 0, angleDeg: 75, range: 3 }], '#ff0000', 0, 1000, 'self', () => ({ x: cx, z: 0 }));
    const made2 = T.stats.created;
    for (let i = 0; i < 20; i++) {
      cx += 0.5;
      T.update(i * 10, 0);
    }
    expect(T.stats.created).toBe(made2);
    T.update(2000, 0); // expired: freed
    expect(T.stats.disposed).toBe(made2 - made);
  });
});

describe('remote rigs', () => {
  it('a rig made from a snapshot before its player message is rebuilt with the style', () => {
    // snapshot first: no roster entry yet, so no style
    const rig = makeRig(1, undefined, false);
    expect(rigOutdated(rig, { team: 1, kind: Kind.Infantry, style: 'ranger' }, Kind.Dummy)).toBe(true);
    const fixed = makeRig(1, 'ranger', false);
    expect(rigOutdated(fixed, { team: 1, kind: Kind.Infantry, style: 'ranger' }, Kind.Dummy)).toBe(false);
    // dummies have no style
    expect(rigOutdated(makeRig(0, undefined, true), { team: 0, kind: Kind.Dummy }, Kind.Dummy)).toBe(false);
  });

  it('a summon or unsummon (only `summon` differs) rebuilds the rig', () => {
    // summoned: the player message drops the style (readPlayerMeta) and names the summon
    const foot = makeRig(1, 'ranger', false);
    expect(rigOutdated(foot, { team: 1, kind: Kind.Summon, summon: 'cavalier' }, Kind.Dummy)).toBe(true);
    const cav = makeRig(1, undefined, false, 'cavalier');
    expect(rigOutdated(cav, { team: 1, kind: Kind.Summon, summon: 'cavalier' }, Kind.Dummy)).toBe(false);
    expect(rigOutdated(cav, { team: 1, kind: Kind.Summon, summon: 'war_spirit' }, Kind.Dummy)).toBe(true);
    // the same style either side: only the summon differs
    expect(rigOutdated(makeRig(1, 'ranger', false, 'cavalier'), { team: 1, kind: Kind.Infantry, style: 'ranger' }, Kind.Dummy)).toBe(true);
    // back on foot: rebuilt with the infantry style, never style-less
    expect(rigOutdated(cav, { team: 1, kind: Kind.Infantry, style: 'ranger' }, Kind.Dummy)).toBe(true);
  });
});

describe('range preview follows the selected slot', () => {
  it('switching skills in place redraws the new shape', () => {
    const T = new TelegraphLayer(() => 0);
    const extent = () => {
      let maxD = 0;
      let n = 0;
      T.group.traverse((o) => {
        const g = (o as THREE.Mesh).geometry;
        if (!g || !o.visible) return;
        const a = g.getAttribute('position');
        for (let i = 0; i < a.count; i++) maxD = Math.max(maxD, Math.hypot(a.getX(i), a.getZ(i)));
        n += a.count;
      });
      return { maxD, n };
    };
    const seq = [
      { shape: { kind: 'cone' as const, x: 0, z: 0, yaw: 0, angleDeg: 75, range: 3 }, r: 3 },
      { shape: { kind: 'cone' as const, x: 0, z: 0, yaw: 0, angleDeg: 60, range: 8 }, r: 8 },
      { shape: { kind: 'rect' as const, x: 0, z: 0, yaw: 0, length: 16, halfWidth: 0.6 }, r: Math.hypot(16, 0.6) },
      { shape: { kind: 'ring' as const, x: 0, z: 0, r: 20, width: 0.12 }, r: 20 },
      { shape: { kind: 'ring' as const, x: 0, z: 0, r: 26, width: 0.12 }, r: 26 },
    ];
    for (const { shape, r } of seq) {
      T.preview([shape], '#ffffff');
      expect(extent().maxD).toBeCloseTo(r, 3);
    }
    // the 60° cone: no vertex beyond ±30°
    T.preview([seq[1].shape], '#ffffff');
    T.group.traverse((o) => {
      const g = (o as THREE.Mesh).geometry;
      if (!g) return;
      const a = g.getAttribute('position');
      for (let i = 0; i < a.count; i++) {
        const d = Math.hypot(a.getX(i), a.getZ(i));
        if (d > 1e-3) expect((Math.acos(Math.min(1, -a.getZ(i) / d)) * 180) / Math.PI).toBeLessThanOrEqual(30 + 1e-3);
      }
    });
  });
});

describe('rigs rebuilt on a summon and back', () => {
  const owned = (rig: ActorRig) => {
    const mats = new Set<THREE.Material>();
    for (const o of [rig.root, rig.shadow])
      o.traverse((x) => {
        const m = x as THREE.Mesh;
        if (m.material) for (const k of Array.isArray(m.material) ? m.material : [m.material]) mats.add(k);
      });
    return mats;
  };
  const freedAll = (mats: Set<THREE.Material>) => {
    const n = new Map<THREE.Material, number>();
    for (const m of mats) m.addEventListener('dispose', () => n.set(m, (n.get(m) ?? 0) + 1));
    return () => mats.size > 0 && [...mats].every((m) => n.get(m) === 1);
  };

  for (const who of ['self', 'remote'] as const) {
    it(`${who}: summoning and coming back rebuilds the rig twice and frees the old rigs' materials`, () => {
      const scene = new THREE.Scene();
      // self on foot keeps its welcome style; a remote's player message carries it
      let rig = makeRig(1, 'ranger', false);
      scene.add(rig.root, rig.shadow);
      let rebuilt = 0;
      const step = (meta: { team: number; kind: number; style?: string; summon?: string }) => {
        const before = rig;
        const freed = freedAll(owned(before));
        rig = refreshRig(scene, rig, meta, Kind.Dummy);
        if (rig !== before) {
          rebuilt++;
          expect(freed(), `${who} ${meta.summon ?? meta.style}`).toBe(true);
        }
        expect(scene.children).toEqual([rig.root, rig.shadow]);
      };
      step(readPlayerMeta({ name: 'x', team: 1, kind: Kind.Summon, style: 'ranger', summon: 'cavalier' }));
      expect(rig.summon).toBe('cavalier');
      expect(rig.height).toBeGreaterThan(2.3);
      // the same message again (a resend) changes nothing
      step(readPlayerMeta({ name: 'x', team: 1, kind: Kind.Summon, style: 'ranger', summon: 'cavalier' }));
      step(readPlayerMeta({ name: 'x', team: 1, kind: Kind.Infantry, style: 'ranger' }));
      expect(rig.summon).toBeUndefined();
      expect(rig.style).toBe('ranger');
      expect(rebuilt).toBe(2);
    });
  }

  it('refreshRig through makeRig, infantry to summon and back, frees each old rig once and disposes each replaced rig once', () => {
    const skinDispose = vi.spyOn(SkinRig.prototype, 'dispose');
    const rigDispose = vi.spyOn(Rig.prototype, 'dispose');
    try {
      const scene = new THREE.Scene();
      let rig = makeRig(0, 'guardian', false);
      expect(rig).toBeInstanceOf(SkinRig);
      scene.add(rig.root, rig.shadow);
      const first = rig, firstFreed = freedAll(owned(first));
      rig = refreshRig(scene, rig, { team: 0, kind: Kind.Summon, summon: 'cavalier' }, Kind.Dummy);
      expect(rig).toBeInstanceOf(Rig);
      expect(firstFreed()).toBe(true);
      const second = rig, secondFreed = freedAll(owned(second));
      rig = refreshRig(scene, rig, { team: 0, kind: Kind.Infantry, style: 'guardian' }, Kind.Dummy);
      expect(rig).toBeInstanceOf(SkinRig);
      expect(secondFreed()).toBe(true);
      expect(scene.children).toEqual([rig.root, rig.shadow]);
      expect(skinDispose).toHaveBeenCalledTimes(1);
      expect(skinDispose.mock.contexts[0]).toBe(first);
      expect(rigDispose).toHaveBeenCalledTimes(1);
      expect(rigDispose.mock.contexts[0]).toBe(second);
    } finally {
      skinDispose.mockRestore();
      rigDispose.mockRestore();
    }
  });
});
