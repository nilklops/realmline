// client/src/hitfx.test.ts
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { FxPools } from './fxpool';
import type { ActorRig } from './rigs';
import { CameraFeel } from './camfeel';
import { FLASH_STEPS, HitFx, type HitBody, type HitWorld, PreStopLedger, attackerStopE, contactsCrossed, flashAt, hitFeel, isMelee, powerTier, preHitstopTargets, DASH_WAIT_MAX_MS, receiverWall, rigClockOf } from './hitfx';
import { FXT, skill } from './master';

const P = (id: string) => skill(id)!.power;
const melee = { blocked: false, geometry: 'cone' as const, power: 190 };
const none = { isSrc: false, isDst: false };

describe('powerTier', () => {
  it('tiers by master power (power 0 → medium)', () => {
    const want: Record<string, number> = { basic_melee: 0, leg_cut: 0, axe_strike: 1, shield_charge: 1, quake: 1, fire_lance: 1, shield_strike: 1, heavy_cleave: 2, inferno: 2, ambush: 2, charged_arrow: 2 };
    for (const [id, t] of Object.entries(want)) expect(powerTier(P(id)), id).toBe(t);
    expect([P('basic_melee'), P('leg_cut'), P('axe_strike'), P('shield_strike'), P('ambush')]).toEqual([100, 65, 170, 0, 260]);
  });
  it('isMelee is cone, circle and dash only', () => {
    expect(['cone', 'circle', 'dash'].every((g) => isMelee(g as never))).toBe(true);
    expect(['line', 'projectile', 'arc', 'ground', 'self'].some((g) => isMelee(g as never))).toBe(false);
    expect(isMelee(null)).toBe(false);
  });
});

describe('hitFeel', () => {
  it('player melee hit: flash, hitstop and debris by tier', () => {
    for (const [power, t] of [[100, 0], [190, 1], [300, 2]] as const) {
      const f = hitFeel('player', { ...melee, power }, none, 10);
      expect(f.flash).toBe(t === 0 ? 0.6 : 1);
      expect(f.hitstopMs).toBe([40, 70, 100][t]);
      expect(f.debris).toBe([24, 48, 80][t]);
      expect(f.sparks).toBe([16, 22, 28][t]);
      expect(f.metalSpark).toBe(false);
    }
  });
  it('dummy is treated as a player', () => {
    expect(hitFeel('dummy', melee, none, 10)).toEqual(hitFeel('player', melee, none, 10));
  });
  it('a projectile hit has no hitstop', () => {
    expect(hitFeel('player', { ...melee, geometry: 'projectile' }, none, 10).hitstopMs).toBe(0);
  });
  it('no hitstop beyond hitstop_max_m', () => {
    expect(hitFeel('player', melee, none, FXT.hitstop_max_m).hitstopMs).toBe(70);
    expect(hitFeel('player', melee, none, FXT.hitstop_max_m + 0.01).hitstopMs).toBe(0);
  });
  it('summon: flash and debris, never hitstop', () => {
    const f = hitFeel('summon', melee, none, 5);
    expect([f.flash, f.hitstopMs, f.debris]).toEqual([1, 0, 48]);
  });
  it('building: debris and a building shake, no flash', () => {
    const f = hitFeel('building', melee, { isSrc: true, isDst: false }, 5);
    expect([f.flash, f.hitstopMs, f.debris, f.shake]).toEqual([0, 0, 48, 'building']);
  });
  it('a DoT hit shows nothing', () => {
    expect(hitFeel('player', { ...melee, status: 'burn' }, { isSrc: false, isDst: true }, 1)).toEqual({ flash: 0, hitstopMs: 0, debris: 0, sparks: 0, shake: null, trauma: 0, kickM: 0, fovDeg: 0, metalSpark: false });
  });
  it('a blocked hit: metal sparks only', () => {
    const f = hitFeel('player', { ...melee, blocked: true }, { isSrc: true, isDst: false }, 3);
    expect([f.flash, f.hitstopMs, f.debris, f.shake, f.metalSpark]).toEqual([0, 0, 0, null, true]);
  });
  it('the camera feels my hits (melee strong with a kick, ranged light) and hits on me (strongest), not others', () => {
    const F = FXT.feel;
    expect(hitFeel('player', melee, { isSrc: true, isDst: false }, 3)).toMatchObject({ shake: 'camera', trauma: F.melee_trauma[1], kickM: F.melee_kick_m[1], fovDeg: 0 });
    expect(hitFeel('player', { ...melee, power: 300 }, { isSrc: true, isDst: false }, 3)).toMatchObject({ trauma: F.melee_trauma[2], fovDeg: F.heavy_fov_deg });
    expect(hitFeel('player', { ...melee, geometry: 'projectile' }, { isSrc: true, isDst: false }, 3)).toMatchObject({ shake: 'camera', trauma: F.ranged_trauma[1], kickM: 0 });
    expect(hitFeel('player', { ...melee, geometry: 'projectile', power: 300 }, { isSrc: false, isDst: true }, 3)).toMatchObject({ shake: 'camera', trauma: F.hurt_trauma[2], kickM: F.hurt_kick_m[2], fovDeg: 0 });
    expect(hitFeel('player', melee, none, 3).shake).toBeNull();
  });
});

describe('flash', () => {
  it('steps 1 → 0.6 → 0.3 → 0.12 → 0 over flash_ms', () => {
    expect(FLASH_STEPS).toEqual([1, 0.6, 0.3, 0.12, 0]);
    expect(flashAt(0, 1)).toBe(1);
    expect(flashAt(27.5, 1)).toBe(0.6);
    expect(flashAt(55, 1)).toBe(0.3);
    expect(flashAt(82.5, 1)).toBe(0.12);
    expect(flashAt(110, 1)).toBe(0);
    expect(flashAt(-1, 1)).toBe(0);
    expect(flashAt(0, 0.6)).toBeCloseTo(0.6);
  });
});

describe('self pre-hitstop', () => {
  const aim = { yaw: 0, pitch: 0, gx: 0, gz: 0 };
  // basic_melee reaches 3.6 m (tuning.hit_scale, Task 42): 3.7 m ahead is out
  const T = [{ id: 1, x: 0, z: -2 }, { id: 2, x: 0, z: 2 }, { id: 3, x: 2.5, z: -1 }, { id: 4, x: 0, z: -3.7 }];
  it('returns the targets inside a melee shape only', () => {
    expect(preHitstopTargets(skill('basic_melee')!, { x: 0, z: 0, yaw: 0 }, aim, T)).toEqual([1]);
    expect(preHitstopTargets(skill('shield_charge')!, { x: 0, z: 0, yaw: 0 }, aim, [{ id: 5, x: 1, z: -6 }, { id: 6, x: 2, z: -6 }])).toEqual([5]);
    expect(preHitstopTargets(skill('wind_cut')!, { x: 0, z: 0, yaw: 0 }, aim, T)).toEqual([]);
  });
  it('contact moments', () => {
    expect([0, 1, 2].map((i) => attackerStopE(skill('triple_cleave')!, i))).toEqual([350, 650, 950]);
    expect(attackerStopE(skill('leap_strike')!, 0)).toBe(300 + 100 + 0); // the visual slam (Task 34: end_add_ms 0)
    expect(contactsCrossed(340, 660, skill('triple_cleave')!)).toEqual([0, 1]);
    expect(contactsCrossed(350, 640, skill('triple_cleave')!)).toEqual([]);
  });
  it('the ledger refuses a second stop for the same action and target', () => {
    const L = new PreStopLedger();
    L.mark(1000, 7);
    expect(L.has(1000, 7)).toBe(true);
    expect(L.has(1000, 8)).toBe(false);
    expect(L.has(2000, 7)).toBe(false);
    L.prune(1500);
    expect(L.has(1000, 7)).toBe(false);
  });
});

const fakeRig = (pts: [number, number, number][] = []) => ({
  flash: vi.fn(), addHitStop: vi.fn(),
  weaponPoints: (out: THREE.Vector3[]) => { pts.forEach((p, k) => (out[k] ??= new THREE.Vector3()).set(...p)); return pts.length; },
}) as unknown as ActorRig & { flash: ReturnType<typeof vi.fn>; addHitStop: ReturnType<typeof vi.fn> };
function world(bodies: Record<number, HitBody>, o: Partial<HitWorld> = {}): HitWorld {
  return { now: 10_000, serverNow: 500_100, drawT: 500_000, camPos: [0, 3, 6], meId: 1, body: (id) => bodies[id] ?? null,
           building: () => null, impact: () => null, groundAt: () => 0, ...o };
}
const body = (o: Partial<HitBody>): HitBody => ({ rig: fakeRig(), kind: 'player', self: false, team: 1, pos: [0, 0, 0], action: null, ...o });
function setup() {
  const pools = new FxPools(), shake = new CameraFeel(), bld = { shake: vi.fn() }, ledger = new PreStopLedger();
  return { pools, shake, bld, ledger, fx: new HitFx(pools, shake, bld, ledger, null) };
}

describe('HitFx', () => {
  it('a DoT hit spawns nothing, flashes nothing, stops nothing', () => {
    const { pools, fx } = setup();
    const R = body({}); const w = world({ 2: R });
    fx.hit({ src: 3, dst: 2, status: 'burn' }, skill('fire_bolt'), w);
    fx.update({ ...w, now: w.now + 1000 });
    expect([pools.lit.live, pools.add.live, fx.pending]).toEqual([0, 0, 0]);
    expect(R.rig.flash).not.toHaveBeenCalled();
    expect(R.rig.addHitStop).not.toHaveBeenCalled();
  });
  it('remote melee hit on a remote: flash and stops on the drawT clock, debris when the drawn time arrives', () => {
    const { pools, fx } = setup();
    const A = body({ team: 0, pos: [0, 0, -1.5], action: { skill: 'axe_strike', geometry: 'cone', t0: 499_900, startup: 170, active: 100, recovery: 850, yaw: Math.PI }, rig: fakeRig([[0, 1.2, -0.8], [0, 1.1, -0.2]]) });
    const R = body({});
    const w = world({ 2: R, 3: A });
    fx.hit({ src: 3, dst: 2, skill: 'axe_strike' }, skill('axe_strike'), w);
    expect(R.rig.flash).toHaveBeenCalledWith(500_100, 1);
    expect(R.rig.addHitStop).toHaveBeenCalledWith(500_100, 70);
    expect(A.rig.addHitStop).toHaveBeenCalledWith(499_900 + 170, 70);
    fx.update({ ...w, now: w.now + 99 });
    expect(pools.lit.live).toBe(0);
    fx.update({ ...w, now: w.now + 100 });
    expect(pools.lit.live).toBe(48);
    expect(pools.add.live).toBe(22 + FXT.hit.burst.n[1]); // sparks + the medium burst
  });
  it('melee debris start at the blade when it is at the body, else at the chest', () => {
    for (const [pts, want] of [[[[0, 1.2, -0.8], [0, 1.1, -0.2]], [0, 1.1, -0.2]], [[[0, 4, -0.8], [0, 3.5, -0.5]], [0, 1, 0]]] as const) {
      const { pools, fx } = setup();
      const got: number[][] = [];
      vi.spyOn(pools.lit, 'spawn').mockImplementation((s) => { got.push([...s.pos]); });
      const A = body({ team: 0, pos: [0, 0, -1.5], rig: fakeRig(pts.map((p) => [...p]) as [number, number, number][]) });
      const w = world({ 2: body({}), 3: A });
      fx.hit({ src: 3, dst: 2, skill: 'axe_strike' }, skill('axe_strike'), w);
      fx.update({ ...w, now: w.now + 100 });
      expect(got.length).toBe(48);
      const c = got.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]).map((v) => v / got.length);
      c.forEach((v, k) => expect(v).toBeCloseTo(want[k], 0));
    }
  });
  it('a projectile hit: flash and debris, no hitstop', () => {
    const { pools, fx } = setup();
    const R = body({}); const w = world({ 2: R, 3: body({ team: 0 }) }, { impact: () => [0, 1, 0.3] });
    fx.hit({ src: 3, dst: 2, skill: 'fire_bolt' }, skill('fire_bolt'), w);
    fx.update({ ...w, now: w.now + 100 });
    expect(R.rig.flash).toHaveBeenCalled();
    expect(R.rig.addHitStop).not.toHaveBeenCalled();
    expect(pools.lit.live).toBe(48);
    expect(pools.add.live).toBe(22); // no burst: the projectile's impact already flashed
  });
  it('self pre-stop at contact; the later server hit adds no second stop', () => {
    const { fx } = setup();
    const me = body({ self: true, team: 0, action: { skill: 'basic_melee', geometry: 'cone', t0: 9_000, startup: 200, active: 100, recovery: 450, yaw: 0 } });
    const T = body({ pos: [0, 0, -2] });
    const w = world({ 1: me, 2: T });
    fx.selfContact(me, skill('basic_melee')!, 0, [{ id: 2, x: 0, z: -2 }], w);
    expect(me.rig.addHitStop).toHaveBeenCalledWith(9_200, 40);
    expect(T.rig.addHitStop).toHaveBeenCalledWith(500_100, 40);
    fx.hit({ src: 1, dst: 2, skill: 'basic_melee' }, skill('basic_melee'), w);
    expect(me.rig.addHitStop).toHaveBeenCalledTimes(1);
    expect(T.rig.addHitStop).toHaveBeenCalledTimes(1);
    expect(T.rig.flash).toHaveBeenCalled();
  });
  it('a self hit that was not pre-stopped: flash and debris only', () => {
    const { fx } = setup();
    const me = body({ self: true, team: 0, action: { skill: 'basic_melee', geometry: 'cone', t0: 9_000, startup: 200, active: 100, recovery: 450, yaw: 0 } });
    const T = body({ pos: [0, 0, -2] });
    fx.hit({ src: 1, dst: 2, skill: 'basic_melee' }, skill('basic_melee'), world({ 1: me, 2: T }));
    expect(T.rig.flash).toHaveBeenCalled();
    expect(T.rig.addHitStop).not.toHaveBeenCalled();
    expect(me.rig.addHitStop).not.toHaveBeenCalled();
  });
  it('a summon flashes but never stops', () => {
    const { fx } = setup();
    const S = body({ kind: 'summon' });
    fx.hit({ src: 3, dst: 2, skill: 'axe_strike' }, skill('axe_strike'), world({ 2: S, 3: body({ team: 0 }) }));
    expect(S.rig.flash).toHaveBeenCalled();
    expect(S.rig.addHitStop).not.toHaveBeenCalled();
  });
  it('a building: debris and a building shake, no flash', () => {
    const { pools, bld, fx } = setup();
    const w = world({ 3: body({ team: 0 }) }, { building: () => [10, 2, 10] });
    fx.hit({ src: 3, dst: 99, skill: 'axe_strike' }, skill('axe_strike'), w);
    fx.update({ ...w, now: w.now + 100 });
    expect(bld.shake).toHaveBeenCalledWith(99, w.now + 100);
    expect(pools.lit.live).toBe(48);
  });
  it('a blocked hit: 20 metal sparks at the shield, nothing else', () => {
    const { pools, fx } = setup();
    const R = body({ rig: fakeRig([[0, 1, 0], [0, 1.6, 0], [0.4, 1.0, -0.3], [0.4, 1.4, -0.3]]) });
    const w = world({ 2: R, 3: body({ team: 0, pos: [0, 0, -2] }) });
    fx.hit({ src: 3, dst: 2, skill: 'axe_strike', blocked: true }, skill('axe_strike'), w);
    fx.update({ ...w, now: w.now + 100 });
    expect([pools.add.live, pools.lit.live]).toEqual([20, 0]);
    expect(R.rig.flash).not.toHaveBeenCalled();
  });
  it('a tower shot on a player: flash and debris, no hitstop; it shakes my camera only when I am hit', () => {
    const { pools, shake, fx } = setup();
    const me = body({ self: true, team: 0 });
    const w = world({ 1: me }, { building: () => [10, 4, 10] });
    fx.towerShot(99, 1, w);
    fx.update(w);
    expect(me.rig.flash).toHaveBeenCalled();
    expect(me.rig.addHitStop).not.toHaveBeenCalled();
    expect(pools.lit.live).toBeGreaterThan(0);
    expect(shake.traumaAtTime(w.now)).toBeGreaterThan(0);
    const s2 = setup(), R = body({});
    s2.fx.towerShot(99, 2, world({ 2: R }, { building: () => [10, 4, 10] }));
    expect(R.rig.flash).toHaveBeenCalled();
    expect(R.rig.addHitStop).not.toHaveBeenCalled();
  });
  it('a hit on me shakes the camera; others\' hits do not', () => {
    const { shake, fx } = setup();
    const me = body({ self: true, team: 0 });
    const w = world({ 1: me, 3: body({}) });
    fx.hit({ src: 3, dst: 1, skill: 'heavy_cleave' }, skill('heavy_cleave'), w);
    fx.update(w);
    expect(shake.traumaAtTime(w.now)).toBeGreaterThan(0);
    const s2 = setup();
    s2.fx.hit({ src: 3, dst: 2, skill: 'heavy_cleave' }, skill('heavy_cleave'), world({ 2: body({}), 3: body({ team: 0 }) }));
    s2.fx.update({ ...w, now: w.now + 200 });
    expect(s2.shake.traumaAtTime(w.now + 200)).toBe(0);
  });
  it('a leap_strike slam within 6 m shakes at the visual slam', () => {
    const { pools, shake, fx } = setup();
    const me = body({ self: true, team: 0 }), A = body({ team: 1, pos: [3, 0, 0] });
    const w = world({ 1: me, 3: A }, { now: 10_000, drawT: 500_000 });
    fx.cast(skill('leap_strike')!, 3, 500_000, 'remote', w);
    fx.update({ ...w, now: 10_399 });
    expect(pools.lit.live).toBe(0);
    fx.update({ ...w, now: 10_400 });
    expect(pools.lit.live).toBe(64);
    expect(pools.add.live).toBe(FXT.hit.slam.burst);
    expect(shake.traumaAtTime(10_400)).toBeGreaterThan(0);
  });
});

describe('dash contact holds the receiver moment back (Task 34)', () => {
  // the hit arrives at serverNow 500_100 (= the attacker's t0 + S), drawT runs 100 ms behind
  const dashRig = (e: number | null) => Object.assign(fakeRig(), { dashContactE: vi.fn(() => e) }) as ReturnType<typeof fakeRig> & { dashContactE: ReturnType<typeof vi.fn> };
  const leapA = (o: Partial<HitBody> = {}, e: number | null = 400) =>
    body({ team: 0, pos: [0, 0, 4], rig: dashRig(e), action: { skill: 'leap_strike', geometry: 'dash', t0: 499_800, startup: 300, active: 100, recovery: 700, yaw: 0 }, ...o });
  it('a remote leap: number, flash, stops and debris wait for the drawn slam', () => {
    const { pools, fx } = setup();
    const A = leapA(), R = body({ kind: 'dummy' }), w = world({ 2: R, 3: A });
    expect(receiverWall(false, R.pos, A, skill('leap_strike'), w)).toBe(10_200);
    expect(fx.dashMoment(3, 2, skill('leap_strike'), w)).toEqual({ wall: 10_200, held: true });
    fx.hit({ src: 3, dst: 2, skill: 'leap_strike' }, skill('leap_strike'), w);
    expect((A.rig as unknown as { dashContactE: ReturnType<typeof vi.fn> }).dashContactE).toHaveBeenCalledWith(499_800, 0, 0);
    // drawT reaches the slam (t0 + S + A = 500_200) 200 ms after the arrival
    expect(R.rig.flash).toHaveBeenCalledWith(500_200, expect.any(Number));
    expect(R.rig.addHitStop).toHaveBeenCalledWith(500_200, expect.any(Number));
    expect(A.rig.addHitStop).toHaveBeenCalledWith(500_200, expect.any(Number));
    fx.update({ ...w, now: 10_199 });
    expect(pools.lit.live).toBe(0);
    fx.update({ ...w, now: 10_200 });
    expect(pools.lit.live).toBeGreaterThan(0);
  });
  it('a remote leap on me: my reaction waits on my clock (performance.now)', () => {
    const me = body({ self: true }), A = leapA(), w = world({ 1: me, 3: A });
    const wall = receiverWall(true, me.pos, A, skill('leap_strike'), w);
    expect(wall).toBe(10_200);
    expect(rigClockOf(true, wall, w)).toBe(10_200);
    expect(rigClockOf(false, wall, w)).toBe(500_200);
  });
  it('my own leap: the slam on my clock (t0 + e)', () => {
    const me = leapA({ self: true, action: { skill: 'leap_strike', geometry: 'dash', t0: 9_800, startup: 300, active: 100, recovery: 700, yaw: 0 } });
    const R = body({}), w = world({ 1: me, 2: R });
    expect(receiverWall(false, R.pos, me, skill('leap_strike'), w)).toBe(10_200);
  });
  it('a run (shield_charge) meets the receiver where the arc passes it, and the attacker stops there too', () => {
    const { fx } = setup();
    const A = body({ team: 0, pos: [0, 0, 4], rig: dashRig(260), action: { skill: 'shield_charge', geometry: 'dash', t0: 499_850, startup: 250, active: 100, recovery: 700, yaw: 0 } });
    const R = body({}), w = world({ 2: R, 3: A });
    fx.hit({ src: 3, dst: 2, skill: 'shield_charge' }, skill('shield_charge'), w);
    expect(R.rig.flash).toHaveBeenCalledWith(500_110, expect.any(Number));
    expect(A.rig.addHitStop).toHaveBeenCalledWith(499_850 + 260, expect.any(Number));
  });
  it('my own charge passes a remote before its usual moment: the reaction comes at the pass, never before the hit arrived', () => {
    const R = body({}), w = world({ 2: R });
    const mine = (e: number) => body({ self: true, team: 0, rig: dashRig(e), action: { skill: 'shield_charge', geometry: 'dash', t0: 9_700, startup: 250, active: 100, recovery: 700, yaw: 0 } });
    expect(receiverWall(false, R.pos, mine(340), skill('shield_charge'), w)).toBe(10_040); // usual: 10_100
    expect(receiverWall(false, R.pos, mine(260), skill('shield_charge'), w)).toBe(10_000); // passed before the hit came
    const { fx } = setup();
    expect(fx.dashMoment(1, 2, skill('shield_charge'), world({ 1: mine(340), 2: R }))).toEqual({ wall: 10_040, held: false });
  });
  it('at most DASH_WAIT_MAX_MS past the usual moment; no dash contact: null', () => {
    const R = body({}), w = world({ 2: R });
    expect(receiverWall(false, R.pos, leapA({}, 5000), skill('leap_strike'), w)).toBe(10_100 + DASH_WAIT_MAX_MS);
    const { fx } = setup();
    expect(fx.dashMoment(3, 2, skill('axe_strike'), world({ 2: R, 3: leapA() }))).toBeNull();
    expect(fx.dashMoment(3, 2, skill('leap_strike'), world({ 2: R, 3: leapA({}, null) }))).toBeNull();
  });
  it('anything but a visual dash of the attacker\'s current action keeps the usual moment', () => {
    const R = body({}), w = world({ 2: R });
    const A = leapA();
    expect(receiverWall(false, R.pos, A, skill('axe_strike'), w)).toBe(10_100);
    expect(receiverWall(false, R.pos, leapA({ action: null }), skill('leap_strike'), w)).toBe(10_100);
    expect(receiverWall(false, R.pos, leapA({}, null), skill('leap_strike'), w)).toBe(10_100);
    expect(receiverWall(false, R.pos, body({ team: 0 }), skill('leap_strike'), w)).toBe(10_100); // a rig without dashContactE
    expect(receiverWall(true, R.pos, null, undefined, w)).toBe(10_000);
  });

  it('tier ordering (Task 35): light < medium < heavy in debris, sparks, cube size and burst; light has no burst', () => {
    const got = [100, 190, 300].map((power) => {
      const { pools, fx } = setup();
      const lit: number[] = [], add: number[] = [];
      vi.spyOn(pools.lit, 'spawn').mockImplementation((s) => { lit.push(s.size); });
      const addGrow: { size: number; grow?: number }[] = [];
      vi.spyOn(pools.add, 'spawn').mockImplementation((s) => { add.push(s.size); addGrow.push({ size: s.size, grow: s.grow }); });
      const sk = { ...skill('axe_strike')!, power };
      const w = world({ 2: body({}), 3: body({ team: 0, pos: [0, 0, -1.5] }) });
      fx.hit({ src: 3, dst: 2, skill: 'axe_strike' }, sk, w);
      fx.update({ ...w, now: w.now + 100 });
      const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
      // the burst's cubes are the ones that grow (sparks never do)
      const burst = addGrow.filter((g) => g.grow !== undefined).map((g) => g.size);
      return { lit: lit.length, add: add.length, litSize: mean(lit), burst: burst.length, burstMax: Math.max(0, ...burst), minLit: Math.min(...lit), minAdd: Math.min(...add) };
    });
    const B = FXT.hit.burst.n;
    expect(got.map((g) => g.lit)).toEqual([24, 48, 80]);
    expect(got.map((g) => g.add)).toEqual([16, 22 + B[1], 28 + B[2]]);
    expect(got.map((g) => g.burst)).toEqual([0, B[1], B[2]]);
    expect(B[1]).toBeLessThan(B[2]);
    expect(got[1].burstMax).toBeLessThan(got[2].burstMax);
    expect(got[0].litSize).toBeLessThan(got[2].litSize + 1e-9);
    expect(got[1].litSize).toBeLessThan(got[2].litSize);
    // every debris and spark cube is at least 3 grains
    for (const g of got) expect(Math.min(g.minLit, g.minAdd)).toBeGreaterThanOrEqual(0.066 - 1e-9);
  });
  it('the medium burst: a small tinted core at the contact point, then smaller cubes thrown outward (no white card)', () => {
    const { pools, fx } = setup();
    const got: { pos: number[]; vel: number[]; size: number; grow: number; hex: string }[] = [];
    vi.spyOn(pools.add, 'spawn').mockImplementation((s) => {
      if (s.grow !== undefined) got.push({ pos: [...s.pos], vel: [...s.vel], size: s.size, grow: s.grow, hex: s.colour.getHexString() });
    });
    const A = body({ team: 0, pos: [0, 0, -1.5], rig: fakeRig([[0, 1.2, -0.8], [0, 1.1, -0.2]]) });
    const w = world({ 2: body({}), 3: A });
    fx.hit({ src: 3, dst: 2, skill: 'axe_strike' }, skill('axe_strike'), w);
    fx.update({ ...w, now: w.now + 100 });
    expect(got.length).toBe(FXT.hit.burst.n[1]);
    const [core, ...rest] = got;
    // the core: at the contact point, at most 0.2 m and at most 0.3 m at its largest drawn size, tinted
    [0, 1.1, -0.2].forEach((v, k) => expect(core.pos[k]).toBeCloseTo(v));
    expect(core.size).toBeLessThanOrEqual(0.2);
    expect(core.size * (1 + core.grow)).toBeLessThanOrEqual(0.3);
    expect(core.hex).not.toBe('ffffff');
    // the rest: smaller than the core, starting at the contact point and flying away from it
    for (const g of rest) {
      expect(g.size).toBeLessThan(core.size);
      [0, 1.1, -0.2].forEach((v, k) => expect(Math.abs(g.pos[k] - v)).toBeLessThanOrEqual(0.05 + 1e-9));
      expect(Math.hypot(...g.vel)).toBeGreaterThan(1.5);
    }
    // they spread round the contact point, not in one direction
    const sum = rest.reduce((a, g) => [a[0] + g.vel[0], a[1] + g.vel[2]], [0, 0]);
    expect(Math.hypot(...sum) / rest.length).toBeLessThan(FXT.hit.burst.speed);
  });
  it('the heavy burst and slam burst keep every cube at most 0.2 m', () => {
    expect(Math.max(...FXT.hit.burst.size)).toBeLessThanOrEqual(0.2);
    expect(FXT.hit.slam.burst_size).toBeLessThanOrEqual(0.2);
  });
  it('slam dust starts above the grass (lift_m) and part of it climbs', () => {
    const { pools, fx } = setup();
    const ys: number[] = [], vys: number[] = [];
    vi.spyOn(pools.lit, 'spawn').mockImplementation((s) => { ys.push(s.pos[1]); vys.push(s.vel[1]); });
    const A = body({ team: 1, pos: [3, 0, 0] });
    const w = world({ 1: body({ self: true, team: 0 }), 3: A }, { groundAt: () => 2 });
    fx.cast(skill('quake')!, 3, 500_000, 'remote', w);
    fx.update({ ...w, now: 20_000 });
    expect(ys.length).toBe(64);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(2 + FXT.hit.slam.lift_m);
    expect(vys.filter((v) => v >= 2.5).length).toBeGreaterThanOrEqual(20);
  });
});

describe('a hit at the edge of the shape feels like one at the centre (Task 43)', () => {
  // basic_melee: 3.6 m, 90°; the attacker at the origin facing −Z
  const act = { skill: 'basic_melee', geometry: 'cone' as const, t0: 499_900, startup: 200, active: 100, recovery: 450, yaw: 0 };
  const edge: [number, number, number] = [Math.sin(44 * (Math.PI / 180)) * 3.5, 0, -Math.cos(44 * (Math.PI / 180)) * 3.5];
  const centre: [number, number, number] = [0, 0, -1.5];
  const run = (pos: [number, number, number]) => {
    const { pools, fx } = setup();
    const A = body({ team: 0, pos: [0, 0, 0], action: act, rig: fakeRig([[0.3, 1.2, -0.6], [0.2, 1.1, -1.2]]) });
    const R = body({ pos });
    const w = world({ 2: R, 3: A });
    fx.hit({ src: 3, dst: 2, skill: 'basic_melee' }, skill('basic_melee'), w);
    fx.update({ ...w, now: w.now + 200 });
    const calls = (f: unknown) => (f as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    return { lit: pools.lit.live, add: pools.add.live, flash: calls(R.rig.flash), stop: calls(R.rig.addHitStop), atk: calls(A.rig.addHitStop) };
  };
  it('the outer 30 % of the cone (3.5 m, 44° off) gets the same flash, stops, sparks, debris and burst as the centre', () => {
    const e = run(edge), c = run(centre);
    expect(e).toEqual(c);
    expect(e.lit).toBeGreaterThan(0);
    expect(e.add).toBeGreaterThan(0);
    expect(e.flash).toBeGreaterThan(0);
  });
  it('my own swing pre-stops a target at the edge as at the centre', () => {
    const aim = { yaw: 0, pitch: 0, gx: 0, gz: 0 };
    expect(preHitstopTargets(skill('basic_melee')!, { x: 0, z: 0, yaw: 0 }, aim, [{ id: 7, x: edge[0], z: edge[2] }, { id: 8, x: 0, z: -1.5 }])).toEqual([7, 8]);
  });
});

describe('HitFx.shatter (Task 8: a cage pillar leaving)', () => {
  it('throws the building debris in ice colours from three heights, at once', () => {
    const { pools, fx } = setup();
    fx.shatter([4, 11.5, -2], [1.8, 3.5, 1.8]);
    expect(pools.lit.live).toBe(3 * FXT.debris[1]);
    expect(fx.pending).toBe(0);
    pools.step(0, 1e-4, () => -100);
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), c = new THREE.Color();
    let iceN = 0, lo = Infinity, hi = -Infinity;
    for (let i = 0; i < pools.lit.mesh.count; i++) {
      pools.lit.mesh.getMatrixAt(i, m);
      m.decompose(p, q, s);
      if (s.x <= 0) continue;
      lo = Math.min(lo, p.y); hi = Math.max(hi, p.y);
      pools.lit.mesh.getColorAt(i, c);
      if (c.b > 0.9 && c.r < c.b) iceN++; // ice blue or pale, not the building grey
    }
    expect(iceN).toBeGreaterThan(FXT.debris[1]);
    expect(hi - lo).toBeGreaterThan(1.5);
  });
});
