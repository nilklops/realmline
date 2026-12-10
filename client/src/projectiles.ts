// Projectiles from 'proj' / 'projEnd': straight shots (projectile_gravity)
// and arcs to their landing point (arc_apex_m). Each infantry shot has the
// head of its SKILL_FX look (spec 6.12): one voxel geometry per look and one
// material per look and colour, shared by every shot and freed in dispose(),
// so a long fight does not leak GPU buffers. The tails go into the effect
// pools, one step every TAIL_STEP_M of flight (frame-rate independent; a fast
// shot steps further so it spawns at most tail_max_per_s cubes a second).
// Sizes follow fx.proj in tuning.json (user ruling 2026-11-30: shots read at
// 15-20 m): heads at head_scale × the brief's grains per axis, and an additive
// halo around every glowing head, one instanced draw per look for all shots.
// Skills outside SKILL_FX (summon shots) keep the plain capsule.
import * as THREE from 'three/webgpu';
import type { V3 } from './camera';
// elemfx imports fx, which imports this module: read elemfx's values at call time, never at load
import { ELEMENT_COLOURS, ORB_COLOUR, type ProjLook, SKILL_FX, colourOf } from './elemfx';
import type { FxTier } from './fxbudget';
import { type CubeSpawn, type FxPools, arrowGeometry, rng } from './fxpool';
import { PFX, type SkillDef, TUNING } from './master';
import { VoxGrid, meshVoxArrays } from './voxcore';

/** a tail step every this many metres of flight */
export const TAIL_STEP_M = 0.25;
/** at most this many tail steps in one frame (a long hitch skips the rest instead of bursting) */
const MAX_TAIL_STEPS = 48;
/** the ribbon key of a shot's streak is STREAK_KEY + its id: disjoint from the weapon trails' entityId·4 + f */
export const STREAK_KEY = 1e6;
const G = 0.022;
/** tail cubes per step and their life (s) by look: twice the brief's (ruling 2026-11-30) */
export const TAIL: Readonly<Record<ProjLook, { n: number; life: number }>> = {
  fireball: { n: 4, life: 0.6 },
  crystal: { n: 2, life: 0.4 },
  spear: { n: 2, life: 0.4 },
  spark: { n: 4, life: 0.4 },
  drip: { n: 2, life: 1.0 },
  /** fire_arrow's embers (a plain arrow leaves only its streak; arrow_arc's white dots are n / 2) */
  arrow: { n: 4, life: 0.6 },
  crescent: { n: 4, life: 0.5 },
  orb: { n: 2, life: 0.6 },
};
/** static_bind's crackle: jittering sparks per step */
export const BIND_TAIL = { n: 8, life: 0.3 };
/** the looks whose heads glow (an additive halo); arrows are plain wood */
export const HALO_LOOKS: ReadonlySet<ProjLook> = new Set(['fireball', 'crystal', 'spear', 'spark', 'orb', 'crescent']);
const FORWARD = new THREE.Vector3(0, 0, 1);

/**
 * Task 43: a shot is drawn as wide as it hits. A glowing head's core is at least this share of the
 * effective hit width (2 × radius_or_half_width_m) across, its halo halo_scale × that; an arrow keeps its
 * shaft and trails a streak this share of the half width to each side.
 */
export const PROJ_CORE_FRAC = 0.8;
/** the radius (m) a shot of sk is drawn at: its core's half width, or an arrow streak's half width */
export const projVisualRadius = (sk: SkillDef | undefined): number => (sk?.radius_or_half_width_m ?? 0) * PROJ_CORE_FRAC;
/** the second (upright) streak of an arrow: STREAK_UP_KEY + its id, so the streak reads from the side too */
export const STREAK_UP_KEY = 2e6;
/** poison_arrow's ('drip') streak colour: a pale poison green */
export const DRIP_STREAK = '#b6f08c';

const acrossOf = new Map<ProjLook, number>();
/** how wide (m) a glowing look's head is drawn at head_scale before any widening: its larger cross-section side */
export function headAcross(look: ProjLook): number {
  let w = acrossOf.get(look);
  if (w === undefined) {
    const sh = headShape(look, PFX.head_scale);
    acrossOf.set(look, (w = Math.max(sh.sx, sh.sy) * G));
  }
  return w;
}
/** the round heads: widened alike on every axis (the long ones keep their shape by a shorter length) */
const ROUND_LOOKS: ReadonlySet<ProjLook> = new Set(['fireball', 'spark', 'orb']);
/**
 * The scale of a glowing head so its core is 2 × projVisualRadius across: [across, along]. A round head
 * grows alike along its flight; a crystal, spear or crescent only by the square root along it, so it stays
 * a crystal, not a beam. Never below 1.
 */
export function headScaleFor(look: ProjLook, sk: SkillDef | undefined): [number, number] {
  if (!HALO_LOOKS.has(look)) return [1, 1];
  const k = Math.max(1, (2 * projVisualRadius(sk)) / headAcross(look));
  return [k, ROUND_LOOKS.has(look) ? k : Math.sqrt(k)];
}

interface Proj {
  mesh: THREE.Mesh;
  pos: V3;
  vel: V3;
  t0: number;
  to?: V3;
  flightMs?: number;
  life: number;
  sk?: SkillDef;
  look: ProjLook | null;
  /** the orb's mote colour (the head colour) */
  tint: THREE.Color;
  /** static_bind's crackle: 4 jittering sparks a step */
  bind: boolean;
  /** where the head was at the last update, and the metres flown up to there */
  prev: [number, number, number];
  flown: number;
  /** the distance (m) of the last tail step */
  lastEmit: number;
  /** metres between tail steps: TAIL_STEP_M, or more for a fast shot (tail_max_per_s) */
  stepM: number;
  /** Task 43: the head's widening (headScaleFor), the tail's cube size factor and spread radius (m) */
  k: number;
  tailMul: number;
  /** the fx budget tier (fxbudget.ts): full (halo and tail), lite (thinned tail, no halo), else the head alone */
  tier: FxTier;
  spread: number;
}

/** tail cubes one step of this shot spawns */
function cubesPerStep(look: ProjLook, sk: SkillDef | undefined, bind: boolean): number {
  if (look === 'spark' && bind) return BIND_TAIL.n;
  if (look === 'arrow') {
    const fx = sk ? SKILL_FX[sk.id] : undefined;
    return (fx?.element === 'fire' ? TAIL.arrow.n : 0) + (fx?.area === 'arcStreak' ? TAIL.arrow.n / 2 : 0);
  }
  return TAIL[look].n;
}

/** the colour of a skill's shots and effects: by element or style, else by status or weapon */
export function skillTint(sk: SkillDef | undefined): string {
  const fx = sk?.effects.map((e) => e.status_id) ?? [];
  // only a style's own skills; shared ones (basic_melee, basic_magic, focus) keep the old colours
  const own = (id: string) => sk?.style_ids.length === 1 && sk.style_ids[0] === id;
  if (fx.includes('burn') || own('pyromancer')) return '#ff8a3a';
  if (own('stormcaller') || SKILL_FX[sk?.id ?? '']?.element === 'thunder') return '#bfe4ff';
  if (own('infiltrator')) return '#a45be0';
  if (own('mender')) return '#ffe9a0';
  if (own('frostbinder') || fx.includes('chill') || fx.includes('slow')) return '#a8ecff';
  if (fx.includes('poison')) return '#8de06a';
  if (fx.includes('snare')) return '#ffe96a';
  return sk?.style_ids.includes('ranger') ? '#f4e2c0' : '#d7a8ff';
}
export const projColour = skillTint;

/** a head's colour (the material tint over its grains' vertex colours) */
function headColour(look: ProjLook, sk: SkillDef | undefined, style: string | undefined): string {
  switch (look) {
    case 'fireball': return skillTint(sk);
    case 'crystal': case 'spear': return '#a8ecff';
    case 'spark': return '#bfe4ff';
    case 'crescent': return '#f2efe6';
    case 'orb': return ORB_COLOUR[style as keyof typeof ORB_COLOUR] ?? '#d7a8ff';
    case 'arrow': case 'drip': return '#ffffff'; // the arrows keep their own grain colours (drip: the green is in its grains)
  }
}

type Fill = (x: number, y: number, z: number) => number;
/** a head shape: grains per axis and the colour of each grain (0: empty) */
interface Shape { sx: number; sy: number; sz: number; fill: Fill }

/** a centred grid of grains as a geometry pointing +z */
function voxHead({ sx, sy, sz, fill }: Shape): THREE.BufferGeometry {
  const g = new VoxGrid(sx, sy, sz);
  for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) for (let x = 0; x < sx; x++) {
    const c = fill(x, y, z);
    if (c) g.set(x, y, z, c);
  }
  const a = meshVoxArrays(g, G, { origin: [(-sx / 2) * G, (-sy / 2) * G, (-sz / 2) * G], jitter: 0.1 });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(a.color, 3));
  geo.setIndex(new THREE.BufferAttribute(a.index, 1));
  return geo;
}

/** a ball of n grains across (n ≤ 5: the n³ block without its corners, as in the brief) */
function ball(n: number, colour: (x: number, y: number, z: number) => number): Shape {
  const c = (n - 1) / 2, r2 = (n / 2) * (n / 2);
  const corner = (v: number) => v === 0 || v === n - 1;
  const inside = n <= 5
    ? (x: number, y: number, z: number) => !(corner(x) && corner(y) && corner(z))
    : (x: number, y: number, z: number) => (x - c) ** 2 + (y - c) ** 2 + (z - c) ** 2 <= r2;
  return { sx: n, sy: n, sz: n, fill: (x, y, z) => (inside(x, y, z) ? colour(x, y, z) : 0) };
}

/** an elongated w×w×len diamond: the cross-section (an L1 ring round the axis) narrows to the centre line at the tips */
function diamond(w: number, len: number): Shape {
  const c = (w - 1) / 2;
  return {
    sx: w, sy: w, sz: len,
    fill: (x, y, z) => {
      const t = Math.abs((z + 0.5) / len - 0.5) * 2;
      const ring = Math.abs(x - c) + Math.abs(y - c);
      const max = Math.min(w - 1, Math.floor((w - 1) * (1 - t) * 1.5));
      return ring <= max ? (ring <= (w - 1) / 3 ? 0xffffff : 0xdcefff) : 0;
    },
  };
}

/** a flat arc, its convex edge leading (+z): 13k wide, 2k tall, 3k deep, k grains thick (2k in the middle) */
function crescent(k: number): Shape {
  const w = 13 * k, d = 3 * k, c = (w - 1) / 2;
  return {
    sx: w, sy: 2 * k, sz: d,
    fill: (x, _y, z) => {
      const u = (x - c) / c, front = Math.round((d - 1) * (1 - u * u));
      const thick = Math.abs(u) < 0.5 ? 2 * k : k;
      return z <= front && z > front - thick ? 0xffffff : 0;
    },
  };
}

/** the shape of a glowing look's head at k × the brief's grains per axis (k = 1: the brief's sizes) */
export function headShape(look: ProjLook, k: number): Shape {
  const n = (base: number) => Math.max(1, Math.round(base * k));
  switch (look) {
    case 'fireball': {
      const s = n(5);
      return ball(s, (_x, y) => (y >= s * 0.6 ? 0xfff0c8 : 0xffffff));
    }
    case 'crystal':
      return diamond(n(3), n(9));
    case 'spear':
      return diamond(n(3), n(18));
    case 'spark':
    case 'orb':
      return ball(n(4), () => 0xffffff);
    case 'crescent':
      return crescent(Math.max(1, Math.round(k)));
    default:
      throw new Error(`no voxel head shape for ${look}`);
  }
}

/** the head geometry of a look (grains of 0.022 m, pointing +z; the arrow's tip at the origin) */
function lookGeometry(look: ProjLook): THREE.BufferGeometry {
  switch (look) {
    case 'arrow':
      return arrowGeometry();
    case 'drip':
      // the poison arrow: a wet green head and fletching on the wooden shaft (a full tint hides it in grass)
      return arrowGeometry(0x8de06a, 0xc8f070);
    default:
      return voxHead(headShape(look, PFX.head_scale));
  }
}

export class ProjectileLayer {
  readonly group = new THREE.Group();
  private items = new Map<number, Proj>();
  private geos = new Map<string, THREE.BufferGeometry>();
  private mats = new Map<string, THREE.MeshBasicMaterial>();
  private dir = new THREE.Vector3();
  private readonly s: CubeSpawn = { pos: [0, 0, 0], vel: [0, 0, 0], size: 0, life: 0, colour: new THREE.Color() };
  private readonly r = rng(17);
  private readonly a: [number, number, number] = [0, 0, 0];
  private readonly b: [number, number, number] = [0, 0, 0];
  /** the additive halos: one instanced mesh per glowing look, every live shot of that look in it */
  private halos = new Map<ProjLook, THREE.InstancedMesh>();
  private readonly hc = new THREE.Color();
  /** the shot whose tail step is being spawned (cube() reads its widening) */
  private cur: Proj | null = null;

  /** pools: where the tails go (none: heads only) */
  constructor(private readonly pools?: FxPools) {}

  get count(): number {
    return this.items.size;
  }
  /** shared resources: head geometries per look (or capsule size), materials per look and colour */
  get shared(): { geometries: number; materials: number; halos: number } {
    return { geometries: this.geos.size, materials: this.mats.size, halos: this.halos.size };
  }

  /** the halo mesh of a glowing look (made on its first shot) */
  halo(look: ProjLook): THREE.InstancedMesh | undefined {
    return this.halos.get(look);
  }

  private ensureHalo(look: ProjLook): void {
    if (!HALO_LOOKS.has(look) || this.halos.has(look)) return;
    const cap = PFX.halo_cap;
    const mat = new THREE.MeshBasicMaterial({ color: '#ffffff', blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
    const h = new THREE.InstancedMesh(voxHead(headShape(look, PFX.head_scale * PFX.halo_scale)), mat, cap);
    h.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    h.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    h.count = 0;
    h.visible = false;
    h.frustumCulled = false;
    h.renderOrder = 2;
    h.name = `halo-${look}`;
    this.halos.set(look, h);
    this.group.add(h);
  }

  /** a shot: its look from SKILL_FX; `style` (the caster's) colours basic_magic's orb as its staff glow */
  add(id: number, sk: SkillDef | undefined, pos: V3, vel: V3, now: number, to?: V3, flightMs?: number, style?: string, tier: FxTier = 'full'): void {
    this.remove(id);
    const look = (sk && SKILL_FX[sk.id]?.projectile) || null;
    let geoKey: string, colour: string;
    if (look) {
      geoKey = look;
      colour = headColour(look, sk, style);
      if (!this.geos.has(geoKey)) this.geos.set(geoKey, lookGeometry(look));
      this.ensureHalo(look);
    } else {
      // a summon shot: the plain capsule, sized by the skill
      const r = Math.round(Math.max(0.08, Math.min(0.25, (sk?.radius_or_half_width_m ?? 0.3) * 0.35)) * 100) / 100;
      geoKey = `capsule:${r}`;
      colour = skillTint(sk);
      if (!this.geos.has(geoKey)) this.geos.set(geoKey, new THREE.CapsuleGeometry(r, 0.7, 3, 8).rotateX(Math.PI / 2));
    }
    const matKey = `${look ?? 'capsule'}:${colour}`;
    let m = this.mats.get(matKey);
    if (!m) this.mats.set(matKey, (m = new THREE.MeshBasicMaterial({ color: colour, vertexColors: !!look })));
    const mesh = new THREE.Mesh(this.geos.get(geoKey)!, m);
    mesh.position.set(pos[0], pos[1], pos[2]);
    // drawn as wide as it hits (Task 43); the tail grows with it, spread over the core
    const [k, kz] = look ? headScaleFor(look, sk) : [1, 1];
    mesh.scale.set(k, k, kz);
    const speed = Math.hypot(...vel) || 1;
    const life = flightMs ? flightMs + 200 : ((sk?.range_m ?? 30) / speed) * 1000 + 300;
    const bind = look === 'spark' && !!sk?.effects.some((e) => e.status_id === 'snare');
    // the shot's speed (an arc: its chord over the flight time) sets how far apart its tail steps are
    const mps = to && flightMs ? Math.hypot(to[0] - pos[0], to[1] - pos[1], to[2] - pos[2]) / (flightMs / 1000) : speed;
    const stepM = look ? Math.max(TAIL_STEP_M, (cubesPerStep(look, sk, bind) * mps) / PFX.tail_max_per_s) : TAIL_STEP_M;
    const spread = k > 1 ? projVisualRadius(sk) * 0.6 : 0;
    this.items.set(id, { mesh, pos, vel, t0: now, to, flightMs, life, sk, look, tint: colourOf(colour), bind, prev: [pos[0], pos[1], pos[2]], flown: 0, lastEmit: 0, stepM, k, tailMul: Math.sqrt(k), spread, tier });
    this.group.add(mesh);
  }

  /** where a projectile is now and its skill (for an impact effect before it is removed) */
  info(id: number): { pos: V3; sk?: SkillDef } | null {
    const p = this.items.get(id);
    return p ? { pos: [p.mesh.position.x, p.mesh.position.y, p.mesh.position.z], sk: p.sk } : null;
  }

  remove(id: number): void {
    const p = this.items.get(id);
    if (!p) return;
    this.group.remove(p.mesh);
    this.items.delete(id);
  }

  /** now: ms. The flight is a function of now; dt (s) is accepted for the frame loop's symmetry. */
  update(now: number, _dt = 0): void {
    const g = Number(TUNING.projectile_gravity ?? 0);
    const apex = TUNING.arc_apex_m;
    for (const h of this.halos.values()) h.count = 0;
    for (const [id, p] of this.items) {
      const e = now - p.t0;
      if (e > p.life) {
        this.remove(id);
        continue;
      }
      let x: number, y: number, z: number, vx: number, vy: number, vz: number;
      if (p.to && p.flightMs) {
        const k = Math.min(1, Math.max(0, e) / p.flightMs);
        const top = Math.max(p.pos[1], p.to[1]) + apex;
        x = p.pos[0] + (p.to[0] - p.pos[0]) * k;
        z = p.pos[2] + (p.to[2] - p.pos[2]) * k;
        // quadratic through the start, a raised middle and the end
        const y0 = p.pos[1], y1 = p.to[1];
        const b = 4 * top - 3 * y0 - y1, c = 2 * y0 + 2 * y1 - 4 * top;
        y = y0 + b * k + c * k * k;
        vx = p.to[0] - p.pos[0];
        vz = p.to[2] - p.pos[2];
        vy = b + 2 * c * k;
      } else {
        const s = Math.max(0, e) / 1000;
        x = p.pos[0] + p.vel[0] * s;
        y = p.pos[1] + p.vel[1] * s + 0.5 * g * s * s;
        z = p.pos[2] + p.vel[2] * s;
        [vx, vy, vz] = [p.vel[0], p.vel[1] + g * s, p.vel[2]];
      }
      p.mesh.position.set(x, y, z);
      this.dir.set(vx, vy, vz);
      if (this.dir.lengthSq() > 1e-12) p.mesh.quaternion.setFromUnitVectors(FORWARD, this.dir.normalize());
      // the fx budget (fxbudget.ts): the halo (its light) only at full, the tail thinned at lite, a bare head farther
      if (p.look && p.tier === 'full') this.glow(p);
      if (this.pools && p.look && (p.tier === 'full' || p.tier === 'lite')) {
        if (p.tier === 'lite') this.pools.lite(true);
        this.tail(id, p, x, y, z, now);
        if (p.tier === 'lite') this.pools.lite(false);
      }
    }
    for (const h of this.halos.values()) {
      h.visible = h.count > 0;
      if (h.count > 0) {
        h.instanceMatrix.needsUpdate = true;
        h.instanceColor!.needsUpdate = true;
      }
    }
  }

  /** the shot's halo instance: its head's place and turn, tinted head colour × halo_k */
  private glow(p: Proj): void {
    const h = this.halos.get(p.look!);
    if (!h || h.count >= PFX.halo_cap) return;
    p.mesh.updateMatrix();
    h.setMatrixAt(h.count, p.mesh.matrix);
    h.setColorAt(h.count, this.hc.copy(p.tint).multiplyScalar(PFX.halo_k));
    h.count++;
  }

  /** the tail steps between the last update's head and this one's, one every TAIL_STEP_M flown */
  private tail(id: number, p: Proj, x: number, y: number, z: number, now: number): void {
    const [px, py, pz] = p.prev;
    const seg = Math.hypot(x - px, y - py, z - pz);
    const from = p.flown;
    p.flown += seg;
    p.prev[0] = x; p.prev[1] = y; p.prev[2] = z;
    if (seg <= 0) return;
    if (p.flown - p.lastEmit > MAX_TAIL_STEPS * p.stepM) p.lastEmit = p.flown - MAX_TAIL_STEPS * p.stepM;
    while (p.lastEmit + p.stepM <= p.flown) {
      p.lastEmit += p.stepM;
      const k = Math.max(0, (p.lastEmit - from) / seg);
      this.step(id, p, px + (x - px) * k, py + (y - py) * k, pz + (z - pz) * k, now);
    }
  }

  /** one tail step of the shot's look at (qx, qy, qz); this.dir is the unit direction of flight */
  private step(id: number, p: Proj, qx: number, qy: number, qz: number, now: number): void {
    const { add, lit } = this.pools!, r = this.r, m = PFX.tail_size_mul;
    this.cur = p;
    switch (p.look) {
      case 'fireball':
        for (let i = 0; i < TAIL.fireball.n; i++) this.ember(qx, qy, qz);
        break;
      case 'crystal':
      case 'spear': {
        const t = TAIL[p.look];
        for (let i = 0; i < t.n; i++) add.spawn(this.cube(qx, qy, qz, 0, 0.3, G * m * (1 + i), t.life, colourOf(i ? '#a8ecff' : '#e8fbff'), 0, 4));
        break;
      }
      case 'spark': {
        const t = p.bind ? BIND_TAIL : TAIL.spark, j = p.bind ? 0.16 : 0;
        for (let i = 0; i < t.n; i++) {
          const s = this.cube(qx + (r() - 0.5) * j, qy + (r() - 0.5) * j, qz + (r() - 0.5) * j, 0, p.bind ? 4 : 2, G * m * (0.8 + r() * 0.6), t.life,
            colourOf(ELEMENT_COLOURS.thunder[Math.floor(r() * ELEMENT_COLOURS.thunder.length)]), -4, 3);
          s.spin = 30;
          add.spawn(s);
        }
        break;
      }
      case 'drip':
        // poison_arrow: the same width-matched streak as an arrow (Task 43 fix round 1), poison green
        this.streak(id, p, qx, qy, qz, now, DRIP_STREAK);
        for (let i = 0; i < TAIL.drip.n; i++) {
          const s = this.cube(qx, qy, qz, -0.5, 0.2, G * m, TAIL.drip.life, colourOf(i ? '#8de06a' : '#5fae3a'), -9, 0.5);
          s.bounce = false;
          lit.spawn(s);
        }
        break;
      case 'arrow': {
        this.streak(id, p, qx, qy, qz, now, '#ffffff');
        const fx = p.sk ? SKILL_FX[p.sk.id] : undefined;
        if (fx?.element === 'fire') for (let i = 0; i < TAIL.arrow.n; i++) this.ember(qx, qy, qz);
        if (fx?.area === 'arcStreak') for (let i = 0; i < TAIL.arrow.n / 2; i++) add.spawn(this.cube(qx, qy, qz, 0, 0.1, G * m, 1.0, colourOf('#ffffff'), 0, 2));
        break;
      }
      case 'crescent':
        for (let i = 0; i < TAIL.crescent.n; i++) {
          add.spawn(this.cube(qx + (r() - 0.5) * 0.6, qy + (r() - 0.5) * 0.1, qz + (r() - 0.5) * 0.6, -0.5, 0.6, G * m, TAIL.crescent.life, colourOf('#ffffff'), 0, 3));
        }
        break;
      case 'orb':
        for (let i = 0; i < TAIL.orb.n; i++) add.spawn(this.cube(qx, qy, qz, 0, 0.4, G * m * (1 + i), TAIL.orb.life, p.tint, 0, 3));
        break;
    }
  }

  /**
   * An arrow's streak in the ribbons, flat across the flight, and an upright one: as wide as the shot hits
   * (Task 43; projVisualRadius each side), so it reads from above and from the side. Shared by 'arrow' and
   * 'drip' (poison_arrow).
   */
  private streak(id: number, p: Proj, qx: number, qy: number, qz: number, now: number, colour: string): void {
    const ribbons = this.pools!.ribbons, d = this.dir, w = Math.max(PFX.streak_half_w, projVisualRadius(p.sk));
    let sx = -d.z, sz = d.x;
    const h = Math.hypot(sx, sz);
    if (h < 1e-6) { sx = 1; sz = 0; } else { sx /= h; sz /= h; }
    const a = this.a, b = this.b;
    a[0] = qx - sx * w; a[1] = qy; a[2] = qz - sz * w;
    b[0] = qx + sx * w; b[1] = qy; b[2] = qz + sz * w;
    ribbons.add(STREAK_KEY + id, a, b, colourOf(colour), now);
    // up = side × flight
    const ux = sz * d.y, uy = sx * d.z - sz * d.x, uz = -sx * d.y, un = Math.hypot(ux, uy, uz) || 1;
    a[0] = qx - (ux / un) * w; a[1] = qy - (uy / un) * w; a[2] = qz - (uz / un) * w;
    b[0] = qx + (ux / un) * w; b[1] = qy + (uy / un) * w; b[2] = qz + (uz / un) * w;
    ribbons.add(STREAK_UP_KEY + id, a, b, colourOf(colour), now, 0.6);
  }

  /** one fire ember (fire colours, rising with g +1.5) */
  private ember(qx: number, qy: number, qz: number): void {
    const r = this.r;
    this.pools!.add.spawn(this.cube(qx, qy, qz, -1, 0.8, G * PFX.tail_size_mul * (1 + Math.floor(r() * 2)), TAIL.fireball.life, colourOf(ELEMENT_COLOURS.fire[Math.floor(r() * ELEMENT_COLOURS.fire.length)]), 1.5, 2));
  }

  /**
   * Fills the one reused spawn argument: `back` × the flight direction plus up to `spread` m/s of random
   * drift. A widened shot's (Task 43) cubes are larger by its tailMul and start anywhere over its core.
   */
  private cube(qx: number, qy: number, qz: number, back: number, spread: number, size: number, life: number, colour: THREE.Color, g: number, drag: number): CubeSpawn {
    const r = this.r, s = this.s, d = this.dir, P = s.pos as [number, number, number], V = s.vel as [number, number, number];
    const c = this.cur, j = c ? c.spread : 0;
    if (c) size *= c.tailMul;
    P[0] = qx; P[1] = qy; P[2] = qz;
    if (j > 0) { P[0] += (r() - 0.5) * 2 * j; P[1] += (r() - 0.5) * 2 * j; P[2] += (r() - 0.5) * 2 * j; }
    V[0] = d.x * back + (r() - 0.5) * 2 * spread;
    V[1] = d.y * back + (r() - 0.5) * 2 * spread;
    V[2] = d.z * back + (r() - 0.5) * 2 * spread;
    s.size = size; s.life = life; s.colour = colour; s.g = g; s.drag = drag;
    s.grow = s.spin = undefined;
    s.bounce = s.hold = undefined;
    return s;
  }

  dispose(): void {
    for (const id of [...this.items.keys()]) this.remove(id);
    for (const g of this.geos.values()) g.dispose();
    for (const m of this.mats.values()) m.dispose();
    for (const h of this.halos.values()) {
      this.group.remove(h);
      h.geometry.dispose();
      (h.material as THREE.Material).dispose();
      h.dispose();
    }
    this.geos.clear();
    this.mats.clear();
    this.halos.clear();
  }
}
