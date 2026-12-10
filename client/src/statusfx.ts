// Status visuals on the body (spec 6.12 status table, 6.6 freeze row; 2026-12-08 status rework): an ice
// shell (縛り snare, was freeze; vines when 絡め矢 pinned it), a frost ring at the feet, stars round the head, poison bubbles and
// shards (印 mark, was armor_break), a pale-gold shell (加護 aegis) and green streaks at the feet (追い風 haste). Every
// look is cubes in the shared FxPools (no draws of its own). Still looks re-spawn `hold` cubes every
// STATUS_REFRESH_MS at seeded positions, so they read as still without a "kill slot" API (M3 decision 7).
// Nothing is allocated per frame (spec 6.13): the spawn record, its vectors and the colours are reused.
// Task 35 (user ruling 2026-11-30, effects must stand out): counts and sizes come from tuning fx.status,
// each look has an additive part, and a status turning on pops once (an additive burst in its colour).
import * as THREE from 'three/webgpu';
import type { FxTier } from './fxbudget';
import type { CubeSpawn, FxPools } from './fxpool';
import { FXT } from './master';

type V3 = readonly [number, number, number];

export type BodyStatus = 'snare' | 'slow' | 'stun' | 'poison' | 'mark' | 'aegis' | 'haste';
/** the statuses that show on the body, in seed order (k of rng(id·31 + k)) */
export const BODY_STATUSES: readonly BodyStatus[] = ['snare', 'slow', 'stun', 'poison', 'mark', 'aegis', 'haste'];

/** how often the still looks re-spawn their hold cubes (ms) */
export const STATUS_REFRESH_MS = 100;
/**
 * life of a still look's hold cube (s): a little over one refresh, so a refresh never shows a gap. Lives
 * count from the spawn moment: the pools' step of the spawn frame already ages a cube by that frame's dt,
 * so every hold life gets the frame's dt added (else a slow or jittery frame leaves a frame with no cubes).
 */
const HOLD_LIFE_S = 0.11;
/** life of a cube re-spawned every frame (stun stars, and any still look on a moving body) (s) */
const FRAME_LIFE_S = 0.04;
/** a body that moved farther than this since the last update (m) re-spawns its looks every frame */
const MOVING_M = 0.01;
/** the pools clamp their step to this (s): scene.ts animation dt */
const MAX_STEP_S = 0.1;
const ARMOR_MS = 3000;
/** a status first drawn later than this after it turned on (ms) does not pop: the moment has passed */
const POP_WINDOW_MS = 500;
const SFX = FXT.status;

/** heights above the feet (m) */
const CHEST_Y = 1.2, HEAD_Y = 1.65;

const col = (hex: string) => new THREE.Color(hex);
const ICE = [col('#a8ecff'), col('#e8fbff')] as const;
const FROST = col('#a8ecff');
const VINES = [col('#6b4a2a'), col('#4f6b2a')] as const;
const STAR = col('#ffe96a');
const WHITE = col('#ffffff');
const POISON = col('#8de06a');
const ARMOR = [col('#d8e0e8'), col('#a9b3bf')] as const;
/** 加護 (the mender's barrier): pale gold, additive so the body shows through the shell */
const AEGIS = [col('#ffe9a0'), col('#fff6d0')] as const;
/** 追い風 (the mender's haste): leaf green */
const HASTE = [col('#a8f08c'), col('#e4ffd0')] as const;
/**
 * the mender's looks (2026-12-09), local until they earn a tuning fx.status row: aegis a shell of n cubes on an
 * egg round the body (r wide, h tall from the feet) and glints that move round it; haste n streak cubes every
 * every_ms, flying back and out from the shins
 */
const AEGIS_FX = { n: 44, size: 0.05, r: 0.56, h: 2.0, glints: 8, glint_size: 0.035 } as const;
const HASTE_FX = { n: 5, every_ms: 60, size: 0.045, life_s: 0.32, r: 0.3, speed: 1.6 } as const;
/** the apply pop's colour per status (additive) */
const POP: Record<BodyStatus, THREE.Color> = {
  snare: col('#a8ecff'), slow: col('#7fd0ff'), stun: STAR, poison: POISON, mark: col('#ffd27a'), aegis: AEGIS[0], haste: HASTE[0],
};
/** the pop's core: the status colour half way to white (a tint, not a white card) */
const POP_CORE = Object.fromEntries(Object.entries(POP).map(([k, c]) => [k, c.clone().lerp(WHITE, 0.5)])) as Record<BodyStatus, THREE.Color>;
/** the pop's height above the feet per status */
const POP_Y: Record<BodyStatus, number> = { snare: 1.0, slow: 0.4, stun: 1.75, poison: 1.2, mark: 1.2, aegis: 1.0, haste: 0.3 };

const TAU = Math.PI * 2;
/** the far look's icon cube (m) */
export const ICON_SIZE = 0.16;

interface Active { start: number; src?: string; next: number; popped: boolean }
interface Body { st: Map<BodyStatus, Active>; pos: [number, number, number]; seen: boolean; moving: boolean; /** the last update's fx tier */ tier: FxTier }

// the seeded random (mulberry32, as fxpool's rng) on one module-level state, so a re-seed allocates nothing
let seedState = 0;
function seed(s: number): void {
  seedState = s >>> 0;
}
function rand(): number {
  seedState = (seedState + 0x6d2b79f5) >>> 0;
  let t = seedState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const isBody = (s: string): s is BodyStatus => (BODY_STATUSES as readonly string[]).includes(s);

/**
 * The status looks of every body, keyed by entity id. set() turns a look on or off (from the `status`
 * notice, with the skill that caused it as src, and every frame from statusBits without src); update()
 * spawns this frame's cubes at each body's feet position.
 */
export class StatusFx {
  private readonly bodies = new Map<number, Body>();
  private readonly pos: [number, number, number] = [0, 0, 0];
  private readonly vel: [number, number, number] = [0, 0, 0];
  private readonly sp: CubeSpawn = { pos: this.pos, vel: this.vel, size: 0, life: 0, colour: FROST };
  /** the last update's time (ms) and this frame's step (s), which a hold life adds */
  private lastNow = NaN;
  private frameS = 0;

  constructor(private readonly pools: FxPools) {}

  /**
   * Turns status on or off for body id at now (ms). A status already on keeps its start and src (src is
   * only filled when missing); off on a status that is not on does nothing (preflight T31a). Snare going
   * off scatters the shell's crystals from the body's last position. Statuses without a look are ignored.
   */
  set(id: number, status: string, on: boolean, now: number, src?: string): void {
    if (!isBody(status)) return;
    let b = this.bodies.get(id);
    if (on) {
      if (!b) this.bodies.set(id, (b = { st: new Map(), pos: [0, 0, 0], seen: false, moving: false, tier: 'full' }));
      const a = b.st.get(status);
      if (a) a.src ??= src;
      else b.st.set(status, { start: now, src, next: now, popped: false });
      return;
    }
    if (!b || !b.st.delete(status)) return;
    if (status === 'snare' && b.seen && (b.tier === 'full' || b.tier === 'lite')) this.shatter(id, b.pos);
  }

  /**
   * this frame's cubes; posOf gives a body's feet position, or null while it is not drawn. tierOf (the fx
   * budget, fxbudget.ts): 'full' the looks as ever, 'lite' 1 in lite_keep of their cubes, 'mark' only an icon (one
   * cube in the status colour over the head per status, no particles), 'none' nothing; absent: full.
   */
  update(now: number, posOf: (id: number) => V3 | null, tierOf?: (id: number, p: V3) => FxTier): void {
    // the first frame step is unknown: the longest one (a cube may outlive one refresh, never fall short)
    this.frameS = Number.isNaN(this.lastNow) ? MAX_STEP_S : Math.min(MAX_STEP_S, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    for (const [id, b] of this.bodies) {
      if (b.st.size === 0) continue;
      const p = posOf(id);
      if (!p) continue;
      b.moving = b.seen && Math.hypot(p[0] - b.pos[0], p[1] - b.pos[1], p[2] - b.pos[2]) > MOVING_M;
      b.pos[0] = p[0]; b.pos[1] = p[1]; b.pos[2] = p[2];
      b.seen = true;
      const tier = (b.tier = tierOf ? tierOf(id, p) : 'full');
      if (tier === 'none') continue;
      if (tier === 'mark') {
        let j = 0;
        for (const [st, a] of b.st) this.icon(b, st, a, now, j++);
        continue;
      }
      if (tier === 'lite') this.pools.lite(true, false, true);
      for (const [st, a] of b.st) this.look(id, b, st, a, now);
      if (tier === 'lite') this.pools.lite(false);
    }
  }

  /** forgets body id (it left or was dropped); its cubes die within one hold life */
  drop(id: number): void {
    this.bodies.delete(id);
  }

  /** the body's statuses that have a look and are on */
  count(id: number): number {
    return this.bodies.get(id)?.st.size ?? 0;
  }

  private look(id: number, b: Body, st: BodyStatus, a: Active, now: number): void {
    const k = BODY_STATUSES.indexOf(st), p = b.pos;
    if (!a.popped) {
      a.popped = true;
      if (now - a.start <= POP_WINDOW_MS) this.pop(id, k, st, p);
    }
    if (st === 'stun') {
      // stars orbiting the head, each a yellow cube with a white core, re-spawned every frame
      const c = SFX.stun;
      for (let j = 0; j < c.n; j++) {
        const ang = (now / 1000) * TAU * 0.8 + (j * TAU) / c.n, bob = Math.sin(ang * 2) * 0.04;
        this.put(p[0] + Math.cos(ang) * c.r, p[1] + HEAD_Y + 0.15 + bob, p[2] + Math.sin(ang) * c.r);
        this.hold(FRAME_LIFE_S, c.size);
        this.spawn(true, STAR);
        this.hold(FRAME_LIFE_S, c.core);
        this.spawn(true, WHITE);
      }
      return;
    }
    if (st === 'poison') {
      const c = SFX.poison;
      if (now < a.next) return;
      a.next = now + c.every_ms;
      // bubbles rising from the chest (not hold: they shrink away as they rise)
      seed(id * 31 + k + Math.floor(now / c.every_ms) * 977);
      const s = this.sp;
      s.life = 0.9; s.g = 0; s.drag = 0; s.spin = 0; s.bounce = false; s.hold = false; s.grow = 0;
      for (let j = 0; j < c.n; j++) {
        s.size = c.size * (0.6 + rand() * 0.6);
        this.put(p[0] + (rand() * 2 - 1) * 0.32, p[1] + CHEST_Y + (rand() * 2 - 1) * 0.3, p[2] + (rand() * 2 - 1) * 0.32);
        this.vel[1] = 0.7 + rand() * 0.5;
        this.spawn(true, POISON);
      }
      return;
    }
    if (st === 'haste') {
      // streaks at the feet: short-lived green cubes flung back and out from the shins, a fresh few every every_ms
      const c = HASTE_FX;
      if (now < a.next) return;
      a.next = now + c.every_ms;
      seed(id * 31 + k + Math.floor(now / c.every_ms) * 977);
      const s = this.sp;
      s.life = c.life_s; s.g = 0; s.drag = 3; s.spin = 0; s.bounce = false; s.hold = false; s.grow = -0.6;
      for (let j = 0; j < c.n; j++) {
        const ang = rand() * TAU, sp = c.speed * (0.6 + rand() * 0.6);
        s.size = c.size * (0.7 + rand() * 0.6);
        this.put(p[0] + Math.cos(ang) * c.r, p[1] + 0.08 + rand() * 0.35, p[2] + Math.sin(ang) * c.r);
        this.vel[0] = Math.cos(ang) * sp; this.vel[1] = 0.2 + rand() * 0.4; this.vel[2] = Math.sin(ang) * sp;
        this.spawn(true, HASTE[j === 0 ? 1 : 0]);
      }
      return;
    }
    if (st === 'mark' && now - a.start >= ARMOR_MS) return;
    // still looks: every refresh while the body stands, every frame (short-lived) while it moves
    if (b.moving) this.hold(FRAME_LIFE_S, 0);
    else {
      if (now < a.next) return;
      a.next = now + STATUS_REFRESH_MS;
      this.hold(HOLD_LIFE_S, 0);
    }
    seed(id * 31 + k);
    const s = this.sp;
    if (st === 'snare') {
      // the ice shell: a cylinder round the body, and white glints that move round it every refresh; vines
      // instead of ice when an arrow pinned it (絡め矢)
      const c = SFX.snare, vines = a.src === 'slow_arrow';
      s.size = c.size;
      for (let j = 0; j < c.n; j++) {
        const ang = rand() * TAU, y = 0.1 + rand() * 1.65, r = c.r * (0.9 + rand() * 0.2);
        this.put(p[0] + Math.cos(ang) * r, p[1] + y, p[2] + Math.sin(ang) * r);
        const i = rand() < 0.5 ? 0 : 1;
        this.spawn(false, vines ? VINES[i] : ICE[i]);
      }
      seed(id * 31 + k + Math.floor(now / STATUS_REFRESH_MS) * 977);
      s.size = c.glint_size;
      for (let j = 0; j < c.glints; j++) {
        const ang = rand() * TAU, y = 0.15 + rand() * 1.6, r = c.r + 0.04;
        this.put(p[0] + Math.cos(ang) * r, p[1] + y, p[2] + Math.sin(ang) * r);
        this.spawn(true, WHITE);
      }
    } else if (st === 'slow') {
      // a frost ring round the shins (above the grass)
      const c = SFX.slow;
      s.size = c.size;
      for (let j = 0; j < c.n; j++) {
        const ang = (j / c.n) * TAU + rand() * 0.3, y = c.y[0] + rand() * (c.y[1] - c.y[0]), r = c.r * (0.85 + rand() * 0.3);
        this.put(p[0] + Math.cos(ang) * r, p[1] + y, p[2] + Math.sin(ang) * r);
        this.spawn(false, FROST);
      }
      // a few additive frost glints so the ring reads in shade
      s.size = c.size * 0.6;
      for (let j = 0; j < c.n / 4; j++) {
        const ang = rand() * TAU;
        this.put(p[0] + Math.cos(ang) * c.r, p[1] + c.y[1], p[2] + Math.sin(ang) * c.r);
        this.spawn(true, FROST);
      }
    } else if (st === 'aegis') {
      // the barrier: a sparse egg of pale-gold cubes round the whole body, glints moving over it every refresh
      const c = AEGIS_FX;
      s.size = c.size;
      for (let j = 0; j < c.n; j++) {
        const ang = rand() * TAU, v = rand() * 2 - 1, ring = Math.sqrt(1 - v * v);
        this.put(p[0] + Math.cos(ang) * c.r * ring, p[1] + (c.h / 2) * (1 + v * 0.95), p[2] + Math.sin(ang) * c.r * ring);
        this.spawn(true, AEGIS[j & 1]);
      }
      seed(id * 31 + k + Math.floor(now / STATUS_REFRESH_MS) * 977);
      s.size = c.glint_size;
      for (let j = 0; j < c.glints; j++) {
        const ang = rand() * TAU, v = rand() * 1.6 - 0.8, ring = Math.sqrt(1 - v * v);
        this.put(p[0] + Math.cos(ang) * (c.r + 0.03) * ring, p[1] + (c.h / 2) * (1 + v), p[2] + Math.sin(ang) * (c.r + 0.03) * ring);
        this.spawn(true, WHITE);
      }
    } else {
      // mark: bright shards round the chest, a white glint on every other one
      const c = SFX.mark;
      s.size = c.size;
      for (let j = 0; j < c.n; j++) {
        const ang = (j / c.n) * TAU + rand() * 0.4, y = CHEST_Y + (rand() * 2 - 1) * 0.25;
        this.put(p[0] + Math.cos(ang) * 0.42, p[1] + y, p[2] + Math.sin(ang) * 0.42);
        this.spawn(false, ARMOR[j & 1]);
      }
      s.size = c.size * 0.5;
      for (let j = 0; j < c.n; j += 2) {
        const ang = (j / c.n) * TAU + 0.2;
        this.put(p[0] + Math.cos(ang) * 0.46, p[1] + CHEST_Y + 0.05, p[2] + Math.sin(ang) * 0.46);
        this.spawn(true, WHITE);
      }
    }
  }

  /**
   * a status turning on (drawn once, at the first update that sees the body): a small additive core in the
   * whitened status colour (pop.core m, so it never hides the look it announces), and pop.n additive and
   * pop.lit lit cubes in the status colour (the lit ones read against bright ground) flying out round its
   * height; mark also throws shards
   */
  private pop(id: number, k: number, st: BodyStatus, p: V3): void {
    const c = SFX.pop, s = this.sp, y = p[1] + POP_Y[st];
    seed(id * 31 + k + 4049);
    s.g = 0; s.drag = 5; s.spin = 6; s.bounce = false; s.hold = false;
    this.put(p[0], y, p[2]);
    s.size = c.core; s.life = c.life_s * 0.6; s.grow = c.core_grow;
    this.spawn(true, POP_CORE[st]);
    s.grow = 0.5;
    const n = c.n + c.lit;
    for (let j = 0; j < n; j++) {
      const ang = (j / n) * TAU + rand() * 0.3, sp = c.speed * (0.7 + rand() * 0.6);
      this.put(p[0] + Math.cos(ang) * 0.2, y + (rand() * 2 - 1) * 0.2, p[2] + Math.sin(ang) * 0.2);
      this.vel[0] = Math.cos(ang) * sp; this.vel[1] = (rand() * 2 - 1) * 1.2; this.vel[2] = Math.sin(ang) * sp;
      s.size = c.size; s.life = c.life_s * (0.8 + rand() * 0.4);
      this.spawn(j >= c.lit, POP[st]);
    }
    if (st !== 'mark') return;
    const a = SFX.mark;
    s.size = a.size; s.life = 0.6; s.g = -14; s.drag = 0.5; s.spin = 14; s.bounce = true; s.grow = 0;
    for (let j = 0; j < a.burst; j++) {
      const ang = rand() * TAU, sp = 2 + rand() * 2.5;
      this.put(p[0] + Math.cos(ang) * 0.3, y + (rand() * 2 - 1) * 0.2, p[2] + Math.sin(ang) * 0.3);
      this.vel[0] = Math.cos(ang) * sp; this.vel[1] = 1.5 + rand() * 2; this.vel[2] = Math.sin(ang) * sp;
      this.spawn(false, ARMOR[j & 1]);
    }
  }

  /**
   * The far look (tier 'mark'): one still cube in the status colour over the head (j-th status a little higher),
   * re-spawned as the still looks are; the status is still on but past its pop moment, so it never pops later.
   */
  private icon(b: Body, st: BodyStatus, a: Active, now: number, j: number): void {
    a.popped = true;
    if (st === 'mark' && now - a.start >= ARMOR_MS) return;
    if (b.moving) this.hold(FRAME_LIFE_S, ICON_SIZE);
    else {
      if (now < a.next) return;
      a.next = now + STATUS_REFRESH_MS;
      this.hold(HOLD_LIFE_S, ICON_SIZE);
    }
    const p = b.pos;
    this.put(p[0], p[1] + HEAD_Y + 0.45 + j * (ICON_SIZE + 0.04), p[2]);
    this.spawn(true, POP[st]);
  }

  /** the snare's ice shell breaking: 24 crystals flying out at 3 m/s from where the body was last drawn */
  private shatter(id: number, p: V3): void {
    seed(id * 31 + 7);
    const s = this.sp;
    s.size = 0.06; s.life = 0.6; s.g = -14; s.drag = 0.5; s.spin = 12; s.bounce = true; s.hold = false; s.grow = 0;
    for (let j = 0; j < 24; j++) {
      const ang = rand() * TAU, c = Math.cos(ang), sn = Math.sin(ang);
      this.put(p[0] + c * 0.45, p[1] + 0.1 + rand() * 1.6, p[2] + sn * 0.45);
      this.vel[0] = c * 3; this.vel[1] = 1 + rand() * 1.5; this.vel[2] = sn * 3;
      this.spawn(false, ICE[j & 1]);
    }
  }

  /** the spawn record as a still cube living `life` s from now: no motion, full size until it dies */
  private hold(life: number, size: number): void {
    const s = this.sp;
    s.life = life + this.frameS; s.g = 0; s.drag = 0; s.spin = 0; s.bounce = false; s.hold = true; s.grow = 0;
    if (size > 0) s.size = size;
  }

  /** the spawn position; the velocity back to zero */
  private put(x: number, y: number, z: number): void {
    this.pos[0] = x; this.pos[1] = y; this.pos[2] = z;
    this.vel[0] = 0; this.vel[1] = 0; this.vel[2] = 0;
  }

  private spawn(additive: boolean, colour: THREE.Color): void {
    this.sp.colour = colour;
    (additive ? this.pools.add : this.pools.lit).spawn(this.sp);
  }
}
