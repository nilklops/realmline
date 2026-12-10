// The element of every infantry skill (spec 6.12): one table that names each skill's element, its
// projectile look, its area effect, its impact, and the blade or spark extras, plus the element colours
// and the impact bursts in the pools, and the cast and area effects scheduled on the caster's clock.
import * as THREE from 'three/webgpu';
import type { Action } from './actors';
import { dashWindow } from './anim/dash';
import { contactTimes, effectiveActive } from './anim/timing';
import type { V3 } from './camera';
import { type FxKind, type FxLayer, type FxSpec, fxFor, fxSpecForCast } from './fx';
import { ARROW_STICK_MS, type CubeSpawn, type FxPools, rng } from './fxpool';
import type { FxBudget, FxTier } from './fxbudget';
import { DUST_COLOURS, powerTier, slamE } from './hitfx';
import { ANIM, PFX, type SkillDef } from './master';
import { REACH_FX, ReachFx, type SlashArc, STREAK_SKILLS, sampleDelay, slashArc } from './reachfx';

export type Element = 'fire' | 'ice' | 'thunder' | 'poison' | 'dark' | 'arrow' | 'martial' | 'arcane' | 'light';
export type ProjLook = 'fireball' | 'crystal' | 'spear' | 'spark' | 'drip' | 'arrow' | 'crescent' | 'orb';
export type AreaKind = 'fireFan' | 'fireBurst' | 'flameRing' | 'frostRing' | 'icePillars' | 'lightningPillar' | 'lightningLine' | 'stormCloud'
  | 'poisonCloud' | 'blindCloud' | 'smokePuff' | 'shadowBurst' | 'arrowRain' | 'iceHail' | 'pierceStreak' | 'arcStreak' | 'groundCrack' | 'dustRing' | 'healSpring' | 'none';
export type ImpactLook = 'embers' | 'shards' | 'sparks' | 'drops' | 'splinters' | 'dust' | 'arcane' | 'motes';
export interface SkillFx { element: Element; projectile?: ProjLook; area?: AreaKind; impact: ImpactLook; blade?: 'fire' | 'poison'; violetSparks?: boolean }

const fire = (o: Partial<SkillFx> = {}): SkillFx => ({ element: 'fire', impact: 'embers', ...o });
const ice = (o: Partial<SkillFx> = {}): SkillFx => ({ element: 'ice', impact: 'shards', ...o });
const thunder = (o: Partial<SkillFx> = {}): SkillFx => ({ element: 'thunder', impact: 'sparks', ...o });
const poison = (o: Partial<SkillFx> = {}): SkillFx => ({ element: 'poison', impact: 'drops', ...o });
const dark = (o: Partial<SkillFx> = {}): SkillFx => ({ element: 'dark', impact: 'arcane', ...o });
const arrow = (o: Partial<SkillFx> = {}): SkillFx => ({ element: 'arrow', impact: 'splinters', ...o });
const martial = (o: Partial<SkillFx> = {}): SkillFx => ({ element: 'martial', impact: 'dust', ...o });
const arcane = (o: Partial<SkillFx> = {}): SkillFx => ({ element: 'arcane', impact: 'arcane', ...o });
/** the healer's light (祈り手): gold and leaf green, motes rising from whoever it reaches */
const light = (o: Partial<SkillFx> = {}): SkillFx => ({ element: 'light', impact: 'motes', ...o });

/** every infantry skill (MASTER.skills with a style) and its looks; summon skills are not here */
export const SKILL_FX: Readonly<Record<string, SkillFx>> = {
  // fire
  fire_bolt: fire({ projectile: 'fireball' }),
  fire_lance: fire({ projectile: 'fireball' }),
  fire_arrow: fire({ projectile: 'arrow' }),
  fire_burst: fire({ area: 'fireBurst' }),
  fire_ring: fire({ area: 'flameRing' }),
  inferno: fire({ area: 'fireFan' }),
  searing_edge: fire({ blade: 'fire' }),
  // ice
  ice_bolt: ice({ projectile: 'crystal' }),
  ice_spear: ice({ projectile: 'spear' }),
  brittle_ice: ice({ projectile: 'crystal' }),
  frost_wave: ice({ area: 'frostRing' }),
  ice_field: ice({ area: 'groundCrack' }),
  ice_hail: ice({ area: 'iceHail' }),
  // thunder
  lightning: thunder({ area: 'lightningPillar' }),
  thunder_push: thunder({ area: 'lightningPillar' }),
  lightning_line: thunder({ area: 'lightningLine' }),
  storm: thunder({ area: 'stormCloud' }),
  static_bind: thunder({ projectile: 'spark' }),
  // poison
  poison_arrow: poison({ projectile: 'drip' }),
  poison_cloud: poison({ area: 'poisonCloud' }),
  venom_dash: poison({ blade: 'poison' }),
  // dark
  blind_cloud: dark({ area: 'blindCloud' }),
  hide: dark({ area: 'smokePuff' }),
  ambush: dark({ area: 'shadowBurst' }),
  power_cut: dark({ violetSparks: true }),
  // arrows
  basic_bow: arrow({ projectile: 'arrow' }),
  slow_arrow: arrow({ projectile: 'arrow' }),
  longshot: arrow({ projectile: 'arrow' }),
  charged_arrow: arrow({ projectile: 'arrow' }),
  retreat_arrow: arrow({ projectile: 'arrow' }),
  arrow_arc: arrow({ projectile: 'arrow', area: 'arcStreak' }),
  arrow_rain: arrow({ area: 'arrowRain' }),
  piercing_arrow: arrow({ area: 'pierceStreak' }),
  // martial
  wind_cut: martial({ projectile: 'crescent' }),
  shock_line: martial({ area: 'groundCrack' }),
  quake: martial({ area: 'dustRing' }),
  whirlwind: martial({ area: 'dustRing' }),
  triple_cleave: martial({ area: 'dustRing' }),
  heavy_cleave: martial({ area: 'dustRing' }),
  repel: martial({ area: 'dustRing' }),
  shield_charge: martial({ area: 'dustRing' }),
  basic_melee: martial(),
  axe_strike: martial(),
  leap_strike: martial(),
  shield_strike: martial(),
  leg_cut: martial(),
  armor_cut: martial(),
  arm_cut: martial(),
  resolve: martial(),
  guard_stance: martial(),
  war_fury: martial(),
  // arcane
  basic_magic: arcane({ projectile: 'orb' }),
  focus: arcane(),
  // crafted skills (data/crafting.json, Task 8): existing looks in their weapon's element
  flame_slash: fire({ blade: 'fire' }),
  flame_charge: fire({ blade: 'fire' }),
  frost_bash: ice(),
  slowing_ring: ice({ area: 'frostRing' }),
  venom_blade: poison({ blade: 'poison' }),
  venom_mist: poison({ area: 'poisonCloud' }),
  thunder_arrow: thunder({ projectile: 'spark' }),
  thunder_strike: thunder({ area: 'lightningPillar' }),
  // frost and fire: an ice crystal that bursts into embers; the cage's pillars rise from a ring of frost
  frostfire_bolt: fire({ projectile: 'crystal' }),
  frostfire_cage: ice({ area: 'icePillars' }),
  thunderice_bolt: thunder({ projectile: 'spear' }),
  thunder_bind: thunder({ projectile: 'spark' }),
  // wind: a dust ring at the caster; the gale, a pale wall blown outward to its radius
  wind_blast: thunder({ area: 'dustRing' }),
  gale_burst: thunder({ area: 'frostRing' }),
  // the healer (2026-12-09): light; the spring a green pool on the ground for its ticks, the bursts round the caster
  // rings of light; the heal itself is shown on the healed (the 'heal' message: motes)
  basic_staff: light(),
  light_bolt: light({ projectile: 'orb' }),
  mend: light(),
  spring: light({ area: 'healSpring' }),
  aegis: light(),
  purify: light({ area: 'flameRing' }),
  tailwind: light({ area: 'dustRing' }),
  light_ring: light({ area: 'flameRing' }),
  // its crafted censer staff (香炉の錫杖, fire and poison cores): the healing smoke a pool like the spring's,
  // the embers a fire burst on the point
  incense_mend: light({ area: 'healSpring' }),
  ember_censer: fire({ area: 'fireBurst' }),
};

export const ELEMENT_COLOURS: Record<Element, readonly string[]> = {
  fire: ['#ff8a3a', '#ff4a1a', '#ffd060'],
  ice: ['#a8ecff', '#e8fbff', '#ffffff'],
  thunder: ['#bfe4ff', '#ffffff', '#8fc8ff'],
  poison: ['#8de06a', '#c8f070', '#5fae3a'],
  dark: ['#a45be0', '#3a1a55', '#1c0b2e'],
  arrow: ['#8b6f3a', '#e6d49a', '#ffffff'],
  martial: ['#f2efe6', '#b9a983', '#9a8a5e'],
  arcane: ['#d7a8ff', '#ffffff'],
  light: ['#ffe9a0', '#b8f08a', '#ffffff'],
};

/** basic_magic's orb: the caster's staff glow (voxchars staff heads) */
export const ORB_COLOUR: Record<'pyromancer' | 'frostbinder' | 'stormcaller' | 'mender', string> = {
  pyromancer: '#ff8a3a',
  frostbinder: '#9fe0ff',
  stormcaller: '#bfe4ff',
  mender: '#ffe9a0',
};

const colourCache = new Map<string, THREE.Color>();
/** one shared THREE.Color per hex (never mutated) */
export function colourOf(hex: string): THREE.Color {
  let c = colourCache.get(hex);
  if (!c) colourCache.set(hex, (c = new THREE.Color(hex)));
  return c;
}
const palette = (hex: readonly string[]): THREE.Color[] => hex.map(colourOf);
const C_FIRE = palette(ELEMENT_COLOURS.fire), C_ICE = palette(ELEMENT_COLOURS.ice), C_THUNDER = palette(ELEMENT_COLOURS.thunder);
const C_POISON = palette(ELEMENT_COLOURS.poison), C_ARROW = palette(ELEMENT_COLOURS.arrow), C_ARCANE = palette(ELEMENT_COLOURS.arcane);
const C_DUST = palette(DUST_COLOURS);
const C_ELEMENT: Record<Element, THREE.Color[]> = {
  fire: C_FIRE, ice: C_ICE, thunder: C_THUNDER, poison: C_POISON, dark: palette(ELEMENT_COLOURS.dark), arrow: C_ARROW,
  martial: palette(ELEMENT_COLOURS.martial), arcane: C_ARCANE, light: palette(ELEMENT_COLOURS.light),
};
/** the storm cloud's translucent cubes (veil pool): the dark underside, the body, the paler top (grey-blue) */
const C_CLOUD = palette(['#3c465a', '#56627c', '#7d8aa4']);
/** its lightning flickers (additive): white and the storm's pale blue */
const C_FLICKER = palette(['#ffffff', '#cfe0ff', '#9ec2ff']);
const C_CRACK = palette(['#3d3428', '#5a4c38']);
const C_SMOKE = palette(['#2a2a33', '#1e1e26', '#383844']);
const C_SHADOW = palette(['#3a1a55', '#1c0b2e', '#2a2a33']);
const C_VIOLET = colourOf('#a45be0'), C_VENOM = colourOf('#8de06a'), C_STREAK = palette(['#ffffff', '#fff3c8']);

/** the bright rim of a slash wave by element (Task 43): white, or the element's brightest colour */
const SLASH_RIM: Record<Element, THREE.Color> = {
  fire: C_FIRE[2], ice: colourOf('#ffffff'), thunder: colourOf('#ffffff'), poison: C_POISON[1], dark: C_ARCANE[0], arrow: colourOf('#ffffff'),
  martial: colourOf('#ffffff'), arcane: colourOf('#ffffff'), light: colourOf('#ffffff'),
};

/** the impact counts: twice spec 6.12's (user ruling 2026-11-30); each burst also flashes (fx.proj.flash) */
export const IMPACT_COUNTS: Readonly<Record<ImpactLook, { lit: number; add: number }>> = {
  embers: { lit: 0, add: 36 },
  shards: { lit: 32, add: 12 },
  sparks: { lit: 0, add: 28 },
  drops: { lit: 24, add: 0 },
  splinters: { lit: 20, add: 0 },
  dust: { lit: 28, add: 0 },
  arcane: { lit: 0, add: 24 },
  motes: { lit: 0, add: 20 },
};
/** each impact's flash colour after the white core */
const FLASH_TINT: Record<ImpactLook, THREE.Color> = {
  embers: C_FIRE[2], shards: C_ICE[0], sparks: C_THUNDER[0], drops: C_POISON[1], splinters: C_ARROW[1], dust: C_DUST[0], arcane: C_ARCANE[0], motes: colourOf('#ffe9a0'),
};
const C_WHITE = colourOf('#ffffff');

/**
 * The cast and area effect counts (spec 6.12 table; Task 30). The plan's numbers, raised for the user ruling
 * of 2026-11-30 (effects must read at play distance): about 2x the counts, cubes kept above the grass.
 */
export const AREA_FX = {
  /** every cast at S: an additive flash at the caster's weapon and `sparks` element sparks round it; self skills add a rising ring */
  glint: { sparks: 16, ring: 16 },
  /** fire legacy kinds (fire_burst, fire_ring): embers (plan 24) */
  embers: 48,
  /** extra cubes for the other legacy kinds so they read over the grass */
  sparksPillar: 32, sparksLinePerM: 2, poisonBubbles: 40, blindMotes: 40,
  /**
   * inferno: embers across ±30° (plan 80), speed 22–30 m/s, drag 2, life 0.5 s; they reach ~8 m of the
   * 15 m cone, so a sheet of slower flames also fills the cone out to its range
   */
  fireFan: 160, fireSheet: 140,
  /** frost_wave: ice cubes from a ring r 0.6 outward 9 m/s (plan 36), plus additive glints */
  frostRing: 96, frostGlints: 32,
  /** ice_field: pillars, stacked cubes each, shards at the shatter (plan 40) */
  icePillars: 10, pillarCubes: [6, 9] as const, iceShards: 80,
  /** storm: sparks at each bolt's foot (the cloud's counts are STORM_CLOUD) */
  boltSparks: 28,
  /**
   * arrow_rain: arrows (spec 20–30); each falls with a white tracer of `tracer` additive cubes `tracerGap` m
   * apart behind it, and lands with a flash, a white column, splinters and a dust ring. A ring of cubes every
   * `ringGap` m marks the radius from S until the last arrow is gone (review T30 #2: read and bounded at play
   * distance)
   */
  arrows: 24, landSplinters: 8, landStreak: 6, landDust: 12, tracer: 16, tracerGap: 0.2, ringGap: 0.25,
  /**
   * ice_hail (凍て霰, round 4): arrow_rain's volley in ice. `hail` shards fall nearly straight down, each with a
   * pale tracer of `hailTracer` cubes, and land with a white flash, `hailShards` ice shards and a little frost
   * mist; the radius is ringed in ice cubes like the volley's
   */
  hail: 20, hailTracer: 8, hailShards: 10, hailMist: 6,
  /** piercing_arrow: streak cubes per 0.5 m (plan 1), so the streak reads as one line */
  pierceRows: 4,
  /** shock_line: dark cubes per metre (plan 12), 5 steps 40 ms apart */
  crackPerM: 12, crackSteps: 5,
  /** dust ring cubes (plan 32) */
  dust: 48,
  /** hide: smoke cubes (plan 30) */
  smoke: 60,
  /** ambush: dark lit cubes and violet additive ones (plan 40 + 10) */
  shadowLit: 80, shadowAdd: 20,
  /** venom_dash: batches of afterimage cubes (plan 6 × 8, life 0.25 s) */
  venomBatches: 6, venomPerBatch: 24, venomLife: 0.4,
} as const;

/**
 * The storm (雷嵐) cloud, round 16: small translucent grey-blue cubes (the veil pool) in a few soft puffs 6.5 m over
 * the aim point, lit from inside by additive lightning flickers. By the fx budget's tier: `cubes` veil cubes,
 * `flickers` flicker bursts of `flickerCubes` additive cubes each over the cloud's life; a mark tier draws no cloud
 * (only its landing flash). The counts are exact: the lite path's 1-in-lite_keep thinning and shorter life do not
 * apply (the cloud must last until its last bolt).
 */
export const STORM_CLOUD = {
  full: { cubes: 90, puffs: 6, flickers: 8, flickerCubes: 4 },
  lite: { cubes: 30, puffs: 3, flickers: 3, flickerCubes: 2 },
  /** height over the aim point (m), cube sizes (m, in steps of 0.05), each puff's radius (m) */
  height: 6.5, size: [0.3, 0.45] as const, puffR: 1.3,
} as const;

/** arrow_rain: each arrow's fall time (ms) and its launch point relative to where it lands (a slight slant, all from one side) */
export const RAIN_FLIGHT_MS = 350;
const RAIN_FROM = [1.5, 18, 1] as const;
/** ice_hail: each shard's fall time (ms) and its start relative to where it lands (steeper than the arrows) */
export const HAIL_FLIGHT_MS = 400;
const HAIL_FROM = [0.6, 16, 0.4] as const;

/** what a scheduled cast event does */
type EvKind = 'legacy' | 'glint' | 'fireFan' | 'frostRing' | 'icePillars' | 'iceShatter' | 'stormCloud' | 'stormFlicker' | 'stormBolt'
  | 'arrowRain' | 'arrowLaunch' | 'arrowLand' | 'iceHail' | 'hailFall' | 'hailLand' | 'pierce' | 'crack' | 'dust' | 'smoke' | 'shadow' | 'venom'
  /** Task 43: a slash wave sample, a heavy skill's scuff ring, a line streak stretch, a dash wake stretch */
  | 'slash' | 'scuff' | 'streak' | 'wake'
  /** the fx budget's 'mark' tier: one flash where the cast lands (fxbudget.ts) */
  | 'mark';

/** one scheduled cast event: due when its clock reaches `at` */
interface CastEv {
  at: number;
  kind: EvKind;
  sk: SkillDef;
  x: number; y: number; z: number; yaw: number;
  /** the event's own random stream */
  seed: number;
  /** step index (contact, crack segment, batch) and its share u of the dash or line */
  i: number; u: number;
  /** the ribbon key block of a slash wave, streak or wake */
  key: number;
  caster: (() => V3 | null) | null;
  /** the fx budget tier of its cast (full or lite; a mark cast has only its 'mark' event) */
  tier: FxTier;
}

/** scheduled events at most per clock; a cast that finds its queue full drops the events that do not fit */
export const CAST_EV_CAP = 2048;

/** the queue of one clock: events sorted by `at`, fired from `head` */
class EvQueue {
  /**
   * The queued events live in evs[head, len), sorted by `at`. The array is preallocated to the cap and
   * never grows: an event is in the queue or in the free list, never both, so at most `cap` are queued,
   * and when an insert reaches the end the live events are moved back to the front (review T30 #1).
   */
  readonly evs: CastEv[];
  head = 0;
  len = 0;
  private readonly free: CastEv[] = [];

  constructor(readonly cap: number) {
    this.evs = new Array<CastEv>(cap);
    for (let i = 0; i < cap; i++) {
      const ev: CastEv = { at: 0, kind: 'glint', sk: null as unknown as SkillDef, x: 0, y: 0, z: 0, yaw: 0, seed: 0, i: 0, u: 0, key: 0, caster: null, tier: 'full' };
      this.evs[i] = ev;
      this.free.push(ev);
    }
  }

  get size(): number {
    return this.len - this.head;
  }

  /** a free event to fill and insert, or null when the queue is full */
  take(): CastEv | null {
    return this.free.pop() ?? null;
  }

  insert(ev: CastEv): void {
    const a = this.evs;
    if (this.len === this.cap) {
      // compact: fired slots below head are free (ev came from the free list, so size < cap)
      a.copyWithin(0, this.head, this.len);
      this.len -= this.head;
      this.head = 0;
    }
    let j = this.len++;
    while (j > this.head && a[j - 1].at > ev.at) {
      a[j] = a[j - 1];
      j--;
    }
    a[j] = ev;
  }

  /** the next due event (removed), or null */
  next(clockNow: number): CastEv | null {
    if (this.head >= this.len || this.evs[this.head].at > clockNow) return null;
    return this.evs[this.head++];
  }

  /** gives a fired event back; rewinds to the front once everything has fired */
  release(ev: CastEv): void {
    ev.sk = null as unknown as SkillDef;
    ev.caster = null;
    this.free.push(ev);
    if (this.head >= this.len) {
      this.len = 0;
      this.head = 0;
    }
  }
}

/** a stand-in Action for dashWindow (only the phase lengths are read) */
const dashAction = (sk: SkillDef): Action => ({ skill: sk.id, geometry: sk.geometry, t0: 0, startup: sk.startup_ms, active: sk.active_ms, recovery: sk.recovery_ms, yaw: 0 });

/**
 * The element effects in the pools: impact bursts at a hit or a shot's end (final), and the cast and area
 * effects, scheduled per cast on the caster's clock and fired by update(). Visual only.
 */
export class ElementFx {
  private readonly s: CubeSpawn = { pos: [0, 0, 0], vel: [0, 0, 0], size: 0, life: 0, colour: new THREE.Color() };
  private readonly r = rng(29);
  /** burst() sizes ×: fx.proj.impact_size_mul in impact() */
  private sizeMul = 1;
  /** the cast events of self casts (performance.now clock) and of remote casts (drawT clock) */
  private readonly qSelf = new EvQueue(CAST_EV_CAP);
  private readonly qRemote = new EvQueue(CAST_EV_CAP);
  /** the reseedable stream of the event being fired (mulberry32, as fxpool's rng) */
  private seed = 0;
  private readonly rand = (): number => {
    this.seed = (this.seed + 0x6d2b79f5) >>> 0;
    let t = this.seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  private readonly arrowFrom: [number, number, number] = [0, 0, 0];
  private readonly pt = { x: 0, y: 0, z: 0, yaw: 0 };
  private readonly bp: [number, number, number] = [0, 0, 0];
  private readonly arrowTo: [number, number, number] = [0, 0, 0];
  /** the reach effects (Task 43) and the scratch slash wave of the event being fired */
  private readonly reach: ReachFx;
  private readonly arc: SlashArc = { dir: 'rl', radius: 0, half: 0, yaw: 0, n: 0, sweepMs: 0 };
  /** the key block the next scheduled events take (sched) */
  private key = 0;
  /** the tier the next scheduled events take (cast) */
  private tierNow: FxTier = 'full';
  /** the fx budget (lights: impact flashes and cast glints); null: every light shows */
  budget: FxBudget | null = null;

  constructor(
    private readonly pools: FxPools,
    private readonly layer: FxLayer,
    private readonly groundAt: (x: number, z: number) => number,
  ) {
    this.reach = new ReachFx(pools, groundAt);
  }

  /** scheduled cast events not yet fired */
  get pending(): number {
    return this.qSelf.size + this.qRemote.size;
  }

  /**
   * Schedules the cast and area effects of a skill (spec 6.12): events at t0 + e on the caster's clock
   * ('self': update's now, 'remote': its drawT). `at` is the aim point for ground/arc skills, else the
   * caster. `caster` (optional) gives the caster's weapon point when the glint fires; without it the
   * glint is at `at`.
   */
  cast(sk: SkillDef, at: { x: number; y: number; z: number; yaw: number }, t0: number, clock: 'self' | 'remote', caster?: () => V3 | null, tier: FxTier = 'full'): void {
    if (tier === 'none') return;
    const fx = SKILL_FX[sk.id], q = clock === 'self' ? this.qSelf : this.qRemote;
    this.tierNow = tier;
    const S = sk.startup_ms, n = Math.max(1, sk.hit_count), iv = sk.hit_interval_ms, A2 = effectiveActive(sk.active_ms, n, iv);
    const base = (t0 * 131 + sk.id.length) >>> 0;
    let k = 0;
    const put = (e: number, kind: EvKind, i = 0, u = 0, x = at.x, z = at.z): void =>
      this.sched(q, t0 + e, kind, sk, x, at.y, z, at.yaw, (base + Math.imul(++k, 0x9e3779b9)) >>> 0, i, u, caster ?? null);
    // a barrage (land_ms) fires at S and falls L later: its area effects and contacts wait for the landing
    const L = sk.land_ms ?? 0, SL = S + L;
    if (tier === 'mark') {
      // far: one flash where it lands (a barrage's landing is gameplay information)
      put(SL, 'mark');
      return;
    }
    if (fxFor(sk)) put(SL, 'legacy');
    if (!fx) return; // summon skills: their legacy look only
    put(S, 'glint');
    const contacts = contactTimes(SL, n, iv);
    const vd = ANIM.visual_dash[sk.id];
    switch (fx.area) {
      case 'fireFan': put(SL, 'fireFan'); break;
      case 'frostRing': put(SL, 'frostRing'); break;
      case 'icePillars':
        put(SL, 'icePillars');
        put(SL + A2 + 700, 'iceShatter');
        break;
      case 'stormCloud': {
        // a barrage's cloud gathers when the cast fires and hangs over the mark through the wait
        put(L > 0 ? S : S - 200, 'stormCloud');
        // each bolt lands at a point within the radius, drawn from the cast's stream
        this.seed = base;
        const r = sk.radius_or_half_width_m;
        for (let i = 0; i < contacts.length; i++) {
          const a = this.rand() * Math.PI * 2, d = r * Math.sqrt(this.rand());
          put(contacts[i], 'stormBolt', i, 0, at.x + Math.cos(a) * d, at.z + Math.sin(a) * d);
        }
        break;
      }
      case 'arrowRain': put(SL, 'arrowRain'); break;
      case 'iceHail': put(SL, 'iceHail'); break;
      case 'pierceStreak': put(S, 'pierce'); break;
      case 'groundCrack':
        for (let i = 0; i < AREA_FX.crackSteps; i++) put(S + i * 40, 'crack', i);
        break;
      case 'dustRing':
        // the slam skills' ring belongs to HitFx (ruling T28b)
        if (slamE(sk) !== null) break;
        if (vd) {
          // a dash (shield_charge): puffs at 1/3, 2/3 and the end of its arc window, along the yaw
          const [w0, w1] = dashWindow(dashAction(sk), vd);
          for (let i = 1; i <= 3; i++) put(w0 + ((w1 - w0) * i) / 3, 'dust', i, i / 3);
        } else for (let i = 0; i < contacts.length; i++) put(contacts[i], 'dust', i);
        break;
      case 'smokePuff': put(S, 'smoke'); break;
      case 'shadowBurst': put(S, 'shadow'); break;
    }
    this.scheduleReach(sk, contacts, vd, put);
    if (fx.blade === 'poison' && vd) {
      // venom_dash: green afterimages along the dash
      const [w0, w1] = dashWindow(dashAction(sk), vd), nb = AREA_FX.venomBatches;
      for (let i = 0; i < nb; i++) put(w0 + ((w1 - w0) * i) / (nb - 1), 'venom', i, i / (nb - 1));
    }
  }

  /**
   * The reach effects of a cast (Task 43): a slash wave per contact over the effective cone (or a full turn
   * for a spin) plus a heavy skill's scuff ring, a streak along a line skill, a wake along a dash.
   */
  private scheduleReach(sk: SkillDef, contacts: readonly number[], vd: (typeof ANIM.visual_dash)[string] | undefined,
    put: (e: number, kind: EvKind, i?: number, u?: number) => void): void {
    const arc = slashArc(sk, 0, this.arc);
    if (arc) {
      for (const c of contacts) {
        this.key = this.reach.nextKey();
        for (let i = 0; i < arc.n; i++) put(c + sampleDelay(arc, i), 'slash', i);
      }
      // a heavy skill scuffs the ground round the feet; a slam skill's ring is HitFx's already (ruling T28b)
      if (powerTier(sk.power) === 2 && slamE(sk) === null) put(contacts[0], 'scuff');
    }
    if (STREAK_SKILLS.has(sk.id)) {
      this.key = this.reach.nextKey();
      const T = REACH_FX.streak;
      for (let i = 0; i < T.steps; i++) put(sk.startup_ms + i * T.step_ms, 'streak', i);
    }
    if (sk.geometry === 'dash' && sk.range_m > 0) {
      this.key = this.reach.nextKey();
      const [w0, w1] = vd ? dashWindow(dashAction(sk), vd) : [sk.startup_ms, sk.startup_ms + sk.active_ms];
      const n = Math.max(1, Math.ceil(sk.range_m / REACH_FX.wake.sample_m));
      for (let j = 1; j <= n; j++) put(w0 + ((w1 - w0) * j) / n, 'wake', j - 1, j / n);
    }
  }

  /** the burst at a hit or a shot's end: the skill's impact look, or 'arcane' for an unknown or summon skill */
  impact(sk: SkillDef | undefined, pos: V3, _now: number, tier: FxTier = 'full'): void {
    if (tier === 'none') return;
    const look = (sk && SKILL_FX[sk.id]?.impact) || 'arcane';
    if (tier === 'mark') {
      this.markFlash(pos[0], pos[1], pos[2], FLASH_TINT[look]);
      return;
    }
    // lite: no flash (its light), 1 in lite_keep cubes, shorter; full: the flash only with a light slot
    if (tier === 'full' && this.light(pos[0], pos[2])) this.flash(pos, look);
    if (tier === 'lite') this.pools.lite(true);
    this.impactCubes(look, pos);
    if (tier === 'lite') this.pools.lite(false);
  }

  /** whether a glow at (x, z) gets its light (the budget's nearest few; no budget: always) */
  private light(x: number, z: number): boolean {
    return this.budget ? this.budget.light(x, z) : true;
  }

  /** the 'mark' tier: one small additive flash cube, nothing else */
  private markFlash(x: number, y: number, z: number, c: THREE.Color): void {
    const s = this.s;
    this.sizeMul = 1;
    this.at(x, y, z, 0, 0, 0, PFX.flash.size, PFX.flash.life_s, c);
    s.g = 0; s.drag = 6; s.grow = PFX.flash.grow; s.spin = 0;
    this.pools.add.spawn(s);
  }

  private impactCubes(look: ImpactLook, pos: V3): void {
    const r = this.r, lit = this.pools.lit, add = this.pools.add;
    const n = IMPACT_COUNTS[look];
    this.sizeMul = PFX.impact_size_mul;
    switch (look) {
      case 'embers':
        // hot flecks thrown out that drift upward as they cool
        for (let i = 0; i < n.add; i++) {
          this.burst(pos, 1.5 + r() * 2.5, 0.5, 0.022 * (1 + Math.floor(r() * 2)), 0.35 + r() * 0.35, C_FIRE[i % C_FIRE.length]);
          this.s.g = 1; this.s.drag = 2.5;
          add.spawn(this.s);
        }
        break;
      case 'shards':
        // the crystal breaks: lit shards that fall and bounce, a few bright glints
        for (let i = 0; i < n.lit; i++) {
          this.burst(pos, 2 + r() * 3, 1.5, 0.022 * (1 + Math.floor(r() * 3)), 0.55 + r() * 0.4, C_ICE[i % C_ICE.length]);
          this.s.g = -14; this.s.drag = 0.6;
          lit.spawn(this.s);
        }
        for (let i = 0; i < n.add; i++) {
          this.burst(pos, 1 + r() * 2, 0.5, 0.022, 0.2 + r() * 0.1, C_ICE[1 + (i % 2)]);
          this.s.g = 0; this.s.drag = 4;
          add.spawn(this.s);
        }
        break;
      case 'sparks':
        for (let i = 0; i < n.add; i++) {
          this.burst(pos, 4 + r() * 5, 0.5, 0.02 + r() * 0.02, 0.15 + r() * 0.15, C_THUNDER[i % C_THUNDER.length]);
          this.s.g = -6; this.s.drag = 3; this.s.spin = 30;
          add.spawn(this.s);
        }
        break;
      case 'drops':
        for (let i = 0; i < n.lit; i++) {
          this.burst(pos, 1 + r() * 2, 2, 0.022 * (1 + Math.floor(r() * 2)), 0.6 + r() * 0.3, C_POISON[i % C_POISON.length]);
          this.s.g = -9; this.s.drag = 0.8; this.s.bounce = false;
          lit.spawn(this.s);
        }
        break;
      case 'splinters':
        for (let i = 0; i < n.lit; i++) {
          this.burst(pos, 2 + r() * 2.5, 1.5, 0.022 * (1 + Math.floor(r() * 2)), 0.5 + r() * 0.3, C_ARROW[i % C_ARROW.length]);
          this.s.g = -14; this.s.drag = 0.6;
          lit.spawn(this.s);
        }
        break;
      case 'dust':
        // a soft puff that swells and settles
        for (let i = 0; i < n.lit; i++) {
          this.burst(pos, 1 + r() * 1.5, 0.6, 0.04 + r() * 0.04, 0.5 + r() * 0.4, C_DUST[i % C_DUST.length]);
          this.s.g = -1.2; this.s.drag = 3; this.s.grow = 1.2; this.s.spin = 3;
          lit.spawn(this.s);
        }
        break;
      case 'motes': {
        // a heal: gold and green motes rising round the body
        const C = C_ELEMENT.light;
        for (let i = 0; i < n.add; i++) {
          const a = r() * Math.PI * 2, d = 0.2 + r() * 0.35;
          this.at(pos[0] + Math.cos(a) * d, pos[1] - 0.6 + r() * 0.8, pos[2] + Math.sin(a) * d, 0, 1.2 + r() * 1.4, 0, 0.022 * (1 + Math.floor(r() * 2)), 0.6 + r() * 0.4, C[i % C.length]);
          this.s.g = 0.6; this.s.drag = 1.2; this.s.spin = 3;
          add.spawn(this.s);
        }
        break;
      }
      default:
        for (let i = 0; i < n.add; i++) {
          this.burst(pos, 2 + r() * 2, 0.4, 0.022 * (1 + Math.floor(r() * 2)), 0.3 + r() * 0.2, C_ARCANE[i % C_ARCANE.length]);
          this.s.g = 0; this.s.drag = 3.5;
          add.spawn(this.s);
        }
    }
  }

  /** a brief additive flash at the hit point: a white core cube and smaller element-tinted ones that swell and fade */
  private flash(pos: V3, look: ImpactLook): void {
    const f = PFX.flash, s = this.s;
    for (let i = 0; i < f.n; i++) {
      this.sizeMul = 1;
      this.burst(pos, 0.3, 0, f.size * (1 - (0.6 * i) / Math.max(1, f.n)), f.life_s, i === 0 ? C_WHITE : FLASH_TINT[look]);
      s.g = 0; s.drag = 6; s.grow = f.grow; s.spin = 4;
      this.pools.add.spawn(s);
    }
  }

  private sched(q: EvQueue, at: number, kind: EvKind, sk: SkillDef, x: number, y: number, z: number, yaw: number, seed: number, i: number, u: number, caster: (() => V3 | null) | null): void {
    const ev = q.take();
    if (!ev) return;
    ev.at = at; ev.kind = kind; ev.sk = sk;
    ev.x = x; ev.y = y; ev.z = z; ev.yaw = yaw;
    ev.seed = seed; ev.i = i; ev.u = u; ev.key = this.key; ev.caster = caster; ev.tier = this.tierNow;
    q.insert(ev);
  }

  /** fires the cast events that are due: self ones by `now`, remote ones by `drawT`; spawns are stamped with `now` */
  update(now: number, drawT: number): void {
    this.drain(this.qSelf, now, now);
    this.drain(this.qRemote, drawT, now);
  }

  private drain(q: EvQueue, clockNow: number, now: number): void {
    for (let ev = q.next(clockNow); ev; ev = q.next(clockNow)) {
      this.seed = ev.seed;
      this.sizeMul = 1;
      const lite = ev.tier === 'lite';
      if (lite) this.pools.lite(true);
      this.fire(ev, now, q);
      if (lite) this.pools.lite(false);
      q.release(ev);
    }
  }

  private fire(ev: CastEv, now: number, q: EvQueue): void {
    const sk = ev.sk, fx = SKILL_FX[sk.id], r = this.rand, s = this.s, lit = this.pools.lit, add = this.pools.add;
    const fwdX = -Math.sin(ev.yaw), fwdZ = -Math.cos(ev.yaw);
    const ground = (x: number, z: number) => this.groundAt(x, z);
    switch (ev.kind) {
      case 'mark': {
        const el = fx?.element ?? 'arcane';
        this.markFlash(ev.x, ev.y + 0.6, ev.z, C_ELEMENT[el][0]);
        return;
      }
      case 'legacy': {
        const pt = this.pt;
        pt.x = ev.x; pt.y = ev.y; pt.z = ev.z; pt.yaw = ev.yaw;
        const spec = fxSpecForCast(sk, pt, now - sk.startup_ms);
        if (!spec) return;
        this.layer.add(spec);
        this.legacyCubes(spec.kind, spec, fx?.element);
        return;
      }
      case 'glint': {
        const el = fx?.element ?? 'arcane', pal = C_ELEMENT[el];
        const p = ev.caster?.() ?? null;
        const gx = p ? p[0] : ev.x, gy = p ? p[1] : ev.y + 1.2, gz = p ? p[2] : ev.z;
        // a white core and a tinted swell at the weapon (its light: full tier with a light slot), then sparks thrown out and up
        if (ev.tier === 'full' && this.light(gx, gz)) {
          this.at(gx, gy, gz, 0, 0.3, 0, 0.2, 0.22, C_WHITE); s.g = 0; s.drag = 6; s.grow = 1.8; s.spin = 4; add.spawn(s);
          this.at(gx, gy, gz, 0, 0.3, 0, 0.3, 0.3, pal[0]); s.g = 0; s.drag = 6; s.grow = 1.5; s.spin = 4; add.spawn(s);
        }
        for (let i = 0; i < AREA_FX.glint.sparks; i++) {
          const a = (i / AREA_FX.glint.sparks) * Math.PI * 2, sp = 1.5 + r() * 1.5;
          this.at(gx, gy, gz, Math.cos(a) * sp, 1 + r() * 1.5, Math.sin(a) * sp, 0.066 + 0.022 * Math.floor(r() * 2), 0.4 + r() * 0.2, pal[i % pal.length]);
          s.g = 0; s.drag = 3;
          add.spawn(s);
        }
        if (sk.geometry === 'self') {
          // a buff: a ring of element cubes rising round the caster's feet
          const fx0 = p ? ev.x : gx, fz0 = p ? ev.z : gz, fy = ev.y + 0.5;
          for (let i = 0; i < AREA_FX.glint.ring; i++) {
            const a = (i / AREA_FX.glint.ring) * Math.PI * 2;
            this.at(fx0 + Math.cos(a) * 0.6, fy, fz0 + Math.sin(a) * 0.6, 0, 2.5 + r() * 0.8, 0, 0.11, 0.7, pal[i % pal.length]);
            s.g = 0; s.drag = 1; s.spin = 3;
            add.spawn(s);
          }
        }
        return;
      }
      case 'fireFan': {
        // inferno: embers from the caster's hands across ±30° of the yaw
        const y0 = ev.y + 1.1;
        for (let i = 0; i < AREA_FX.fireFan; i++) {
          const a = ev.yaw + (r() * 2 - 1) * (Math.PI / 6), sp = 22 + r() * 8;
          this.at(ev.x + fwdX * 0.6, y0 + (r() - 0.5) * 0.4, ev.z + fwdZ * 0.6, -Math.sin(a) * sp, (r() - 0.3) * 3, -Math.cos(a) * sp,
            0.066 + 0.022 * Math.floor(r() * 3), 0.5, C_FIRE[i % C_FIRE.length]);
          s.g = 1.5; s.drag = 2; s.spin = 8;
          add.spawn(s);
        }
        // the sheet: flames through the whole cone, rolling outward and up
        const R = Math.max(1, sk.range_m), half = ((sk.angle_deg || 60) * Math.PI) / 360;
        for (let i = 0; i < AREA_FX.fireSheet; i++) {
          const a = ev.yaw + (r() * 2 - 1) * half, d = 1 + (R - 1) * Math.sqrt(r()), dx = -Math.sin(a), dz = -Math.cos(a);
          const x = ev.x + dx * d, z = ev.z + dz * d, sp = 3 + r() * 4;
          this.at(x, ground(x, z) + 0.3 + r() * 0.9, z, dx * sp, 1 + r() * 2.5, dz * sp, 0.088 + 0.022 * Math.floor(r() * 4), 0.45 + r() * 0.35, C_FIRE[i % C_FIRE.length]);
          s.g = 2; s.drag = 2; s.spin = 6;
          add.spawn(s);
        }
        return;
      }
      case 'frostRing': {
        // frost_wave: a wall of ice cubes from a ring r 0.6 outward at 9 m/s, with bright glints (gale_burst: the same wall, storm pale)
        const pal = fx?.element === 'thunder' ? C_THUNDER : C_ICE;
        for (let i = 0; i < AREA_FX.frostRing; i++) {
          const a = (i / AREA_FX.frostRing) * Math.PI * 2 + r() * 0.08, c = Math.cos(a), sn = Math.sin(a);
          this.at(ev.x + c * 0.6, ev.y + 0.25 + r() * 0.9, ev.z + sn * 0.6, c * 9, 0.6 + r() * 0.8, sn * 9, 0.088 + 0.022 * Math.floor(r() * 4), 0.6, pal[i % pal.length]);
          s.g = -2; s.drag = 1.5; s.spin = 6;
          lit.spawn(s);
        }
        for (let i = 0; i < AREA_FX.frostGlints; i++) {
          const a = r() * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a), sp = 7 + r() * 3;
          this.at(ev.x + c * 0.6, ev.y + 0.4 + r() * 0.6, ev.z + sn * 0.6, c * sp, 0.5, sn * sp, 0.088, 0.5, pal[1 + (i % 2)]);
          s.g = 0; s.drag = 1.5;
          add.spawn(s);
        }
        return;
      }
      case 'icePillars': {
        // ice_field: pillars of stacked ice cubes on a ring of the radius, standing until the shatter
        const R = sk.radius_or_half_width_m, A2 = effectiveActive(sk.active_ms, Math.max(1, sk.hit_count), sk.hit_interval_ms);
        const life = (A2 + 700) / 1000, n = AREA_FX.icePillars, [lo, hi] = AREA_FX.pillarCubes;
        for (let p = 0; p < n; p++) {
          const a = (p / n) * Math.PI * 2 + r() * 0.2, px = ev.x + Math.cos(a) * R, pz = ev.z + Math.sin(a) * R, g0 = ground(px, pz);
          const h = lo + Math.floor(r() * (hi - lo + 1));
          for (let j = 0; j < h; j++) {
            // the top cube is the narrow white tip
            const top = j === h - 1, size = top ? 0.17 : 0.25;
            this.at(px, g0 + 0.125 + j * 0.25 - (top ? 0.04 : 0), pz, 0, 0, 0, size, life, top ? C_ICE[2] : C_ICE[j % 2]);
            s.g = 0; s.drag = 0; s.hold = true; s.align = true; s.bounce = false;
            lit.spawn(s);
          }
          // frost glints at the foot
          this.at(px, g0 + 0.3, pz, 0, 1.2, 0, 0.088, 0.5, C_ICE[1]);
          s.g = 0; s.drag = 2; s.grow = 1;
          add.spawn(s);
        }
        return;
      }
      case 'iceShatter': {
        const R = sk.radius_or_half_width_m, n = AREA_FX.iceShards;
        for (let i = 0; i < n; i++) {
          const a = ((i % AREA_FX.icePillars) / AREA_FX.icePillars) * Math.PI * 2, px = ev.x + Math.cos(a) * R, pz = ev.z + Math.sin(a) * R;
          const py = ground(px, pz) + 0.2 + r() * 1.6, b = r() * Math.PI * 2, sp = 2 + r() * 3;
          this.at(px, py, pz, Math.cos(b) * sp, 1 + r() * 2.5, Math.sin(b) * sp, 0.088 + 0.022 * Math.floor(r() * 4), 0.6 + r() * 0.4, C_ICE[i % C_ICE.length]);
          s.g = -14; s.drag = 0.6;
          lit.spawn(s);
        }
        return;
      }
      case 'stormCloud': {
        // storm (round 16): a soft storm cloud 6.5 m above the aim point, held until the skill ends. A few puffs of
        // small translucent grey-blue cubes, darker underneath, drifting a little; lightning flickers inside it
        // (stormFlicker). Exact counts per tier (STORM_CLOUD), so the lite path's thinning is off here.
        const T = ev.tier === 'lite' ? STORM_CLOUD.lite : STORM_CLOUD.full;
        this.pools.lite(false);
        const R = sk.radius_or_half_width_m, A2 = effectiveActive(sk.active_ms, Math.max(1, sk.hit_count), sk.hit_interval_ms);
        const life = (A2 + sk.recovery_ms + (sk.land_ms ?? 0)) / 1000 + 0.2, y0 = ev.y + STORM_CLOUD.height;
        const [s0, s1] = STORM_CLOUD.size, steps = Math.round((s1 - s0) / 0.05) + 1;
        const veil = this.pools.veil;
        for (let i = 0; i < T.cubes; i++) {
          // puff p: its centre on a ring of 0.5 R (the first at the middle), its cubes packed close in a small
          // ellipsoid so they overlap (tight puffs read as cloud; a thin spread over the radius reads as loose boxes)
          const p = i % T.puffs, pa = (p / T.puffs) * Math.PI * 2 + (ev.seed % 7), pd = p === 0 ? 0 : R * 0.5;
          const cx = ev.x + Math.cos(pa) * pd, cz = ev.z + Math.sin(pa) * pd, pr = STORM_CLOUD.puffR * (p === 0 ? 1.2 : 1);
          const a = r() * Math.PI * 2, d = pr * Math.sqrt(r()), h = (r() - 0.4) * 1.2 * (1 - d / (pr * 1.5));
          const col = h < -0.1 ? C_CLOUD[0] : h < 0.3 ? C_CLOUD[1] : C_CLOUD[2];
          this.at(cx + Math.cos(a) * d, y0 + h, cz + Math.sin(a) * d, (r() - 0.5) * 0.3, (r() - 0.5) * 0.05, (r() - 0.5) * 0.3,
            s0 + 0.05 * Math.floor(r() * steps), life, col);
          s.g = 0; s.drag = 0.4; s.hold = true; s.align = true; s.bounce = false;
          veil.spawn(s);
        }
        // the flickers, on this cast's tier: spread from the cloud's gathering to 300 ms after its last bolt
        // (the cloud forms at S for a barrage, S - 200 otherwise; the bolts fall from S + land_ms, hit_interval_ms apart)
        const W = ((sk.land_ms ?? 0) > 0 ? sk.land_ms! : 200) + (Math.max(1, sk.hit_count) - 1) * sk.hit_interval_ms + 300;
        const tierWas = this.tierNow;
        this.tierNow = ev.tier;
        for (let k = 0; k < T.flickers; k++) {
          const a = r() * Math.PI * 2, d = R * 0.8 * Math.sqrt(r());
          this.sched(q, ev.at + ((k + 0.3 + r() * 0.4) / T.flickers) * W, 'stormFlicker', sk, ev.x + Math.cos(a) * d, ev.y, ev.z + Math.sin(a) * d,
            ev.yaw, (ev.seed + 977 * (k + 1)) >>> 0, k, 0, null);
        }
        this.tierNow = tierWas;
        return;
      }
      case 'stormFlicker': {
        // a lightning flicker inside the cloud: a tight burst of white and pale blue additive cubes, gone in 0.16 s
        const T = ev.tier === 'lite' ? STORM_CLOUD.lite : STORM_CLOUD.full;
        this.pools.lite(false);
        const y0 = ev.y + STORM_CLOUD.height;
        for (let j = 0; j < T.flickerCubes; j++) {
          this.at(ev.x + (r() - 0.5) * 1.4, y0 + (r() - 0.5) * 0.5, ev.z + (r() - 0.5) * 1.4, 0, 0, 0, 0.2 + 0.05 * Math.floor(r() * 3), 0.16, C_FLICKER[j % C_FLICKER.length]);
          s.g = 0; s.drag = 0; s.hold = true; s.align = true; s.bounce = false;
          add.spawn(s);
        }
        return;
      }
      case 'stormBolt': {
        const spec = this.boltSpec(ev, now);
        this.layer.add(spec);
        this.legacyCubes('lightningPillar', spec, 'thunder', AREA_FX.boltSparks);
        return;
      }
      case 'arrowRain': {
        // arrow_rain: arrows fall from 18 m over A' + 300 ms onto points within the radius
        const R = sk.radius_or_half_width_m, A2 = effectiveActive(sk.active_ms, Math.max(1, sk.hit_count), sk.hit_interval_ms);
        const n = AREA_FX.arrows, from = this.arrowFrom, to = this.arrowTo;
        for (let k = 0; k < n; k++) {
          const a = r() * Math.PI * 2, d = R * Math.sqrt(r()), x = ev.x + Math.cos(a) * d, z = ev.z + Math.sin(a) * d;
          to[0] = x; to[1] = ground(x, z); to[2] = z;
          // a slight slant, all from the same side, so the volley reads as one
          from[0] = x + RAIN_FROM[0]; from[1] = to[1] + RAIN_FROM[1]; from[2] = z + RAIN_FROM[2];
          const dt = (k * (A2 + 300)) / n;
          this.pools.arrows.spawn(from, to, now + dt, RAIN_FLIGHT_MS);
          // its tracer and its landing, on the cast's clock
          this.sched(q, ev.at + dt, 'arrowLaunch', sk, x, to[1], z, ev.yaw, (ev.seed + k) >>> 0, k, 0, null);
          this.sched(q, ev.at + dt + RAIN_FLIGHT_MS, 'arrowLand', sk, x, to[1], z, ev.yaw, (ev.seed + k) >>> 0, k, 0, null);
        }
        // the radius: a ring of bright cubes on the ground until the last arrow is gone
        const ringLife = (A2 + 300 + RAIN_FLIGHT_MS + ARROW_STICK_MS) / 1000, m = Math.max(8, Math.round((2 * Math.PI * R) / AREA_FX.ringGap));
        for (let j = 0; j < m; j++) {
          const a = (j / m) * Math.PI * 2, x = ev.x + Math.cos(a) * R, z = ev.z + Math.sin(a) * R;
          this.at(x, ground(x, z) + 0.08, z, 0, 0, 0, j % 4 === 0 ? 0.2 : 0.13, ringLife, j % 4 === 0 ? C_WHITE : C_ARROW[1]);
          s.g = 0; s.drag = 0; s.hold = true; s.align = true; s.bounce = false;
          add.spawn(s);
        }
        return;
      }
      case 'iceHail': {
        // ice_hail: shards fall over A' + 300 ms onto points within the radius (arrow_rain's volley, in ice)
        const R = sk.radius_or_half_width_m, A2 = effectiveActive(sk.active_ms, Math.max(1, sk.hit_count), sk.hit_interval_ms);
        const n = AREA_FX.hail;
        for (let k = 0; k < n; k++) {
          const a = r() * Math.PI * 2, d = R * Math.sqrt(r()), x = ev.x + Math.cos(a) * d, z = ev.z + Math.sin(a) * d, y = ground(x, z);
          const dt = (k * (A2 + 300)) / n;
          this.sched(q, ev.at + dt, 'hailFall', sk, x, y, z, ev.yaw, (ev.seed + k) >>> 0, k, 0, null);
          this.sched(q, ev.at + dt + HAIL_FLIGHT_MS, 'hailLand', sk, x, y, z, ev.yaw, (ev.seed + k) >>> 0, k, 0, null);
        }
        // the radius: a ring of ice cubes on the ground until the last shard is down
        const ringLife = (A2 + 300 + HAIL_FLIGHT_MS + 600) / 1000, m = Math.max(8, Math.round((2 * Math.PI * R) / AREA_FX.ringGap));
        for (let j = 0; j < m; j++) {
          const a = (j / m) * Math.PI * 2, x = ev.x + Math.cos(a) * R, z = ev.z + Math.sin(a) * R;
          this.at(x, ground(x, z) + 0.08, z, 0, 0, 0, j % 4 === 0 ? 0.2 : 0.13, ringLife, j % 4 === 0 ? C_WHITE : C_ICE[j % 2]);
          s.g = 0; s.drag = 0; s.hold = true; s.align = true; s.bounce = false;
          add.spawn(s);
        }
        return;
      }
      case 'hailFall': {
        // a falling shard: a short pale tracer, its head a bigger white cube, reaching the ground at the landing
        const T = HAIL_FLIGHT_MS / 1000, dx = -HAIL_FROM[0], dy = -HAIL_FROM[1], dz = -HAIL_FROM[2], len = Math.hypot(dx, dy, dz);
        for (let j = 0; j < AREA_FX.hailTracer; j++) {
          const back = (j * AREA_FX.tracerGap) / len;
          this.at(ev.x + HAIL_FROM[0] * (1 + back), ev.y + HAIL_FROM[1] * (1 + back), ev.z + HAIL_FROM[2] * (1 + back), dx / T, dy / T, dz / T,
            j === 0 ? 0.2 : j < 4 ? 0.13 : 0.088, T, j === 0 ? C_WHITE : C_ICE[j % 2]);
          s.g = 0; s.drag = 0; s.hold = true; s.align = true; s.bounce = false;
          add.spawn(s);
        }
        return;
      }
      case 'hailLand': {
        // a white flash, ice shards thrown up and out, and a low frost mist
        this.at(ev.x, ev.y + 0.25, ev.z, 0, 0.3, 0, 0.3, 0.25, C_WHITE);
        s.g = 0; s.drag = 6; s.grow = 2; s.spin = 4;
        add.spawn(s);
        for (let j = 0; j < AREA_FX.hailShards; j++) {
          this.burst(this.p3(ev.x, ev.y + 0.3, ev.z), 1.5 + r() * 2.5, 2.5, 0.066 + 0.022 * Math.floor(r() * 3), 0.45 + r() * 0.3, C_ICE[j % C_ICE.length], r);
          s.g = -14; s.drag = 0.6;
          lit.spawn(s);
        }
        for (let j = 0; j < AREA_FX.hailMist; j++) {
          const a = (j / AREA_FX.hailMist) * Math.PI * 2 + r() * 0.4, c = Math.cos(a), sn = Math.sin(a);
          this.at(ev.x + c * 0.3, ev.y + 0.15, ev.z + sn * 0.3, c * 1.6, 0.4 + r() * 0.5, sn * 1.6, 0.13, 0.6 + r() * 0.2, C_ICE[1]);
          s.g = 0; s.drag = 2; s.grow = 1.5; s.spin = 2;
          lit.spawn(s);
        }
        return;
      }
      case 'arrowLaunch': {
        // a white tracer falling with the arrow: cubes behind its tip at the arrow's speed, gone when it lands
        const T = RAIN_FLIGHT_MS / 1000, dx = -RAIN_FROM[0], dy = -RAIN_FROM[1], dz = -RAIN_FROM[2], len = Math.hypot(dx, dy, dz);
        for (let j = 0; j < AREA_FX.tracer; j++) {
          const back = (j * AREA_FX.tracerGap) / len;
          this.at(ev.x + RAIN_FROM[0] * (1 + back), ev.y + RAIN_FROM[1] * (1 + back), ev.z + RAIN_FROM[2] * (1 + back), dx / T, dy / T, dz / T,
            j < 5 ? 0.13 : j < 11 ? 0.11 : 0.088, T, C_STREAK[j % 2]);
          s.g = 0; s.drag = 0; s.hold = true; s.align = true; s.bounce = false;
          add.spawn(s);
        }
        return;
      }
      case 'arrowLand': {
        // a flash and a white column where the arrow came down, then splinters and a ring of dust kicked up
        this.at(ev.x, ev.y + 0.25, ev.z, 0, 0.3, 0, 0.3, 0.25, C_WHITE);
        s.g = 0; s.drag = 6; s.grow = 2; s.spin = 4;
        add.spawn(s);
        for (let j = 0; j < AREA_FX.landStreak; j++) {
          this.at(ev.x + 0.06 * j, ev.y + 0.3 + j * 0.3, ev.z + 0.04 * j, 0, 0, 0, 0.17, 0.25, C_STREAK[j % 2]);
          s.g = 0; s.drag = 0; s.hold = true; s.align = true;
          add.spawn(s);
        }
        for (let j = 0; j < AREA_FX.landDust; j++) {
          const a = (j / AREA_FX.landDust) * Math.PI * 2 + r() * 0.3, c = Math.cos(a), sn = Math.sin(a);
          this.at(ev.x + c * 0.3, ev.y + 0.15, ev.z + sn * 0.3, c * 2.5, 0.8 + r(), sn * 2.5, 0.11 + 0.022 * Math.floor(r() * 3), 0.5 + r() * 0.2, C_DUST[j % C_DUST.length]);
          s.g = -3; s.drag = 2; s.grow = 1.2; s.spin = 3;
          lit.spawn(s);
        }
        for (let j = 0; j < AREA_FX.landSplinters; j++) {
          this.burst(this.p3(ev.x, ev.y + 0.3, ev.z), 1.5 + r() * 1.5, 2, 0.088, 0.45 + r() * 0.2, j % 2 ? C_DUST[j % C_DUST.length] : C_ARROW[j % 2], r);
          s.g = -14; s.drag = 0.6;
          lit.spawn(s);
        }
        return;
      }
      case 'pierce': {
        // piercing_arrow: a straight white streak at bow height every 0.5 m for the range
        const y0 = ev.y + 1.3, steps = Math.round(sk.range_m / 0.5), m = AREA_FX.pierceRows;
        for (let k = 0; k < steps; k++) {
          for (let j = 0; j < m; j++) {
            const d = 0.8 + k * 0.5 + (j * 0.5) / m;
            this.at(ev.x + fwdX * d, y0, ev.z + fwdZ * d, 0, 0, 0, j % 2 ? 0.088 : 0.11, 0.25 + (k / steps) * 0.15, C_STREAK[j % 2]);
            s.g = 0; s.drag = 0; s.hold = true; s.align = true;
            add.spawn(s);
          }
        }
        return;
      }
      case 'crack': {
        // shock_line: one fifth of the line per step, dark earth cubes popping up along it (霜の帯: ice)
        const C = fx?.element === 'ice' ? C_ICE : C_CRACK;
        const L = sk.range_m / AREA_FX.crackSteps, d0 = ev.i * L, n = Math.round(AREA_FX.crackPerM * L);
        for (let k = 0; k < n; k++) {
          const d = d0 + r() * L, side = (r() - 0.5) * 0.6, x = ev.x + fwdX * d - fwdZ * side, z = ev.z + fwdZ * d + fwdX * side;
          this.at(x, ground(x, z) + 0.1, z, (r() - 0.5) * 0.6, 2 + r() * 3, (r() - 0.5) * 0.6, 0.088 + 0.022 * Math.floor(r() * 4), 0.8 + r() * 0.4, C[k % 2]);
          s.g = -9; s.drag = 0.5; s.spin = 5;
          lit.spawn(s);
        }
        return;
      }
      case 'dust': {
        // a ring of dust from r 1.0 outward at 3 m/s; a dash's puffs go along its yaw
        const d = ev.u * sk.range_m, cx = ev.x + fwdX * d, cz = ev.z + fwdZ * d, cy = ground(cx, cz);
        for (let k = 0; k < AREA_FX.dust; k++) {
          const a = (k / AREA_FX.dust) * Math.PI * 2 + r() * 0.1, c = Math.cos(a), sn = Math.sin(a);
          this.at(cx + c, cy + 0.2 + r() * 0.4, cz + sn, c * 3, 0.8 + r() * 1.2, sn * 3, 0.088 + 0.022 * Math.floor(r() * 4), 0.6 + r() * 0.4, C_DUST[k % C_DUST.length]);
          s.g = -2; s.drag = 2; s.grow = 1.2; s.spin = 3;
          lit.spawn(s);
        }
        return;
      }
      case 'smoke': {
        // hide: a puff of black smoke that swells and rises round the body
        for (let k = 0; k < AREA_FX.smoke; k++) {
          const a = r() * Math.PI * 2, d = 0.2 + r() * 0.5;
          this.at(ev.x + Math.cos(a) * d, ev.y + 0.1 + r() * 1.7, ev.z + Math.sin(a) * d, Math.cos(a) * 0.8, 0.6, Math.sin(a) * 0.8, 0.11 + 0.022 * Math.floor(r() * 4), 0.9, C_SMOKE[k % C_SMOKE.length]);
          s.g = 0; s.drag = 1.5; s.grow = 1.5; s.spin = 2;
          lit.spawn(s);
        }
        return;
      }
      case 'shadow': {
        // ambush: a burst of shadow outward at 5 m/s with violet sparks
        const y0 = ev.y + 0.9;
        for (let k = 0; k < AREA_FX.shadowLit; k++) {
          this.burst(this.p3(ev.x + fwdX * 0.5, y0, ev.z + fwdZ * 0.5), 5, 0.5, 0.066 + 0.022 * Math.floor(r() * 3), 0.5 + r() * 0.3, C_SHADOW[k % C_SHADOW.length], r);
          s.g = -3; s.drag = 2; s.grow = 0.8;
          lit.spawn(s);
        }
        for (let k = 0; k < AREA_FX.shadowAdd; k++) {
          this.burst(this.p3(ev.x + fwdX * 0.5, y0, ev.z + fwdZ * 0.5), 4 + r() * 2, 0.5, 0.066, 0.4, C_VIOLET, r);
          s.g = 0; s.drag = 2.5;
          add.spawn(s);
        }
        return;
      }
      case 'slash': {
        const a = slashArc(sk, ev.yaw, this.arc);
        if (a) {
          const el = fx?.element ?? 'martial';
          this.reach.slashStep(a, ev.i, ev.x, ev.y, ev.z, ev.key, powerTier(sk.power) === 2, C_ELEMENT[el], SLASH_RIM[el], now, r);
        }
        return;
      }
      case 'scuff':
        this.reach.scuff(ev.x, ev.z, C_DUST, r);
        return;
      case 'streak': {
        // the line's whole effective width, laid out over the ground in steps from the caster to its end
        const T = REACH_FX.streak, L = sk.range_m, d0 = T.start_m + ((L - T.start_m) * ev.i) / T.steps, d1 = T.start_m + ((L - T.start_m) * (ev.i + 1)) / T.steps;
        const el = fx?.element ?? 'martial', col = el === 'arrow' ? C_STREAK[1] : C_ELEMENT[el][0], edge = el === 'arrow' ? C_WHITE : C_ELEMENT[el][el === 'martial' ? 1 : 0];
        this.reach.band(ev.x, ev.z, ev.yaw, d0, d1, sk.radius_or_half_width_m, ev.key, col, edge, T.life_ms, T.y, T.sample_m, T.edge_m, ev.i === 0, now);
        return;
      }
      case 'wake': {
        // the dash's body width along its path, stretch by stretch as the body goes
        const W = REACH_FX.wake, L = sk.range_m, el = fx?.element ?? 'martial';
        const col = el === 'poison' ? C_POISON[0] : C_DUST[0], edge = el === 'poison' ? C_POISON[1] : C_ELEMENT.martial[0];
        const n = Math.max(1, Math.ceil(L / W.sample_m)), d1 = ev.u * L, d0 = d1 - L / n;
        this.reach.band(ev.x, ev.z, ev.yaw, Math.max(0, d0), d1, sk.radius_or_half_width_m, ev.key, col, edge, W.life_ms, W.y, W.sample_m, L / n / W.edge_cubes, ev.i === 0, now);
        return;
      }
      case 'venom': {
        // venom_dash: a green afterimage of the body at its share of the dash
        const d = ev.u * sk.range_m, cx = ev.x + fwdX * d, cz = ev.z + fwdZ * d, cy = ground(cx, cz);
        for (let k = 0; k < AREA_FX.venomPerBatch; k++) {
          const h = (k + r()) / AREA_FX.venomPerBatch;
          this.at(cx + (r() - 0.5) * 0.5, cy + 0.1 + h * 1.6, cz + (r() - 0.5) * 0.5, -fwdX * 0.5, 0.3, -fwdZ * 0.5, 0.088 + 0.022 * Math.floor(r() * 2), AREA_FX.venomLife, C_VENOM);
          s.g = 0; s.drag = 2; s.spin = 2;
          add.spawn(s);
        }
        return;
      }
    }
  }

  /** a storm bolt: the lightning pillar of the layer at the event's point, from `now` */
  private boltSpec(ev: CastEv, now: number): FxSpec {
    return {
      kind: 'lightningPillar', x: ev.x, y: this.groundAt(ev.x, ev.z), z: ev.z, yaw: 0, radius: 2, length: 0, angleDeg: 0,
      start: now, duration: 400, colour: ELEMENT_COLOURS.thunder[0],
    };
  }

  /** the cubes that go with a legacy layer effect so it reads over the grass */
  private legacyCubes(kind: FxKind, spec: FxSpec, el: Element | undefined, n?: number): void {
    const r = this.rand, s = this.s, add = this.pools.add, lit = this.pools.lit, R = Math.max(0.3, spec.radius);
    switch (kind) {
      case 'fireBurst':
      case 'flameRing':
        if (el !== 'fire') return;
        // embers: over the burst's dome, or along the ring
        for (let k = 0; k < AREA_FX.embers; k++) {
          const a = r() * Math.PI * 2, d = kind === 'flameRing' ? R * (0.85 + r() * 0.15) : R * Math.sqrt(r()) * 0.8;
          this.at(spec.x + Math.cos(a) * d, spec.y + 0.2 + r() * 0.6, spec.z + Math.sin(a) * d, (r() - 0.5) * 1.5, 2 + r() * 4, (r() - 0.5) * 1.5,
            0.066 + 0.022 * Math.floor(r() * 3), 0.7 + r() * 0.5, C_FIRE[k % C_FIRE.length]);
          s.g = 1.5; s.drag = 1.5; s.spin = 6;
          add.spawn(s);
        }
        return;
      case 'lightningPillar':
        // sparks thrown out from the bolt's foot
        for (let k = 0; k < (n ?? AREA_FX.sparksPillar); k++) {
          this.burst(this.p3(spec.x, spec.y + 0.3, spec.z), 4 + r() * 5, 2.5, 0.044 + 0.022 * Math.floor(r() * 2), 0.25 + r() * 0.2, C_THUNDER[k % C_THUNDER.length], r);
          s.g = -6; s.drag = 3; s.spin = 30;
          add.spawn(s);
        }
        return;
      case 'lightningLine': {
        const fx = -Math.sin(spec.yaw), fz = -Math.cos(spec.yaw), m = Math.round(spec.length * AREA_FX.sparksLinePerM);
        for (let k = 0; k < m; k++) {
          const d = r() * spec.length;
          this.burst(this.p3(spec.x + fx * d, spec.y + 1.2, spec.z + fz * d), 2 + r() * 3, 0.5, 0.044, 0.25 + r() * 0.2, C_THUNDER[k % C_THUNDER.length], r);
          s.g = -4; s.drag = 3; s.spin = 30;
          add.spawn(s);
        }
        return;
      }
      case 'healSpring':
        // the spring's first welling: motes rising over the pool (its ticks add their own on the healed)
        for (let k = 0; k < AREA_FX.poisonBubbles; k++) {
          const a = r() * Math.PI * 2, d = R * Math.sqrt(r()) * 0.95;
          this.at(spec.x + Math.cos(a) * d, spec.y + 0.15, spec.z + Math.sin(a) * d, 0, 1 + r() * 1.2, 0, 0.044 + 0.022 * Math.floor(r() * 2), 0.9 + r() * 0.6, C_ELEMENT.light[k % 3]);
          s.g = 0.4; s.drag = 0.8; s.spin = 2;
          add.spawn(s);
        }
        return;
      case 'poisonCloud':
        // green bubbles rising through the cloud
        for (let k = 0; k < AREA_FX.poisonBubbles; k++) {
          const a = r() * Math.PI * 2, d = R * Math.sqrt(r()) * 0.9;
          this.at(spec.x + Math.cos(a) * d, spec.y + 0.2 + r() * 0.5, spec.z + Math.sin(a) * d, 0, 0.8 + r() * 0.8, 0, 0.066 + 0.022 * Math.floor(r() * 3), 0.9 + r() * 0.5, C_POISON[k % C_POISON.length]);
          s.g = 0.5; s.drag = 0.8; s.spin = 2;
          add.spawn(s);
        }
        return;
      case 'blindCloud':
        // dark motes swirling up inside the cloud
        for (let k = 0; k < AREA_FX.blindMotes; k++) {
          const a = r() * Math.PI * 2, d = R * Math.sqrt(r()) * 0.9;
          this.at(spec.x + Math.cos(a) * d, spec.y + 0.2 + r() * 1.5, spec.z + Math.sin(a) * d, -Math.sin(a) * 1.2, 0.3, Math.cos(a) * 1.2, 0.11, 1 + r() * 0.4, C_SMOKE[k % C_SMOKE.length]);
          s.g = 0; s.drag = 1; s.grow = 1; s.spin = 2;
          lit.spawn(s);
        }
        return;
      default:
    }
  }

  /** the scratch point (burst copies it) */
  private p3(x: number, y: number, z: number): V3 {
    const b = this.bp;
    b[0] = x; b[1] = y; b[2] = z;
    return b;
  }

  /** fills the spawn argument at a point with a velocity, defaults reset */
  private at(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, colour: THREE.Color): void {
    const s = this.s, p = s.pos as [number, number, number], v = s.vel as [number, number, number];
    p[0] = x; p[1] = y; p[2] = z;
    v[0] = vx; v[1] = vy; v[2] = vz;
    s.size = size; s.life = life; s.colour = colour;
    s.g = s.drag = s.grow = s.spin = undefined;
    s.bounce = s.hold = s.align = undefined;
  }

  /** fills the spawn argument: a random direction at `speed` with `lift` m/s extra upward, defaults reset */
  private burst(pos: V3, speed: number, lift: number, size: number, life: number, colour: THREE.Color, r = this.r): void {
    const s = this.s;
    const a = r() * Math.PI * 2, y = r() * 2 - 1, h = Math.sqrt(1 - y * y);
    const p = s.pos as [number, number, number], v = s.vel as [number, number, number];
    p[0] = pos[0] + (r() - 0.5) * 0.1; p[1] = pos[1] + (r() - 0.5) * 0.1; p[2] = pos[2] + (r() - 0.5) * 0.1;
    v[0] = Math.cos(a) * h * speed; v[1] = y * speed + lift; v[2] = Math.sin(a) * h * speed;
    s.size = size * this.sizeMul; s.life = life; s.colour = colour;
    s.g = s.drag = s.grow = s.spin = undefined;
    s.bounce = s.hold = s.align = undefined;
  }
}
