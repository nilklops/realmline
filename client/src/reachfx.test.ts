import { describe, expect, it, vi } from 'vitest';
import { AREA_FX, ElementFx } from './elemfx';
import { FxPools } from './fxpool';
import { FxLayer } from './fx';
import { skill, type SkillDef } from './master';
import { REACH_FX, REACH_KEY, SWING, sampleDelay, slashArc } from './reachfx';

const sk = (id: string): SkillDef => skill(id)!;
const RAD = Math.PI / 180;

/** every ribbon sample a cast lays, by key, from t0 to t0 + ms */
function ribbonsOf(id: string, at = { x: 2, y: 0, z: 3, yaw: 0.7 }, ms = 3000) {
  const pools = new FxPools(), E = new ElementFx(pools, new FxLayer(), () => 0);
  const got: { key: number; a: number[]; b: number[]; t: number; life: number }[] = [];
  vi.spyOn(pools.ribbons, 'add').mockImplementation((key, a, b, _c, now, _al, life) => { got.push({ key, a: [...a], b: [...b], t: now, life: life ?? 0 }); });
  E.cast(sk(id), at, 1000, 'self');
  for (let t = 1000; t <= 1000 + ms; t += 8) E.update(t, 0);
  return { got, pools, E };
}
/** the angle of p seen from (x, z) relative to yaw, + to the left (yaw 0 faces −Z) */
const rel = (p: number[], at: { x: number; z: number; yaw: number }) => {
  const a = Math.atan2(-(p[0] - at.x), -(p[2] - at.z)) - at.yaw;
  return Math.atan2(Math.sin(a), Math.cos(a));
};

describe('slash wave geometry = the effective cone (Task 43)', () => {
  it.each([
    ['basic_melee', 3.6, 90, 'rl'], ['axe_strike', 4.2, 95, 'rl'], ['shield_strike', 3.6, 105, 'centre'], ['ambush', 3.6, 85, 'centre'],
  ] as const)('%s: radius %s m, sweep %s°, %s', (id, R, deg, dir) => {
    const s = sk(id);
    expect(s.range_m).toBeCloseTo(R, 9);
    expect(s.angle_deg).toBeCloseTo(deg, 9);
    const a = slashArc(s, 0.7)!;
    expect(a).toMatchObject({ dir, yaw: 0.7 });
    expect(a.radius).toBe(s.range_m);
    expect(a.half * 2).toBeCloseTo(s.angle_deg * RAD, 12);
  });
  it.each(['basic_melee', 'axe_strike', 'shield_strike', 'ambush'])('%s: the drawn band reaches the radius and spans the cone at the cast yaw', (id) => {
    const at = { x: 2, y: 0, z: 3, yaw: 0.7 }, s = sk(id), R = s.range_m, half = (s.angle_deg * RAD) / 2;
    const { got } = ribbonsOf(id, at);
    // the band samples: keys of the wave block, even offsets (odd = the rim)
    const band = got.filter((g) => g.key >= REACH_KEY && (g.key - REACH_KEY) % 2 === 0);
    expect(band.length).toBeGreaterThan(5);
    const d = band.map((g) => Math.hypot(g.b[0] - at.x, g.b[2] - at.z));
    for (const v of d) expect(v).toBeCloseTo(R, 6);
    const th = band.map((g) => rel(g.b, at));
    expect(Math.min(...th)).toBeCloseTo(-half, 6);
    expect(Math.max(...th)).toBeCloseTo(half, 6);
    // the inner edge is inside the radius: a crescent, not a line
    for (const g of band) expect(Math.hypot(g.a[0] - at.x, g.a[2] - at.z)).toBeLessThan(R - 0.3);
    // the rim reaches the radius too
    const rim = got.filter((g) => g.key >= REACH_KEY && (g.key - REACH_KEY) % 2 === 1);
    for (const g of rim) expect(Math.hypot(g.b[0] - at.x, g.b[2] - at.z)).toBeCloseTo(R, 6);
  });
  it('a level cut sweeps right → left: its first sample on the right, its front at the centre at the contact', () => {
    const at = { x: 0, y: 0, z: 0, yaw: 0 }, s = sk('basic_melee');
    const { got } = ribbonsOf('basic_melee', at);
    const band = got.filter((g) => g.key === REACH_KEY);
    expect(rel(band[0].b, at)).toBeLessThan(0); // right of the facing
    expect(rel(band[band.length - 1].b, at)).toBeGreaterThan(0);
    // the samples near the centre fire at the contact (t0 + S), within one 8 ms update
    const mid = band.reduce((m, g) => (Math.abs(rel(g.b, at)) < Math.abs(rel(m.b, at)) ? g : m));
    expect(Math.abs(mid.t - (1000 + s.startup_ms))).toBeLessThanOrEqual(REACH_FX.slash.sweep_ms / 10 + 8);
  });
  it('fades over 200–270 ms; heavy skills (power tier 2) get the longer, thicker wave and a scuff ring', () => {
    const light = ribbonsOf('basic_melee').got.filter((g) => g.key === REACH_KEY);
    const heavy = ribbonsOf('heavy_cleave').got.filter((g) => g.key === REACH_KEY);
    expect(light[0].life).toBe(REACH_FX.slash.life_ms);
    expect(heavy[0].life).toBe(REACH_FX.slash.heavy_life_ms);
    for (const ms of [light[0].life, heavy[0].life]) expect(ms >= 200 && ms <= 270).toBe(true);
    const depth = (g: { a: number[]; b: number[] }) => Math.hypot(g.b[0] - g.a[0], g.b[2] - g.a[2]);
    expect(depth(heavy[0]) / sk('heavy_cleave').range_m).toBeGreaterThan(depth(light[Math.floor(light.length / 2)]) / sk('basic_melee').range_m);
    // the scuff: lit dust at the contact for a heavy skill only (basic_melee is martial: no lit cubes of its
    // own); heavy_cleave is a slam, whose ring HitFx lays (ruling T28b), so ambush shows it
    const litAt = (id: string) => {
      const pools = new FxPools(), E = new ElementFx(pools, new FxLayer(), () => 0);
      E.cast(sk(id), { x: 0, y: 0, z: 0, yaw: 0 }, 0, 'self');
      E.update(sk(id).startup_ms, 0);
      return pools.lit.live;
    };
    expect(litAt('basic_melee')).toBe(0);
    expect(litAt('heavy_cleave')).toBe(0);
    expect(litAt('ambush')).toBe(AREA_FX.shadowLit + REACH_FX.slash.scuff); // its shadow burst + the scuff
  });
  it('whirlwind and triple_cleave turn a full circle at the effective radius, one wave per contact', () => {
    for (const id of ['whirlwind', 'triple_cleave']) {
      const at = { x: 0, y: 0, z: 0, yaw: 0 }, s = sk(id);
      expect(SWING[id]).toBe('spin');
      const band = ribbonsOf(id, at).got.filter((g) => g.key >= REACH_KEY && (g.key - REACH_KEY) % 2 === 0);
      for (const g of band) expect(Math.hypot(g.b[0], g.b[2])).toBeCloseTo(s.radius_or_half_width_m, 6);
      const keys = new Set(band.map((g) => g.key));
      expect(keys.size).toBe(s.hit_count);
      const th = band.filter((g) => g.key === band[0].key).map((g) => rel(g.b, at));
      expect(Math.min(...th)).toBeLessThan(-Math.PI + 0.01);
      expect(Math.max(...th)).toBeGreaterThan(Math.PI - 0.01);
      // two samples never farther apart than the ribbon's break distance
      for (let i = 1; i < band.length; i++) {
        if (band[i].key !== band[i - 1].key) continue;
        expect(Math.hypot(band[i].b[0] - band[i - 1].b[0], band[i].b[2] - band[i - 1].b[2])).toBeLessThan(1.5);
      }
    }
  });
  it('only the melee cones and spins have a wave; inferno (a 15 m caster cone) keeps its fire fan', () => {
    expect(slashArc(sk('inferno'), 0)).toBeNull();
    expect(slashArc(sk('fire_bolt'), 0)).toBeNull();
    for (const id of Object.keys(SWING)) expect(slashArc(sk(id), 0), id).not.toBeNull();
    // every melee cone of master has one
    for (const id of ['basic_melee', 'shield_strike', 'searing_edge', 'axe_strike', 'heavy_cleave', 'leg_cut', 'armor_cut', 'arm_cut', 'ambush',
      'flame_slash', 'frost_bash', 'venom_blade'])
      expect([sk(id).geometry, SWING[id]], id).toEqual(['cone', expect.any(String)]);
  });
  it('samples fire in sweep order', () => {
    const a = slashArc(sk('basic_melee'), 0)!;
    for (let i = 1; i < a.n; i++) expect(sampleDelay(a, i)).toBeGreaterThan(sampleDelay(a, i - 1));
  });
});

describe('line streaks and dash wakes have the effective width (Task 43)', () => {
  it.each(['shock_line', 'lightning_line', 'piercing_arrow'])('%s: a band the effective half width wide, out to the range', (id) => {
    const at = { x: 1, y: 0, z: -2, yaw: -0.4 }, s = sk(id);
    const band = ribbonsOf(id, at).got.filter((g) => g.key >= REACH_KEY);
    expect(band.length).toBeGreaterThan(4);
    // a = the centre line, b = an edge, square to the yaw, half width away
    for (const g of band) {
      expect(Math.hypot(g.b[0] - g.a[0], g.b[2] - g.a[2])).toBeCloseTo(s.radius_or_half_width_m, 6);
      expect(Math.abs(rel(g.a, at))).toBeLessThan(1e-6);
    }
    const far = Math.max(...band.map((g) => Math.hypot(g.a[0] - at.x, g.a[2] - at.z)));
    expect(far).toBeCloseTo(s.range_m, 6);
    expect(band[0].life).toBe(REACH_FX.streak.life_ms);
  });
  it.each(['shield_charge', 'leap_strike', 'venom_dash'])('%s: a wake the effective width along the dash', (id) => {
    const at = { x: 0, y: 0, z: 0, yaw: 1.1 }, s = sk(id);
    const band = ribbonsOf(id, at).got.filter((g) => g.key >= REACH_KEY);
    for (const g of band) expect(Math.hypot(g.b[0] - g.a[0], g.b[2] - g.a[2])).toBeCloseTo(s.radius_or_half_width_m, 6);
    const far = Math.max(...band.map((g) => Math.hypot(g.a[0], g.a[2])));
    expect(far).toBeCloseTo(s.range_m, 6);
  });
});

describe('pooled: a cast allocates no meshes and stays within the pools (Task 43)', () => {
  it('500 melee, line and dash casts: the same four pool meshes, no layer meshes, bounded pools and queues', () => {
    const pools = new FxPools(), layer = new FxLayer(), E = new ElementFx(pools, layer, () => 0);
    const meshes = [...pools.group.children];
    const ids = ['basic_melee', 'axe_strike', 'heavy_cleave', 'whirlwind', 'shock_line', 'shield_charge'];
    let t = 0;
    for (let k = 0; k < 500; k++) {
      E.cast(sk(ids[k % ids.length]), { x: k % 7, y: 0, z: 0, yaw: k }, t, 'self');
      t += 20;
      E.update(t, 0);
      pools.step(t, 0.02, () => 0);
    }
    for (let k = 0; k < 400; k++) { t += 16; E.update(t, 0); pools.step(t, 0.016, () => 0); }
    expect(pools.group.children).toEqual(meshes);
    expect(layer.count).toBe(0);
    expect(E.pending).toBe(0);
    expect(pools.ribbons.live).toBe(0);
    expect(pools.add.live).toBe(0);
    expect(pools.lit.live).toBe(0);
  });
  it('the step argument and scratch points are reused: the pools never see a new spawn object', () => {
    const pools = new FxPools(), E = new ElementFx(pools, new FxLayer(), () => 0);
    const spawns = new Set<object>(), pts = new Set<object>();
    vi.spyOn(pools.add, 'spawn').mockImplementation((s) => { spawns.add(s); });
    vi.spyOn(pools.ribbons, 'add').mockImplementation((_k, a, b) => { pts.add(a); pts.add(b); });
    for (let k = 0; k < 3; k++) E.cast(sk('basic_melee'), { x: 0, y: 0, z: 0, yaw: 0 }, k * 1000, 'self');
    for (let t = 0; t < 4000; t += 8) E.update(t, 0);
    // the glint uses the ElementFx argument, the wave the ReachFx one
    expect(spawns.size).toBeLessThanOrEqual(2);
    expect(pts.size).toBeLessThanOrEqual(3);
  });
});
