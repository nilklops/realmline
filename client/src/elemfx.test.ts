import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { AREA_FX, ELEMENT_COLOURS, ElementFx, HAIL_FLIGHT_MS, IMPACT_COUNTS, ORB_COLOUR, SKILL_FX, STORM_CLOUD } from './elemfx';
import { FxPools, VEIL_OPACITY } from './fxpool';
import { FX_MAX_LIVE, FxLayer, skillTint } from './fx';
import { FXT, MASTER, PFX, skill } from './master';
import { skinModel } from './anim/skin';

const infantry = MASTER.skills.filter((s) => s.style_ids.length > 0);

describe('SKILL_FX', () => {
  it('covers every infantry skill, and nothing else', () => {
    expect(infantry).toHaveLength(77); // 67 + the healer's 8 (2026-12-09) + its censer staff's 2
    expect(infantry.filter((s) => !SKILL_FX[s.id]).map((s) => s.id)).toEqual([]);
    expect(Object.keys(SKILL_FX).filter((id) => !infantry.some((s) => s.id === id))).toEqual([]);
  });
  it('every projectile/arc skill has a projectile look, no other skill does', () => {
    for (const s of infantry) expect(!!SKILL_FX[s.id].projectile, s.id).toBe(s.geometry === 'projectile' || s.geometry === 'arc');
  });
  it('the table rows the spec names', () => {
    expect(SKILL_FX.inferno).toMatchObject({ element: 'fire', area: 'fireFan' });
    expect(SKILL_FX.ice_field.area).toBe('groundCrack'); // 霜の帯: a strip along the aim (kits 2026-12-08)
    expect(SKILL_FX.frostfire_cage.area).toBe('icePillars');
    expect(SKILL_FX.storm.area).toBe('stormCloud');
    expect(SKILL_FX.arrow_rain.area).toBe('arrowRain');
    expect(SKILL_FX.searing_edge.blade).toBe('fire');
    expect(SKILL_FX.venom_dash.blade).toBe('poison');
    expect(SKILL_FX.power_cut.violetSparks).toBe(true);
    expect(SKILL_FX.wind_cut.projectile).toBe('crescent');
    expect(SKILL_FX.ice_spear.projectile).toBe('spear');
  });
  it('the crafted skills: their element and an existing look (Task 8)', () => {
    expect(SKILL_FX.flame_slash).toMatchObject({ element: 'fire', blade: 'fire' });
    expect(SKILL_FX.flame_charge).toMatchObject({ element: 'fire', blade: 'fire' });
    expect(SKILL_FX.frost_bash).toMatchObject({ element: 'ice', impact: 'shards' });
    expect(SKILL_FX.slowing_ring).toMatchObject({ element: 'ice', area: 'frostRing' });
    expect(SKILL_FX.venom_blade).toMatchObject({ element: 'poison', blade: 'poison' });
    expect(SKILL_FX.venom_mist).toMatchObject({ element: 'poison', area: 'poisonCloud' });
    expect(SKILL_FX.thunder_arrow).toMatchObject({ element: 'thunder', projectile: 'spark', impact: 'sparks' });
    expect(SKILL_FX.thunder_strike).toMatchObject({ element: 'thunder', area: 'lightningPillar' });
    expect(SKILL_FX.frostfire_bolt).toMatchObject({ projectile: 'crystal', impact: 'embers' });
    expect(SKILL_FX.frostfire_cage).toMatchObject({ element: 'ice', area: 'icePillars' });
    expect(SKILL_FX.thunderice_bolt).toMatchObject({ element: 'thunder', projectile: 'spear' });
    expect(SKILL_FX.thunder_bind).toMatchObject({ element: 'thunder', projectile: 'spark' });
    expect(SKILL_FX.wind_blast).toMatchObject({ element: 'thunder', area: 'dustRing' });
    expect(SKILL_FX.gale_burst.element).toBe('thunder');
    expect(SKILL_FX.gale_burst.area).toBeDefined();
    expect(SKILL_FX.gale_burst.area).not.toBe('stormCloud');
    // every crafted cast that is not a shot schedules something besides the glint (an area, a slash, a wake)
    for (const s of infantry.filter((s) => s.requires_weapon && s.geometry !== 'projectile')) {
      const E = new ElementFx(new FxPools(), new FxLayer(), () => 0);
      E.cast(s, { x: 0, y: 0, z: 0, yaw: 0 }, 0, 'self');
      expect(E.pending, s.id).toBeGreaterThan(1);
    }
  });
  it('the thunder skills of other styles take the thunder tint (their pillar or shot is not a bow colour)', () => {
    for (const id of ['thunder_strike', 'thunder_arrow', 'thunderice_bolt', 'thunder_bind']) expect(skillTint(skill(id)), id).toBe('#bfe4ff');
  });
  it('orb colours are the staff glows', () => {
    for (const st of ['pyromancer', 'frostbinder', 'stormcaller', 'mender'] as const) expect(ORB_COLOUR[st]).toBe(skinModel(st, 0, false, false).glow!.colour);
    expect(Object.keys(ELEMENT_COLOURS).sort()).toEqual(['arcane', 'arrow', 'dark', 'fire', 'ice', 'light', 'martial', 'poison', 'thunder']);
  });
});

describe('ElementFx.impact', () => {
  it('spawns for every infantry projectile skill and stays within the pool caps', () => {
    const pools = new FxPools(), E = new ElementFx(pools, new FxLayer(), () => 0);
    for (const s of infantry.filter((s) => SKILL_FX[s.id].projectile)) {
      const before = pools.lit.live + pools.add.live;
      E.impact(s, [0, 1, 0], 0);
      expect(pools.lit.live + pools.add.live, s.id).toBeGreaterThan(before);
    }
    for (let k = 0; k < 2000; k++) E.impact(infantry[k % infantry.length], [0, 1, 0], k);
    expect(pools.lit.live).toBeLessThanOrEqual(FXT.pool_lit);
    expect(pools.add.live).toBeLessThanOrEqual(FXT.pool_add);
  });
});

describe('impacts read at play distance (ruling 2026-11-30)', () => {
  /** the drawn sizes of the live cubes of a pool after one tiny step */
  const sizes = (P: FxPools, pool: 'lit' | 'add') => {
    P.step(0, 1e-4, () => -100);
    const m = new THREE.Matrix4(), s = new THREE.Vector3(), q = new THREE.Quaternion(), p = new THREE.Vector3(), out: number[] = [];
    const mesh = P[pool].mesh;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      m.decompose(p, q, s);
      if (s.x > 0) out.push(s.x);
    }
    return out;
  };
  it('twice the spec counts', () => {
    expect(IMPACT_COUNTS).toEqual({
      embers: { lit: 0, add: 36 }, shards: { lit: 32, add: 12 }, sparks: { lit: 0, add: 28 }, drops: { lit: 24, add: 0 },
      splinters: { lit: 20, add: 0 }, dust: { lit: 28, add: 0 }, arcane: { lit: 0, add: 24 }, motes: { lit: 0, add: 20 },
    });
  });
  it('every impact spawns its counts plus an additive flash with a big white core', () => {
    for (const id of ['fire_bolt', 'ice_bolt', 'static_bind', 'poison_arrow', 'basic_bow', 'wind_cut', 'basic_magic']) {
      const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => -100), n = IMPACT_COUNTS[SKILL_FX[id].impact];
      E.impact(skill(id), [0, 1, 0], 0);
      expect(P.lit.live, id).toBe(n.lit);
      expect(P.add.live, id).toBe(n.add + PFX.flash.n);
      const add = sizes(P, 'add');
      expect(Math.max(...add), id).toBeGreaterThanOrEqual(PFX.flash.size * 0.99);
    }
  });
  it('impact cubes are impact_size_mul × larger', () => {
    expect(PFX.impact_size_mul).toBeGreaterThanOrEqual(2);
    const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => -100);
    E.impact(skill('basic_bow'), [0, 1, 0], 0);
    // splinters: 1-2 grains in the brief, now 2-4
    expect(Math.min(...sizes(P, 'lit'))).toBeGreaterThanOrEqual(0.022 * PFX.impact_size_mul * 0.99);
  });
});

const at = { x: 0, y: 0, z: 0, yaw: 0 };
describe('ElementFx.cast', () => {
  it('storm bolts at e = 700 + land_ms, then every 300 ms, on the caster clock', () => {
    for (const clock of ['self', 'remote'] as const) {
      const layer = new FxLayer(), E = new ElementFx(new FxPools(), layer, () => 0);
      const pillars = () => (layer as unknown as { items: { spec: { kind: string } }[] }).items.filter((i) => i.spec.kind === 'lightningPillar').length;
      E.cast(skill('storm')!, at, 10_000, clock);
      const tick = (e: number) => E.update(clock === 'self' ? 10_000 + e : 5, clock === 'remote' ? 10_000 + e : 5);
      const L = skill('storm')!.land_ms ?? 0;
      expect(L).toBe(1400);
      tick(L + 699); expect(pillars()).toBe(0);
      tick(L + 700); expect(pillars()).toBe(1);
      tick(L + 1000); expect(pillars()).toBe(2);
      tick(L + 1300); expect(pillars()).toBe(3);
    }
  });
  it('arrow_rain drops 20–30 arrows at its landing (a barrage: S + land_ms)', () => {
    const pools = new FxPools(), E = new ElementFx(pools, new FxLayer(), () => 0);
    const L = skill('arrow_rain')!.land_ms ?? 0;
    expect(L).toBe(1400);
    E.cast(skill('arrow_rain')!, at, 0, 'self');
    E.update(500 + L, 0);
    pools.arrows.step(500 + L + 400);
    expect(pools.arrows.mesh.count).toBeGreaterThanOrEqual(20);
    expect(pools.arrows.mesh.count).toBeLessThanOrEqual(30);
  });
  it('every infantry skill shows something', () => {
    for (const s of infantry) {
      const pools = new FxPools(), layer = new FxLayer(), E = new ElementFx(pools, layer, () => 0);
      E.cast(s, at, 0, 'self');
      for (let t = 0; t <= 3000; t += 16) E.update(t, 0);
      expect(pools.lit.live + pools.add.live + pools.veil.live + layer.count + pools.arrows.mesh.count, s.id).toBeGreaterThan(0);
    }
  });
  // 9: the 4 + 1 pools (round 16 adds the veil pool of the storm cloud: one draw) and the layer's 4
  it('100 casters with every effect at once stay within 9 fx draws', () => {
    const pools = new FxPools(), layer = new FxLayer(), E = new ElementFx(pools, layer, () => 0);
    for (let c = 0; c < 100; c++) E.cast(infantry[c % 52], { x: c, y: 0, z: 0, yaw: 0 }, c * 7, 'self');
    for (let t = 0; t <= 4000; t += 16) { // (the barrages land up to 3.4 s on)
      E.update(t, 0); layer.update(t); pools.step(t, 0.016, () => 0);
      let draws = layer.count;
      pools.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) draws++; });
      expect(draws).toBeLessThanOrEqual(9);
    }
    expect(layer.count).toBeLessThanOrEqual(FX_MAX_LIVE);
    expect(E.pending).toBe(0);
  });
});

describe('ElementFx.cast details', () => {
  /** centres of the live cubes of a pool after a tiny step */
  const centres = (P: FxPools, pool: 'lit' | 'add' | 'veil') => {
    P.step(0, 1e-4, () => -100);
    const m = new THREE.Matrix4(), out: THREE.Vector3[] = [];
    const mesh = P[pool].mesh;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      const sx = Math.hypot(m.elements[0], m.elements[1], m.elements[2]);
      if (sx > 0) out.push(new THREE.Vector3().setFromMatrixPosition(m));
    }
    return out;
  };
  const run = (id: string, until: number, clock: 'self' | 'remote' = 'self') => {
    const P = new FxPools(), L = new FxLayer(), E = new ElementFx(P, L, () => 0);
    E.cast(skill(id)!, at, 0, clock);
    for (let t = 0; ; t = Math.min(until, t + 8)) {
      E.update(clock === 'self' ? t : 0, clock === 'remote' ? t : 0);
      if (t === until) break;
    }
    return { P, L, E };
  };
  it('a remote cast waits for drawT, not now', () => {
    const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => 0);
    E.cast(skill('hide')!, at, 1000, 'remote');
    E.update(5000, 1399);
    expect(P.lit.live + P.add.live).toBe(0);
    E.update(0, 1400);
    expect(P.lit.live).toBeGreaterThan(0);
    expect(E.pending).toBe(0);
  });
  it('schedules storm as glint, cloud and three bolts; the barrage cloud gathers at S, when it fires', () => {
    const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => 0);
    E.cast(skill('storm')!, at, 0, 'self');
    expect(E.pending).toBe(5);
    E.update(699, 0);
    expect(P.lit.live).toBe(0);
    E.update(700, 0);
    expect(P.veil.live).toBe(STORM_CLOUD.full.cubes);
    expect(P.lit.live).toBe(0);
    expect(Math.min(...centres(P, 'veil').map((c) => c.y))).toBeGreaterThan(5);
  });
  describe('the storm cloud (round 16): small translucent cubes, lightning flickers inside, fewer cubes by tier', () => {
    const storm = skill('storm')!;
    /** every cloud cube and flicker (additive cubes spawned at cloud height) of one storm cast at tier t, until it is over */
    const cloud = (t: 'full' | 'lite' | 'mark') => {
      const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => 0);
      let flick = 0, add = 0;
      const spawn = P.add.spawn.bind(P.add);
      P.add.spawn = (c) => {
        add++;
        if (c.pos[1] > 5) flick++;
        spawn(c);
      };
      E.cast(storm, at, 0, 'self', undefined, t);
      let peak = 0;
      for (let now = 0; now < 8000; now += 8) {
        E.update(now, 0);
        peak = Math.max(peak, P.veil.live);
        P.step(now, 0.008, () => -100);
      }
      return { veil: P.veil.spawned, peak, add, flick, pending: E.pending };
    };
    it('full: STORM_CLOUD.full cubes, all at once, smaller than the old 0.5–0.9 m blocks', () => {
      const P = new FxPools(), E = new ElementFx(P, new FxLayer(), () => 0);
      E.cast(storm, at, 0, 'self');
      E.update(700, 0);
      expect(P.veil.live).toBe(STORM_CLOUD.full.cubes);
      P.step(700, 1e-4, () => -100);
      const m = new THREE.Matrix4();
      for (let i = 0; i < P.veil.mesh.count; i++) {
        P.veil.mesh.getMatrixAt(i, m);
        const sx = Math.hypot(m.elements[0], m.elements[1], m.elements[2]);
        if (sx > 0) expect(sx).toBeLessThanOrEqual(STORM_CLOUD.size[1] + 1e-6);
      }
      expect(cloud('full')).toMatchObject({ veil: STORM_CLOUD.full.cubes, peak: STORM_CLOUD.full.cubes, pending: 0 });
    });
    it('per tier: full 90 cubes and 8×4 flickers, lite 30 and 3×2, mark no cloud (its landing flash only)', () => {
      const f = cloud('full'), l = cloud('lite'), k = cloud('mark');
      expect([f.veil, l.veil, k.veil]).toEqual([STORM_CLOUD.full.cubes, STORM_CLOUD.lite.cubes, 0]);
      expect(STORM_CLOUD.lite.cubes).toBeLessThan(STORM_CLOUD.full.cubes / 2);
      expect([f.flick, l.flick, k.flick]).toEqual([
        STORM_CLOUD.full.flickers * STORM_CLOUD.full.flickerCubes, STORM_CLOUD.lite.flickers * STORM_CLOUD.lite.flickerCubes, 0,
      ]);
      expect(l.add).toBeLessThan(f.add);
      expect(k.add).toBe(1); // the mark tier: one flash
    });
    it('the veil pool is see-through and writes no depth; the cloud is held until the skill ends', () => {
      const P = new FxPools();
      const mat = P.veil.mesh.material as THREE.Material & { opacity: number };
      expect(mat.transparent).toBe(true);
      expect(mat.depthWrite).toBe(false);
      expect(mat.opacity).toBe(VEIL_OPACITY);
      expect(VEIL_OPACITY).toBeLessThan(0.75);
      expect(cloud('lite').peak).toBe(STORM_CLOUD.lite.cubes);
    });
  });
  it('the slam skills leave their dust ring to HitFx; whirlwind and triple_cleave raise theirs', () => {
    expect(run('quake', 1500).P.lit.live).toBe(0);
    expect(run('heavy_cleave', 1500).P.lit.live).toBe(0);
    expect(run('whirlwind', 1500).P.lit.live).toBe(AREA_FX.dust);
    expect(run('triple_cleave', 1500).P.lit.live).toBe(3 * AREA_FX.dust);
  });
  it('shield_charge puffs dust three times along its yaw, out to its range', () => {
    const { P } = run('shield_charge', 1000);
    expect(P.lit.live).toBe(3 * AREA_FX.dust);
    const z = centres(P, 'lit').map((c) => c.z);
    expect(Math.min(...z)).toBeLessThan(-skill('shield_charge')!.range_m + 0.5);
    expect(Math.max(...z)).toBeLessThan(-1);
  });
  it('venom_dash leaves green afterimages along the dash', () => {
    const { P } = run('venom_dash', 1000);
    const z = centres(P, 'add').map((c) => c.z);
    expect(z.filter((v) => v < -6).length).toBeGreaterThan(0);
    expect(P.add.live).toBeGreaterThanOrEqual(AREA_FX.venomBatches * AREA_FX.venomPerBatch);
  });
  it('ice_field (霜の帯) cracks ice along its whole strip in 5 steps', () => {
    const sk = skill('ice_field')!, crack = run('ice_field', sk.startup_ms + 4 * 40);
    expect(crack.P.lit.live).toBe(AREA_FX.crackSteps * Math.round((AREA_FX.crackPerM * sk.range_m) / AREA_FX.crackSteps));
    expect(Math.min(...centres(crack.P, 'lit').map((c) => c.z))).toBeLessThan(-sk.range_m + 1);
  });
  it('a barrage (fire_burst, land_ms) bursts at its landing, not when the cast fires', () => {
    const sk = skill('fire_burst')!, L = sk.land_ms ?? 0;
    expect(L).toBeGreaterThan(0);
    expect(run('fire_burst', sk.startup_ms + L - 50).L.count).toBe(0);
    expect(run('fire_burst', sk.startup_ms + L + 10).L.count).toBe(1);
  });
  it('piercing_arrow streaks every 0.5 m for its range; shock_line cracks the whole line in 5 steps', () => {
    const pa = skill('piercing_arrow')!;
    const { P } = run('piercing_arrow', pa.startup_ms);
    const z = centres(P, 'add').filter((c) => c.y > 1.2).map((c) => c.z);
    expect(Math.min(...z)).toBeLessThan(-pa.range_m + 0.5);
    const sl = skill('shock_line')!, crack = run('shock_line', sl.startup_ms + 4 * 40);
    expect(crack.P.lit.live).toBe(AREA_FX.crackSteps * Math.round((AREA_FX.crackPerM * sl.range_m) / AREA_FX.crackSteps));
    expect(Math.min(...centres(crack.P, 'lit').map((c) => c.z))).toBeLessThan(-sl.range_m + 1);
  });
  it('the legacy kinds go through the layer once, starting at S (a barrage: at its landing, S + land_ms)', () => {
    const { L } = run('fire_burst', 2200);
    expect(skill('fire_burst')!.startup_ms + (skill('fire_burst')!.land_ms ?? 0)).toBe(2150);
    expect(L.count).toBe(1);
    expect((L as unknown as { items: { spec: { start: number } }[] }).items[0].spec.start).toBe(2152);
  });
  it('arrow_rain marks its radius, trails each arrow and lands with a flash and dust (review T30 #2)', () => {
    const sk = skill('arrow_rain')!, R = sk.radius_or_half_width_m, SL = sk.startup_ms + (sk.land_ms ?? 0);
    // nothing before the barrage lands
    expect(centres(run('arrow_rain', SL - 50).P, 'add').filter((v) => v.y > 15).length).toBe(0);
    // at S + land_ms: a ring of cubes on the radius, every ringGap m, and the first arrow's white tracer high up
    const atS = centres(run('arrow_rain', SL).P, 'add');
    const ring = atS.filter((v) => Math.abs(Math.hypot(v.x, v.z) - R) < 0.05 && v.y < 0.3);
    const m = Math.round((2 * Math.PI * R) / AREA_FX.ringGap);
    expect(ring.length).toBe(m);
    const tracer = atS.filter((v) => v.y > 15);
    expect(tracer.length).toBe(AREA_FX.tracer);
    // the tracer runs up the arrow's path, about 3 m long
    const ys = tracer.map((v) => v.y).sort((p, q) => p - q);
    expect(ys[ys.length - 1] - ys[0]).toBeGreaterThan(2.5);
    // the ring stays until the last arrow is gone
    const late = run('arrow_rain', SL + 1000);
    late.P.step(0, 1e-4, () => -100);
    expect(centres(late.P, 'add').filter((v) => Math.abs(Math.hypot(v.x, v.z) - R) < 0.05 && v.y < 0.3).length).toBeGreaterThanOrEqual(m);
    // at the first landing: dust round it in the lit pool, a flash and a column in the add pool
    const land = run('arrow_rain', SL + 350);
    expect(centres(land.P, 'lit').length).toBeGreaterThanOrEqual(AREA_FX.landDust + AREA_FX.landSplinters);
    expect(centres(land.P, 'add').filter((v) => v.y > 0.2 && v.y < 2.5 && Math.hypot(v.x, v.z) < R + 0.5).length).toBeGreaterThanOrEqual(AREA_FX.landStreak + 1);
  });
  it('ice_hail (凍て霰) rings its radius in ice, drops each shard with a tracer and lands it in ice shards (round 4)', () => {
    const sk = skill('ice_hail')!, R = sk.radius_or_half_width_m, SL = sk.startup_ms + (sk.land_ms ?? 0);
    expect(SKILL_FX.ice_hail).toMatchObject({ element: 'ice', area: 'iceHail' });
    expect(sk.land_ms).toBe(1500);
    // nothing before the hail lands
    expect(centres(run('ice_hail', SL - 50).P, 'add').filter((v) => v.y > 10).length).toBe(0);
    // at S + land_ms: the ring on the radius every ringGap m, and the first shard's tracer high up
    const atS = centres(run('ice_hail', SL).P, 'add');
    const m = Math.round((2 * Math.PI * R) / AREA_FX.ringGap);
    expect(atS.filter((v) => Math.abs(Math.hypot(v.x, v.z) - R) < 0.05 && v.y < 0.3).length).toBe(m);
    expect(atS.filter((v) => v.y > 10).length).toBe(AREA_FX.hailTracer);
    // the first landing: a white flash in the add pool, shards and mist in the lit pool
    const land = run('ice_hail', SL + HAIL_FLIGHT_MS);
    expect(centres(land.P, 'lit').length).toBeGreaterThanOrEqual(AREA_FX.hailShards + AREA_FX.hailMist);
  });
  it('the cast queue stays in its preallocated array when it never drains (review T30 #1)', () => {
    const P = new FxPools(), L = new FxLayer(), E = new ElementFx(P, L, () => 0);
    let bolts = 0;
    const add = L.add.bind(L);
    L.add = (spec) => { if (spec.kind === 'lightningPillar') bolts++; return add(spec); };
    const q = (E as unknown as { qRemote: { evs: unknown[]; cap: number } }).qRemote;
    const storm = skill('storm')!, rain = skill('arrow_rain')!;
    // a storm and an arrow_rain every 100 ms of drawT: each spans > 1 s, so the queue is never empty
    const N = 3000;
    for (let c = 0; c < N; c++) {
      E.cast(c % 2 ? rain : storm, { x: c % 50, y: 0, z: 0, yaw: 0 }, c * 100, 'remote');
      E.update(0, c * 100 + 50);
      if (c > 20) expect(E.pending).toBeGreaterThan(0);
      expect(q.evs.length).toBe(q.cap);
    }
    expect(N * 30).toBeGreaterThan(10 * q.cap); // many times the cap went through the queue
    E.update(0, N * 100 + 5000);
    expect(E.pending).toBe(0);
    // nothing was lost or reordered across the compactions: every storm fired its three bolts
    expect(bolts).toBe((N / 2) * 3);
  });
  it('the same cast replays the same cubes', () => {
    const t = skill('arrow_rain')!.startup_ms + (skill('arrow_rain')!.land_ms ?? 0) + 100;
    const a = centres(run('arrow_rain', t).P, 'add'), b = centres(run('arrow_rain', t).P, 'add');
    expect(a.length).toBeGreaterThan(0);
    expect(a.map((v) => v.toArray())).toEqual(b.map((v) => v.toArray()));
  });
});
