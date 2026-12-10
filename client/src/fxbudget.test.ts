import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { FxBudget, fxBudgetWanted, fxTier } from './fxbudget';
import { FXT, PFX, skill } from './master';
import { ElementFx, IMPACT_COUNTS } from './elemfx';
import { FxPools } from './fxpool';
import { FxLayer } from './fx';
import { HitFx, PreStopLedger, type HitBody, type HitWorld } from './hitfx';
import { CameraFeel } from './camfeel';
import { StatusFx } from './statusfx';
import { ProjectileLayer } from './projectiles';
import type { ActorRig } from './rigs';

const B = FXT.budget;

describe('fxTier: the bands', () => {
  it('mine are always full', () => {
    for (const k of ['hit', 'impact', 'cast', 'barrage', 'status', 'proj'] as const) expect(fxTier('self', 500, k)).toBe('full');
  });
  it('allies and enemies: full, lite, mark, none by distance', () => {
    for (const who of ['ally', 'enemy'] as const) {
      expect(fxTier(who, B.full_m, 'cast')).toBe('full');
      expect(fxTier(who, B.full_m + 0.1, 'cast')).toBe('lite');
      expect(fxTier(who, B.lite_m, 'cast')).toBe('lite');
      expect(fxTier(who, B.lite_m + 0.1, 'cast')).toBe('mark');
      expect(fxTier(who, B.mark_m, 'cast')).toBe('mark');
      expect(fxTier(who, B.mark_m + 0.1, 'cast')).toBe('none');
    }
  });
  it('my target stays full through the lite band', () => {
    expect(fxTier('target', B.target_full_m, 'cast')).toBe('full');
    expect(fxTier('target', B.target_full_m, 'hit')).toBe('full');
    expect(fxTier('target', B.mark_m, 'cast')).toBe('mark');
  });
  it('a barrage landing keeps its mark to info_m (gameplay information)', () => {
    expect(fxTier('enemy', B.info_m, 'barrage')).toBe('mark');
    expect(fxTier('enemy', B.info_m + 0.1, 'barrage')).toBe('none');
    expect(fxTier('enemy', B.info_m, 'cast')).toBe('none');
    expect(B.info_m).toBeGreaterThanOrEqual(70);
    // the enemy area telegraphs keep theirs as far
    expect(FXT.tg.enemy_area_m).toBeGreaterThanOrEqual(B.info_m);
  });
  it("others' hits on others: lite at most, and only within the lite band", () => {
    expect(fxTier('other', 0, 'hit')).toBe('lite');
    expect(fxTier('other', B.lite_m, 'hit')).toBe('lite');
    expect(fxTier('other', B.lite_m + 0.1, 'hit')).toBe('none');
  });
  it('the bands are ordered', () => {
    expect(B.full_m).toBeLessThan(B.lite_m);
    expect(B.lite_m).toBeLessThan(B.mark_m);
    expect(B.mark_m).toBeLessThanOrEqual(B.info_m);
  });
});

describe('FxBudget', () => {
  it('caps the full effects of others per frame: over budget they are lite, then marks; mine never', () => {
    const b = new FxBudget();
    b.frame(0, 0, 0);
    const got = Array.from({ length: B.frame_full + B.frame_lite + 3 }, () => b.tier('enemy', 1, 0, 'cast'));
    expect(got.filter((t) => t === 'full')).toHaveLength(B.frame_full);
    expect(got.filter((t) => t === 'lite')).toHaveLength(B.frame_lite);
    expect(got.filter((t) => t === 'mark')).toHaveLength(3);
    expect(b.tier('self', 1, 0, 'cast')).toBe('full');
    // the next frame refills
    b.frame(16, 0, 0);
    expect(b.tier('ally', 1, 0, 'cast')).toBe('full');
  });
  it('caps them per second too', () => {
    const b = new FxBudget({ ...B, frame_full: 1000, frame_lite: 1000 });
    b.frame(0, 0, 0);
    const n = B.sec_full + 5;
    const got = Array.from({ length: n }, () => b.tier('enemy', 1, 0, 'cast'));
    expect(got.filter((t) => t === 'full')).toHaveLength(B.sec_full);
    b.frame(999, 0, 0);
    expect(b.tier('enemy', 1, 0, 'cast')).toBe('lite');
    b.frame(1000, 0, 0);
    expect(b.tier('enemy', 1, 0, 'cast')).toBe('full');
  });
  it('the budget never drops a mark: a barrage far off stays a mark', () => {
    const b = new FxBudget({ ...B, frame_full: 0, frame_lite: 0 });
    b.frame(0, 0, 0);
    expect(b.tier('enemy', 65, 0, 'barrage')).toBe('mark');
    expect(b.tier('enemy', 1, 0, 'cast')).toBe('mark');
  });
  it('measures from me: frame() moves the centre', () => {
    const b = new FxBudget();
    b.frame(0, 100, 100);
    expect(b.tier('enemy', 100, 100 + B.lite_m + 1, 'cast')).toBe('mark');
    expect(b.dist(103, 104)).toBeCloseTo(5);
  });
  it('lights: at most `lights` a frame, the nearest of the last frame', () => {
    const b = new FxBudget();
    b.frame(0, 0, 0);
    const ds = [40, 30, 20, 10, 5, 2, 1];
    // first frame: no cut yet, the first `lights` requests win
    expect(ds.map((d) => b.light(d, 0)).filter(Boolean)).toHaveLength(B.lights);
    b.frame(16, 0, 0);
    // the cut is now the lights-th nearest of those (5 m): the far ones lose their light even when asked first
    const got = ds.map((d) => b.light(d, 0));
    expect(got).toEqual(ds.map((d) => d <= [...ds].sort((a, c) => a - c)[B.lights - 1]));
  });
  it('off: everything full and lit, still counted; stats per whole second', () => {
    const b = new FxBudget();
    b.enabled = false;
    b.frame(0, 0, 0);
    for (let i = 0; i < 50; i++) expect(b.tier('enemy', 300, 0, 'hit')).toBe('full');
    for (let i = 0; i < 9; i++) expect(b.light(300, 0)).toBe(true);
    expect(b.stats().perSec.full).toBe(0); // the second is not over
    b.frame(1000, 0, 0);
    expect(b.stats()).toMatchObject({ on: false, perSec: { full: 50, lite: 0, mark: 0, none: 0 }, lightsPerSec: 9 });
  });
  it('counts the tiers, the downgrades and the status looks', () => {
    const b = new FxBudget();
    b.frame(0, 0, 0);
    for (let i = 0; i < B.frame_full + 2; i++) b.tier('enemy', 1, 0, 'cast');
    b.tier('enemy', 500, 0, 'cast');
    b.statusTier('enemy', 1, 0);
    b.statusTier('ally', B.lite_m + 1, 0);
    b.frame(1000, 0, 0);
    const s = b.stats();
    expect(s.perSec).toEqual({ full: B.frame_full, lite: 2, mark: 0, none: 1 });
    expect(s.downPerSec).toBe(2);
    expect(s.status).toEqual({ full: 1, lite: 0, mark: 1, none: 0 });
  });
  it('?fxbudget=0 turns it off', () => {
    expect(fxBudgetWanted('')).toBe(true);
    expect(fxBudgetWanted('?fxbudget=0')).toBe(false);
    expect(fxBudgetWanted('?a=1&fxbudget=1')).toBe(true);
  });
});

describe('the lite path of each effect', () => {
  it('pools: lite keeps 1 in lite_keep cubes, shorter', () => {
    const P = new FxPools();
    P.lite(true);
    const s = { pos: [0, 1, 0] as const, vel: [0, 0, 0] as const, size: 0.1, life: 1, colour: new THREE.Color() };
    for (let i = 0; i < 30; i++) P.add.spawn(s);
    P.lite(false);
    expect(P.add.live).toBe(Math.ceil(30 / B.lite_keep));
    // shorter: gone after lite_life s
    P.step(0, B.lite_life + 0.01, () => -10);
    expect(P.add.live).toBe(0);
  });
  it('ElementFx impact: lite has no flash and fewer cubes; mark one cube; none nothing', () => {
    const sk = skill('ice_bolt')!, n = IMPACT_COUNTS.shards;
    const run = (tier: 'full' | 'lite' | 'mark' | 'none') => {
      const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => 0);
      E.impact(sk, [0, 1, 0], 0, tier);
      return P.lit.live + P.add.live;
    };
    expect(run('full')).toBe(n.lit + n.add + PFX.flash.n);
    expect(run('lite')).toBeLessThanOrEqual(Math.ceil(n.lit / B.lite_keep) + Math.ceil(n.add / B.lite_keep) + 1);
    expect(run('lite')).toBeGreaterThan(0);
    expect(run('mark')).toBe(1);
    expect(run('none')).toBe(0);
  });
  it('ElementFx impact: a full one without a light slot loses its flash', () => {
    const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => 0), b = new FxBudget({ ...B, lights: 0 });
    E.budget = b;
    b.frame(0, 0, 0);
    E.impact(skill('fire_bolt'), [0, 1, 0], 0, 'full');
    expect(P.add.live).toBe(IMPACT_COUNTS.embers.add);
  });
  it('ElementFx cast: lite spawns fewer cubes and no glint light; mark one flash; none nothing', () => {
    const sk = skill('frost_wave')!;
    const run = (tier: 'full' | 'lite' | 'mark' | 'none') => {
      const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => 0);
      E.cast(sk, { x: 0, y: 0, z: 0, yaw: 0 }, 0, 'self', undefined, tier);
      let spawned = 0;
      for (let t = 0; t <= 3000; t += 16) {
        E.update(t, t);
        spawned = P.lit.spawned + P.add.spawned;
      }
      return spawned;
    };
    const full = run('full'), lite = run('lite');
    expect(lite).toBeGreaterThan(0);
    expect(lite).toBeLessThanOrEqual(Math.ceil(full / B.lite_keep) + 4);
    expect(run('mark')).toBe(1);
    expect(run('none')).toBe(0);
  });
  it('ElementFx: a barrage far off is one flash at its landing', () => {
    const sk = skill('arrow_rain')!;
    const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => 0);
    E.cast(sk, { x: 5, y: 0, z: 5, yaw: 0 }, 0, 'self', undefined, 'mark');
    E.update(sk.startup_ms + (sk.land_ms ?? 0) - 1, 0);
    expect(P.add.spawned).toBe(0);
    E.update(sk.startup_ms + (sk.land_ms ?? 0), 0);
    expect(P.add.spawned).toBe(1);
  });

  const fakeRig = () => ({ flash: vi.fn(), addHitStop: vi.fn(), weaponPoints: () => 0 }) as unknown as ActorRig;
  const body = (o: Partial<HitBody>): HitBody => ({ rig: fakeRig(), kind: 'player', self: false, team: 1, pos: [0, 0, 0], action: null, ...o });
  const world = (bodies: Record<number, HitBody>): HitWorld => ({
    now: 10_000, serverNow: 500_100, drawT: 500_000, camPos: [0, 3, 6], meId: 1, body: (id) => bodies[id] ?? null,
    building: () => null, impact: () => null, groundAt: () => 0,
  });
  it('HitFx: lite fewer cubes and no burst; mark one burst core; none none; the body flash always', () => {
    const run = (tier: 'full' | 'lite' | 'mark' | 'none') => {
      const P = new FxPools(), fx = new HitFx(P, new CameraFeel(), { shake: vi.fn() }, new PreStopLedger(), null);
      const R = body({}), w = world({ 2: R, 3: body({ team: 0, pos: [0, 0, -1.5] }) });
      fx.hit({ src: 3, dst: 2, skill: 'axe_strike' }, skill('axe_strike'), w, tier);
      fx.update({ ...w, now: w.now + 1000 });
      expect(R.rig.flash).toHaveBeenCalled();
      return P.lit.spawned + P.add.spawned;
    };
    const full = run('full');
    expect(full).toBe(FXT.debris[1] + FXT.hit.sparks[1] + FXT.hit.burst.n[1]);
    expect(run('lite')).toBeLessThanOrEqual(Math.ceil((FXT.debris[1] + FXT.hit.sparks[1]) / B.lite_keep) + 1);
    expect(run('mark')).toBe(1);
    expect(run('none')).toBe(0);
  });
  it('StatusFx: lite fewer cubes; beyond the lite band an icon only (one cube per status), no pop', () => {
    const run = (tier: 'full' | 'lite' | 'mark' | 'none') => {
      const P = new FxPools(), S = new StatusFx(P);
      S.set(1, 'snare', true, 0);
      S.set(1, 'poison', true, 0);
      S.update(0, () => [0, 0, 0], () => tier);
      return P.lit.spawned + P.add.spawned;
    };
    const full = run('full');
    expect(run('lite')).toBeLessThanOrEqual(Math.ceil(full / B.lite_keep) + 2);
    expect(run('lite')).toBeGreaterThan(0);
    expect(run('mark')).toBe(2);
    expect(run('none')).toBe(0);
  });
  it('StatusFx: a far snare breaking throws no crystals', () => {
    const P = new FxPools(), S = new StatusFx(P);
    S.set(1, 'snare', true, 0);
    S.update(0, () => [0, 0, 0], () => 'mark');
    const n = P.lit.spawned + P.add.spawned;
    S.set(1, 'snare', false, 50);
    expect(P.lit.spawned + P.add.spawned).toBe(n);
  });
  it('projectiles: lite no halo and a thinner tail; mark a bare head', () => {
    const run = (tier: 'full' | 'lite' | 'mark') => {
      const P = new FxPools(), L = new ProjectileLayer(P);
      L.add(1, skill('fire_bolt'), [0, 1, 0], [0, 0, -30], 0, undefined, undefined, undefined, tier);
      let halo = 0;
      for (let t = 0; t <= 400; t += 16) {
        L.update(t, 0.016);
        halo = Math.max(halo, L.halo('fireball')?.count ?? 0);
      }
      return { cubes: P.add.spawned + P.lit.spawned, halo };
    };
    const full = run('full'), lite = run('lite'), mark = run('mark');
    expect(full.halo).toBe(1);
    expect(lite.halo).toBe(0);
    expect(lite.cubes).toBeLessThanOrEqual(Math.ceil(full.cubes / B.lite_keep) + 1);
    expect(lite.cubes).toBeGreaterThan(0);
    expect(mark).toEqual({ cubes: 0, halo: 0 });
  });
});
