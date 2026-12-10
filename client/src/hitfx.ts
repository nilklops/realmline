// Hit feel rules (spec 3 a, 6.11): which hits flash, stop, throw debris and shake, by power tier and
// target kind. Pure rules plus the stepped flash curve and the camera shake; every value comes from FXT.
import * as THREE from 'three/webgpu';
import type { Action } from './actors';
import { type CubeSpawn, type FxPools, rng } from './fxpool';
import type { FxTier } from './fxbudget';
import { ANIM, FXT, type Geometry, type SkillDef } from './master';
import type { ActorRig } from './rigs';
import { type CastAim, type CasterPos, shapeContains, shapeForCast } from './telegraph';
import type { CameraFeel } from './camfeel';
import { palette } from './voxchars';

type V3 = [number, number, number];

export type Tier = 0 | 1 | 2;

/** light / medium / heavy by master power; power 0 (pure control skills) counts as medium */
export function powerTier(power: number): Tier {
  if (power === 0) return 1;
  if (power < FXT.power_mid) return 0;
  if (power < FXT.power_heavy) return 1;
  return 2;
}

/** melee shapes get hitstop and shake the camera for the attacker */
export const isMelee = (g: Geometry | null | undefined): boolean => g === 'cone' || g === 'circle' || g === 'dash';

export type TargetKind = 'player' | 'dummy' | 'summon' | 'building';

/** shake: whose shake ('camera': mine, with trauma, kickM toward the blow and fovDeg narrowing; 'building': its own) */
export interface HitFeel { flash: number; hitstopMs: number; debris: number; sparks: number; shake: 'camera' | 'building' | null; trauma: number; kickM: number; fovDeg: number; metalSpark: boolean }

const HFX = FXT.hit;
/** flash strength of a light hit (medium and heavy flash at 1) */
const LIGHT_FLASH = 0.6;

const NOTHING: Readonly<HitFeel> = { flash: 0, hitstopMs: 0, debris: 0, sparks: 0, shake: null, trauma: 0, kickM: 0, fovDeg: 0, metalSpark: false };

/**
 * The feel of one hit. A DoT tick (status set) shows nothing; a blocked hit only throws metal sparks;
 * a building gets debris and its own shake; bodies flash, throw debris and sparks, and melee hits on
 * players and dummies within hitstop_max_m of the camera stop. The camera shakes for hits on me and my
 * hits on me and my own hits: trauma by FXT.feel (melee strong, ranged light, taken strongest), a kick for melee and
 * taken blows, an FOV punch on my heavy melee blow (camfeel.ts applies the player's 揺れ setting).
 */
export function hitFeel(target: TargetKind, hit: { blocked: boolean; status?: string; geometry: Geometry | null; power: number },
  me: { isSrc: boolean; isDst: boolean }, camDistM: number): HitFeel {
  if (hit.status) return { ...NOTHING };
  if (hit.blocked) return { ...NOTHING, sparks: HFX.block_sparks, metalSpark: true };
  const tier = powerTier(hit.power);
  const debris = FXT.debris[tier];
  if (target === 'building') return { ...NOTHING, debris, shake: 'building' };
  const melee = isMelee(hit.geometry);
  const stops = target !== 'summon' && melee && camDistM <= FXT.hitstop_max_m;
  const camera = me.isDst || me.isSrc;
  const F = FXT.feel;
  return {
    flash: tier === 0 ? LIGHT_FLASH : 1,
    hitstopMs: stops ? FXT.hitstop_ms[tier] : 0,
    debris,
    sparks: HFX.sparks[tier],
    shake: camera ? 'camera' : null,
    trauma: me.isDst ? F.hurt_trauma[tier] : me.isSrc ? (melee ? F.melee_trauma : F.ranged_trauma)[tier] : 0,
    kickM: me.isDst ? F.hurt_kick_m[tier] : me.isSrc && melee ? F.melee_kick_m[tier] : 0,
    fovDeg: me.isSrc && !me.isDst && melee && tier === 2 ? F.heavy_fov_deg : 0,
    metalSpark: false,
  };
}

/** the flash holds each step for flash_ms / 4, then is off */
export const FLASH_STEPS: readonly number[] = [1, 0.6, 0.3, 0.12, 0];
/** the colour a flashing body is mixed towards */
export const FLASH_RGB: readonly [number, number, number] = [0.85, 0.85, 0.82];

export function flashAt(sinceMs: number, strength: number): number {
  if (sinceMs < 0) return 0;
  const i = Math.floor(sinceMs / (FXT.flash_ms / 4));
  return i >= 4 ? 0 : FLASH_STEPS[i] * strength;
}

// ---------------------------------------------------------------- self pre-hitstop (spec 6.11 先出し)

/**
 * e (ms since t0) at which the attacker's swing stops for contact i: S + i·hit_interval_ms (plan
 * decision 3), or for a leap the visual slam S + A + end_add_ms (M3 decision 3).
 */
export function attackerStopE(sk: SkillDef, i: number): number {
  const vd = ANIM.visual_dash[sk.id];
  if (vd?.shape === 'leap') return sk.startup_ms + sk.active_ms + vd.end_add_ms;
  return sk.startup_ms + i * sk.hit_interval_ms;
}

/** every contact i < hit_count whose stop moment lies in (prevE, e] */
export function contactsCrossed(prevE: number, e: number, sk: SkillDef): number[] {
  const out: number[] = [];
  const n = Math.max(1, sk.hit_count);
  for (let i = 0; i < n; i++) {
    const at = attackerStopE(sk, i);
    if (prevE < at && at <= e) out.push(i);
  }
  return out;
}

/** the targets my own melee cast will likely hit: ids whose (x, z) lies inside its ground shape */
export function preHitstopTargets(sk: SkillDef, caster: CasterPos, aim: CastAim,
  targets: readonly { id: number; x: number; z: number }[]): number[] {
  if (!isMelee(sk.geometry)) return [];
  const shapes = shapeForCast(sk, caster, aim);
  return targets.filter((t) => shapes.some((s) => shapeContains(s, t.x, t.z))).map((t) => t.id);
}

/** which (action t0, target) pairs already had a pre-stop, so the confirmed hit does not stop again */
export class PreStopLedger {
  private readonly keys = new Map<string, number>();
  mark(actionT0: number, target: number): void { this.keys.set(`${actionT0}:${target}`, actionT0); }
  has(actionT0: number, target: number): boolean { return this.keys.has(`${actionT0}:${target}`); }
  /** drops every key whose action t0 is older than olderThanT0 */
  prune(olderThanT0: number): void {
    for (const [k, t0] of this.keys) if (t0 < olderThanT0) this.keys.delete(k);
  }
}

// ---------------------------------------------------------------- the hit feel in the game (spec 6.11)

/** A queue of items due at a time: drain hands over every item with at ≤ now, in at order. */
export class TimedQueue<T> {
  private ats: number[] = [];
  private items: T[] = [];
  private head = 0;

  get length(): number {
    return this.ats.length - this.head;
  }

  push(at: number, item: T): void {
    // insert after every item due at or before `at` (stable for equal times)
    let lo = this.head, hi = this.ats.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.ats[mid] <= at) lo = mid + 1;
      else hi = mid;
    }
    this.ats.splice(lo, 0, at);
    this.items.splice(lo, 0, item);
  }

  /** writes the due items into `out` (cleared first) and returns their count */
  drain(now: number, out: T[]): number {
    out.length = 0;
    while (this.head < this.ats.length && this.ats[this.head] <= now) out.push(this.items[this.head++]);
    if (this.head === this.ats.length) {
      this.ats.length = 0;
      this.items.length = 0;
      this.head = 0;
    } else if (this.head > 64) {
      this.ats.splice(0, this.head);
      this.items.splice(0, this.head);
      this.head = 0;
    }
    return out.length;
  }
}

/** the skills whose cast slams the ground (a dust ring at the slam) */
const SLAMS: readonly string[] = ['leap_strike', 'quake', 'heavy_cleave'];
/** the slams that also shake my camera when I am within FXT.shake_near_m of the caster */
export const LANDING_SLAMS: readonly string[] = ['leap_strike', 'quake'];

/** e (ms since t0) of the slam: a leap lands at its visual slam S + A + end_add_ms, the others at S; null for no slam */
export function slamE(sk: SkillDef): number | null {
  if (!SLAMS.includes(sk.id)) return null;
  const vd = ANIM.visual_dash[sk.id];
  return vd?.shape === 'leap' ? sk.startup_ms + sk.active_ms + vd.end_add_ms : sk.startup_ms;
}

export const DEBRIS_BUILDING: readonly string[] = ['#9a9286', '#7d6a52'];
export const DUST_COLOURS: readonly string[] = ['#b9a983', '#a89874', '#cdbf9c', '#9a8a5e'];
export const SPARK_COLOURS: readonly string[] = ['#fff6c0', '#ffd060', '#ffffff'];
export const VIOLET_SPARKS: readonly string[] = ['#a45be0', '#d7a8ff'];
/** a cage pillar's shatter (Task 8): the building debris in its ice, with a few embers from its veins */
export const DEBRIS_ICE: readonly string[] = ['#9fe3ff', '#e8f8ff', '#9fe3ff', '#ff7a3c'];

/** a body as the hit feel sees it; pos is the drawn feet */
export interface HitBody { rig: ActorRig; kind: 'player' | 'dummy' | 'summon'; self: boolean; team: number; pos: V3; action: Action | null }

/** the scene as the hit feel sees it (now: performance.now; serverNow and drawT: the server clock) */
export interface HitWorld {
  now: number; serverNow: number; drawT: number; camPos: V3; meId: number;
  body(id: number): HitBody | null;
  /** centre of the building box (scene.buildingPos) */
  building(id: number): V3 | null;
  /** the projectile impact point on dst (the last projEnd within 1.5 m / 200 ms) */
  impact(dst: number): V3 | null;
  groundAt(x: number, z: number): number;
}

/** what a cast's element adds at a hit point (ElementFx, Task 29) */
export interface ElemImpact { impact(sk: SkillDef | undefined, pos: V3, now: number, tier?: FxTier): void }

/** a hit's effects waiting for their wall time; P and the bodies are looked up at drain time */
interface HitEvent {
  k: 'hit';
  src: number; dst: number; sk: SkillDef | undefined; feel: HitFeel; seed: number;
  /** a tower shot: the tower's id (the debris flies away from it), else null */
  tower: number | null;
  /** where the receiver was at the hit, if it is gone by the drain */
  fallback: V3;
  team: number; dummy: boolean;
  /** the fx budget tier (fxbudget.ts): the cubes only; the body flash, stops and shakes always */
  tier: FxTier;
}
interface SlamEvent { k: 'slam'; caster: number; sk: SkillDef; seed: number; tier: FxTier }
type FxEvent = HitEvent | SlamEvent;

/** the most (ms) a dash contact may hold a receiver's moment back */
export const DASH_WAIT_MAX_MS = 400;

/** e (ms since t0) at which the attacker's drawn visual dash (geometry 'dash') meets a body at rPos, or null */
export function dashContactE(A: HitBody | null, sk: SkillDef | undefined, rPos: V3): number | null {
  const act = A?.action;
  if (!A || !act || !sk || sk.geometry !== 'dash' || act.skill !== sk.id || !ANIM.visual_dash[sk.id]) return null;
  return A.rig.dashContactE?.(act.t0, rPos[0], rPos[2]) ?? null;
}

/** the usual receiver's moment of a hit in wall time: now for me, interp_delay_ms later for a remote (M3 decision 4) */
export const receiverBaseWall = (rSelf: boolean, w: HitWorld): number => w.now + (rSelf ? 0 : w.serverNow - w.drawT);

/**
 * Task 34: the receiver's moment of a hit in wall time (performance.now). A hit from a visual dash (a
 * leap's slam, a run or hop passing the receiver) shows when the attacker's drawn body makes that contact:
 * an observer draws the attacker interp_delay_ms behind, so the moment waits past the usual one; my own
 * charge passes a remote ahead of that remote's drawn time, so it comes before it. Never before the hit
 * arrived (now), at most DASH_WAIT_MAX_MS past the usual moment. Any other hit: the usual moment
 * (receiverBaseWall). The attacker's drawn time: its own t0 clock for me, drawT for a remote.
 */
export function receiverWall(rSelf: boolean, rPos: V3, A: HitBody | null, sk: SkillDef | undefined, w: HitWorld): number {
  const base = receiverBaseWall(rSelf, w);
  const e = dashContactE(A, sk, rPos);
  if (e === null) return base;
  const t0 = A!.action!.t0;
  const contact = A!.self ? t0 + e : w.now + (t0 + e - w.drawT);
  return Math.min(base + DASH_WAIT_MAX_MS, Math.max(w.now, contact));
}

/** a wall time (performance.now) on the receiver's rig clock: performance.now for me, drawT for a remote */
export const rigClockOf = (rSelf: boolean, wall: number, w: HitWorld): number => (rSelf ? wall : w.drawT + (wall - w.now));

/** a body's chest above its feet */
const CHEST_Y = 1.0;
/** debris and spark strength per tier */
const TIER_POWER: readonly [number, number, number] = [0.8, 1, 1.25];
/** metal sparks off the receiver's chest towards the attacker when it has no shield points */
const SHIELD_REACH_M = 0.35;
/**
 * a blade point farther than this (m) from the receiver's chest is not at the body (the swing is already in
 * its recovery when a remote receiver's moment is drawn, or a leap is still in the air): the chest instead
 */
const BLADE_NEAR_M = 1.0;
/** ledger keys older than this (ms) are dropped */
const LEDGER_KEEP_MS = 10_000;

/** one character grain (m): debris, spark and dust cubes are whole grains */
const GRAIN = 0.022;

const colours = (hex: readonly string[]) => hex.map((h) => new THREE.Color(h));
const C_BUILDING = colours(DEBRIS_BUILDING), C_DUST = colours(DUST_COLOURS), C_SPARK = colours(SPARK_COLOURS), C_ICE = colours(DEBRIS_ICE);

/**
 * The hit feel in the game (spec 6.11, "3 a"): flash and hitstop at the receiver's moment (M3 decision 4),
 * the attacker's stop at its contact, the self pre-stop at my own contact, and debris, sparks, dust and
 * shakes queued in wall time. Visual only: it never touches the sim or the wire.
 */
export class HitFx {
  private readonly queue = new TimedQueue<FxEvent>();
  private readonly due: FxEvent[] = [];
  private readonly pts: THREE.Vector3[] = [];
  private readonly spawnArg: CubeSpawn = { pos: [0, 0, 0], vel: [0, 0, 0], size: 0, life: 0, colour: new THREE.Color() };
  private readonly cloth = new Map<string, THREE.Color[]>();

  constructor(
    private readonly pools: FxPools,
    private readonly shake: CameraFeel,
    private readonly buildings: { shake(id: number, now: number): void },
    private readonly ledger: PreStopLedger,
    private readonly elem: ElemImpact | null,
  ) {}

  /** queued events not yet fired */
  get pending(): number {
    return this.queue.length;
  }

  /** a server hit (spec 6.11): flash and stops now, the rest when the receiver's moment is drawn */
  hit(m: { src: number; dst: number; blocked?: boolean; status?: string; skill?: string }, sk: SkillDef | undefined, w: HitWorld, tier: FxTier = 'full'): void {
    const R = w.body(m.dst), A = w.body(m.src);
    const B = R ? null : w.building(m.dst);
    if (!R && !B) return;
    const at = R ? R.pos : B!;
    const feel = hitFeel(R?.kind ?? 'building', { blocked: !!m.blocked, status: m.status, geometry: sk?.geometry ?? null, power: sk?.power ?? 0 },
      { isSrc: m.src === w.meId, isDst: m.dst === w.meId }, dist(at, w.camPos));
    if (feel.flash === 0 && feel.debris === 0 && feel.sparks === 0 && !feel.metalSpark) return;
    const wall = receiverWall(!!R?.self, at, A, sk, w), rAt = rigClockOf(!!R?.self, wall, w);
    if (R && feel.flash > 0) R.rig.flash(rAt, feel.flash);
    if (R && feel.hitstopMs > 0 && m.src !== w.meId) {
      // my own hits stop only at my contact (selfContact), never again when the server confirms
      R.rig.addHitStop(rAt, feel.hitstopMs);
      const act = A?.action;
      if (A && sk && act && act.skill === m.skill && dist(A.pos, w.camPos) <= FXT.hitstop_max_m) {
        const n = Math.max(1, sk.hit_count), iv = sk.hit_interval_ms;
        const i = iv > 0 ? Math.min(n - 1, Math.max(0, Math.round((w.serverNow - act.t0 - sk.startup_ms) / iv))) : 0;
        A.rig.addHitStop(act.t0 + (dashContactE(A, sk, at) ?? attackerStopE(sk, i)), feel.hitstopMs);
      }
    }
    this.queue.push(wall, {
      k: 'hit', src: m.src, dst: m.dst, sk, feel, seed: seedOf(m.src, m.dst, w.now), tower: null,
      fallback: R ? [R.pos[0], R.pos[1] + CHEST_Y, R.pos[2]] : [B![0], B![1], B![2]], team: R?.team ?? 0, dummy: R?.kind === 'dummy', tier,
    });
  }

  /**
   * The receiver's moment (wall time) of a hit from a visual dash (receiverWall), or null for any other
   * hit: the number and the reaction cue go with it too. held: later than the usual moment (the cue must
   * not fire on the hitstun edge before it).
   */
  dashMoment(src: number, dst: number, sk: SkillDef | undefined, w: HitWorld): { wall: number; held: boolean } | null {
    const R = w.body(dst), A = w.body(src);
    const at = R ? R.pos : w.building(dst);
    if (!at || dashContactE(A, sk, at) === null) return null;
    const self = !!R?.self, wall = receiverWall(self, at, A, sk, w);
    return { wall, held: wall > receiverBaseWall(self, w) };
  }

  /** a tower's shot that hit dst: the receiver's side as for a hit from a projectile (flash and debris, no stop) */
  towerShot(towerId: number, dst: number, w: HitWorld, tier: FxTier = 'full'): void {
    const R = w.body(dst);
    if (!R) return;
    const feel = hitFeel(R.kind, { blocked: false, geometry: 'projectile', power: 0 }, { isSrc: false, isDst: dst === w.meId }, dist(R.pos, w.camPos));
    R.rig.flash(R.self ? w.now : w.serverNow, feel.flash);
    this.queue.push(this.wall(R, w), {
      k: 'hit', src: towerId, dst, sk: undefined, feel, seed: seedOf(towerId, dst, w.now), tower: towerId,
      fallback: [R.pos[0], R.pos[1] + CHEST_Y, R.pos[2]], team: R.team, dummy: R.kind === 'dummy', tier,
    });
  }

  /** a cast: schedules the slam's dust ring (and the landing's camera shake) at the drawn slam */
  cast(sk: SkillDef, casterId: number, t0: number, clock: 'self' | 'remote', w: HitWorld, tier: FxTier = 'full'): void {
    const e = slamE(sk);
    if (e === null || tier === 'none') return;
    const at = clock === 'self' ? t0 + e : w.now + (t0 + e - w.drawT);
    this.queue.push(at, { k: 'slam', caster: casterId, sk, seed: seedOf(casterId, 0, t0), tier });
  }

  /**
   * My own melee contact i (spec 6.11 先出し): every drawn target inside the skill's shape stops now,
   * and so does my body, once per contact; the ledger keeps the server's hit from stopping again.
   */
  selfContact(me: HitBody, sk: SkillDef, i: number, targets: readonly { id: number; x: number; z: number }[], w: HitWorld): void {
    const act = me.action;
    if (!act) return;
    const hits = preHitstopTargets(sk, { x: me.pos[0], z: me.pos[2], yaw: act.yaw }, { yaw: act.yaw, pitch: 0, gx: me.pos[0], gz: me.pos[2] }, targets);
    const ms = FXT.hitstop_ms[powerTier(sk.power)];
    let stopped = false;
    for (const id of hits) {
      if (this.ledger.has(act.t0, id)) continue;
      const T = w.body(id);
      if (!T) continue;
      if (!stopped) me.rig.addHitStop(act.t0 + attackerStopE(sk, i), ms);
      stopped = true;
      T.rig.addHitStop(w.serverNow, ms);
      this.ledger.mark(act.t0, id);
    }
  }

  /**
   * A cage pillar that left (broken or expired): the heavy building debris in ice colours, thrown from
   * three heights up the pillar, so the column reads as bursting apart. Now, not queued (no hit to wait for).
   */
  shatter(centre: V3, size: V3): void {
    const r = rng(seedOf(Math.round(centre[0] * 100), Math.round(centre[2] * 100), 7));
    const n = FXT.debris[1], grains = HFX.debris_grains[2];
    for (const k of [-0.3, 0, 0.3]) this.debris([centre[0], centre[1] + k * size[1], centre[2]], [0, 0, 0], n, C_ICE, TIER_POWER[1], grains, r);
  }

  /** fires the queued debris, sparks, dust and shakes whose wall time has come */
  update(w: HitWorld): void {
    this.ledger.prune(w.now - LEDGER_KEEP_MS);
    if (this.queue.drain(w.now, this.due) === 0) return;
    // the queue hands items over in time order; their own time is what the shakes start from
    for (const ev of this.due) {
      // lite: 1 in lite_keep cubes, shorter, no burst core (its light)
      const lite = ev.tier === 'lite';
      if (lite) this.pools.lite(true);
      if (ev.k === 'hit') this.fireHit(ev, w);
      else this.fireSlam(ev, w);
      if (lite) this.pools.lite(false);
    }
    this.due.length = 0;
  }

  /** the receiver's moment in wall time (M3 decision 4) */
  private wall(R: HitBody | null, w: HitWorld): number {
    return receiverBaseWall(!!R?.self, w);
  }

  private fireHit(ev: HitEvent, w: HitWorld): void {
    const { feel, sk } = ev;
    const R = w.body(ev.dst), A = ev.tower === null ? w.body(ev.src) : null;
    const from = ev.tower !== null ? w.building(ev.tower) : A?.pos ?? null;
    const chest: V3 = R ? [R.pos[0], R.pos[1] + CHEST_Y, R.pos[2]] : ev.fallback;
    const r = rng(ev.seed);
    const tier = powerTier(sk?.power ?? 0), power = TIER_POWER[tier];
    if (ev.tier === 'none' || ev.tier === 'mark') {
      // far: no cubes but a mark's one burst core (a shake is mine, and mine are full)
      if (ev.tier === 'mark') this.burst(feel.metalSpark ? this.shieldPoint(R, chest, from) : chest, 1, HFX.burst.size[Math.max(1, tier)], r);
      return;
    }
    if (feel.metalSpark) {
      const P = this.shieldPoint(R, chest, from);
      this.sparks(P, away(from, P), feel.sparks, C_SPARK, 1, HFX.spark_grains[1], r);
      return;
    }
    const P = this.hitPoint(ev, R, A, chest, w);
    const dir = away(from, P);
    const g = sk?.geometry;
    if (feel.debris > 0) this.debris(P, dir, feel.debris, R || ev.tower !== null ? this.clothOf(ev.team, ev.dummy) : C_BUILDING, power, HFX.debris_grains[tier], r);
    if (feel.sparks > 0) this.sparks(P, dir, feel.sparks, C_SPARK, power, HFX.spark_grains[tier], r);
    // a projectile's impact already flashed where it landed (ElementFx.impact at projEnd)
    if (g !== 'projectile' && g !== 'arc' && ev.tier === 'full') this.burst(P, HFX.burst.n[tier], HFX.burst.size[tier], r);
    const at = w.now;
    if (feel.shake === 'camera') {
      this.shake.add(at, feel.trauma);
      if (feel.kickM > 0) {
        // struck: along the blow (away from the attacker); striking: toward the target
        const k = ev.dst === w.meId ? dir : A ? away(A.pos, P) : dir;
        this.shake.kick(at, k[0], k[1] * 0.4, k[2], feel.kickM);
      }
      if (feel.fovDeg > 0) this.shake.fov(at, feel.fovDeg);
    }
    else if (feel.shake === 'building') this.buildings.shake(ev.dst, at);
    if (this.elem && sk && g !== 'projectile' && g !== 'arc') this.elem.impact(sk, P, at, ev.tier);
  }

  /** where the blow lands: a melee blade's point nearest the chest (when at the body), a projectile's impact, the building, else the chest */
  private hitPoint(ev: HitEvent, R: HitBody | null, A: HitBody | null, chest: V3, w: HitWorld): V3 {
    if (!R && ev.tower === null) return w.building(ev.dst) ?? ev.fallback;
    const g = ev.sk?.geometry;
    if (ev.tower !== null || g === 'projectile' || g === 'arc') return w.impact(ev.dst) ?? chest;
    if (A && isMelee(g)) {
      const n = A.rig.weaponPoints(this.pts);
      let best = -1, bd = Infinity;
      for (let k = 0; k < n; k++) {
        const p = this.pts[k], d = (p.x - chest[0]) ** 2 + (p.y - chest[1]) ** 2 + (p.z - chest[2]) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      if (best >= 0 && bd <= BLADE_NEAR_M * BLADE_NEAR_M) return [this.pts[best].x, this.pts[best].y, this.pts[best].z];
    }
    return chest;
  }

  /** the shield (spec 6.11 盾の位置): the middle of a shield-sword's shield trail points, else in front of the chest */
  private shieldPoint(R: HitBody | null, chest: V3, from: V3 | null): V3 {
    if (R && R.rig.weaponPoints(this.pts) === 4) {
      const a = this.pts[2], b = this.pts[3];
      return [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2];
    }
    const d = away(chest, from ?? chest);
    return [chest[0] + d[0] * SHIELD_REACH_M, chest[1], chest[2] + d[2] * SHIELD_REACH_M];
  }

  private fireSlam(ev: SlamEvent, w: HitWorld): void {
    const C = w.body(ev.caster);
    if (!C) return;
    const r = rng(ev.seed), s = this.spawnArg, d = HFX.slam;
    const cx = C.pos[0], cz = C.pos[2], y = w.groundAt(cx, cz);
    const g0 = d.grains[0], gn = d.grains[1] - d.grains[0] + 1;
    if (ev.tier === 'mark') {
      this.burst([cx, y + d.lift_m + 0.1, cz], 1, d.burst_size, r);
      return;
    }
    // a ring of dust kicked out and up from above the grass; every third cube climbs steeply (the vertical part)
    for (let i = 0; i < d.n; i++) {
      const a = r() * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a), sp = d.speed * (0.8 + r() * 0.4), up = i % 3 === 0;
      this.cube(s, cx + c * d.radius_m, y + d.lift_m + r() * 0.15, cz + sn * d.radius_m, c * sp * (up ? 0.4 : 1), up ? 2.5 + r() * 1.5 : 0.6 + r() * 1,
        sn * sp * (up ? 0.4 : 1), GRAIN * (g0 + Math.floor(r() * gn)), 0.5 + r() * 0.4, C_DUST[Math.floor(r() * C_DUST.length)]);
      s.g = -1.2; s.drag = 3; s.grow = 1.2; s.spin = 3;
      this.pools.lit.spawn(s);
    }
    if (ev.tier === 'full') this.burst([cx, y + d.lift_m + 0.1, cz], d.burst, d.burst_size, r);
    if (!LANDING_SLAMS.includes(ev.sk.id)) return;
    const me = w.body(w.meId);
    if (me && Math.hypot(me.pos[0] - cx, me.pos[2] - cz) <= FXT.shake_near_m) this.shake.add(w.now, FXT.feel.slam_trauma[powerTier(ev.sk.power)]);
  }

  private debris(P: V3, dir: V3, n: number, cols: readonly THREE.Color[], power: number, grains: number, r: () => number): void {
    const s = this.spawnArg;
    for (let i = 0; i < n; i++) {
      const k = (1.5 + r() * 3) * power;
      const vx = dir[0] * k + (r() - 0.5) * 4 * power, vz = dir[2] * k + (r() - 0.5) * 4 * power, vy = dir[1] * k + (1.5 + r() * 3.5) * power;
      this.cube(s, P[0] + (r() - 0.5) * 0.25, P[1] + (r() - 0.5) * 0.35, P[2] + (r() - 0.5) * 0.25, vx, vy, vz,
        GRAIN * (grains + Math.floor(r() * 2)), 0.55 + r() * 0.45, cols[i % cols.length]);
      s.g = -14; s.drag = 0.6;
      this.pools.lit.spawn(s);
    }
  }

  private sparks(P: V3, dir: V3, n: number, cols: readonly THREE.Color[], power: number, grains: number, r: () => number): void {
    const s = this.spawnArg;
    for (let i = 0; i < n; i++) {
      const k = (3 + r() * 5) * power;
      this.cube(s, P[0], P[1], P[2], dir[0] * k + (r() - 0.5) * 7, dir[1] * k + (r() - 0.3) * 6, dir[2] * k + (r() - 0.5) * 7,
        GRAIN * (grains + Math.floor(r() * 2)), 0.18 + r() * 0.16, cols[Math.floor(r() * cols.length)]);
      s.g = -6; s.drag = 3; s.spin = 30;
      this.pools.add.spawn(s);
    }
  }

  /**
   * the additive burst at P (none for n 0): a small pale-gold core of `size` m that swells by burst.grow, then
   * n − 1 cubes of 0.45-0.65 × size (at least 3 grains) thrown outward in every direction at about burst.speed, so it reads as a
   * spray of voxels and never as one card over the body
   */
  private burst(P: V3, n: number, size: number, r: () => number): void {
    const s = this.spawnArg, b = HFX.burst;
    if (n <= 0) return;
    this.cube(s, P[0], P[1], P[2], 0, 0, 0, size, b.life_s * 0.7, C_SPARK[0]);
    s.g = 0; s.drag = 6; s.grow = b.grow; s.spin = 4;
    this.pools.add.spawn(s);
    for (let i = 1; i < n; i++) {
      // a direction on the sphere, a little biased upward
      const yaw = r() * Math.PI * 2, dy = r() * 1.6 - 0.6, h = Math.sqrt(Math.max(0, 1 - Math.min(1, dy * dy)));
      const sp = b.speed * (0.7 + r() * 0.6), dx = Math.cos(yaw) * h, dz = Math.sin(yaw) * h;
      this.cube(s, P[0] + dx * 0.05, P[1] + dy * 0.05, P[2] + dz * 0.05, dx * sp, dy * sp, dz * sp,
        Math.max(GRAIN * 3, size * (0.45 + r() * 0.2)), b.life_s * (0.9 + r() * 0.5), C_SPARK[i % C_SPARK.length]);
      s.g = -3; s.drag = 4; s.grow = 0.2; s.spin = 10;
      this.pools.add.spawn(s);
    }
  }

  /** fills the one reused spawn argument (optional fields back to their defaults) */
  private cube(s: CubeSpawn, x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, colour: THREE.Color): void {
    const p = s.pos as [number, number, number], v = s.vel as [number, number, number];
    p[0] = x; p[1] = y; p[2] = z;
    v[0] = vx; v[1] = vy; v[2] = vz;
    s.size = size; s.life = life; s.colour = colour;
    s.g = s.drag = s.grow = s.spin = undefined;
    s.bounce = s.hold = undefined;
  }

  /** the receiver's two cloth colours (team colour and its dark), cached */
  private clothOf(team: number, dummy: boolean): THREE.Color[] {
    const key = `${team}:${dummy ? 1 : 0}`;
    let c = this.cloth.get(key);
    if (!c) {
      const p = palette(team, dummy);
      c = [new THREE.Color(p.cloth), new THREE.Color(p.clothD)];
      this.cloth.set(key, c);
    }
    return c;
  }
}

const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const seedOf = (src: number, dst: number, now: number) => (src * 7919 + dst * 31 + Math.floor(now)) >>> 0;

/** the horizontal unit direction from `from` to `to` (no source, or on top of it: zero, so the jitter alone spreads) */
function away(from: V3 | null, to: V3): V3 {
  if (!from) return [0, 0, 0];
  const dx = to[0] - from[0], dz = to[2] - from[2], d = Math.hypot(dx, dz);
  return d > 1e-6 ? [dx / d, 0, dz / d] : [0, 0, 0];
}
