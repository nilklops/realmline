// Attack visuals that cover the real hit area (Task 43). Task 42 widened the hit shapes; these effects
// draw them, so a hit at the edge of a cone, a line or a dash is seen to land:
//   - the slash wave: a crescent sheet swept across the whole effective cone of a melee skill (radius =
//     range_m, sweep = angle_deg, in the clip's swing direction), with a bright rim and voxel sparkle,
//     and for a spin skill (whirlwind, triple_cleave) a full turn at the effective radius;
//   - the line streak: a band over the ground with the effective half width along the whole line;
//   - the dash wake: a band the effective width along a dash.
// Everything goes into the shared effect pools (the ribbons and the additive / lit cubes): no new draw,
// nothing allocated per cast or per frame. ElementFx schedules the steps on the caster's clock and calls
// the step functions here. Visual only.
import * as THREE from 'three/webgpu';
import type { CubeSpawn, FxPools } from './fxpool';
import type { SkillDef } from './master';

/** which way a skill's clip swings across its cone: right→left, left→right, out from the centre both ways, a full turn */
export type SwingDir = 'rl' | 'lr' | 'centre' | 'spin';

/**
 * The melee skills with a slash wave and the way their clips swing (spec 6.8 clips): the level cuts and the
 * axe chop come from the right across to the left; the shield bash, the overhead cleave and the crossed
 * dagger stab burst out from the centre; whirlwind and triple_cleave turn full circles (left, as the hips).
 */
export const SWING: Readonly<Record<string, SwingDir>> = {
  basic_melee: 'rl', searing_edge: 'rl', axe_strike: 'rl',
  leg_cut: 'rl', armor_cut: 'rl', arm_cut: 'rl',
  shield_strike: 'centre', heavy_cleave: 'centre', ambush: 'centre',
  whirlwind: 'spin', triple_cleave: 'spin',
  // crafted melee cones (Task 8): the swing of the clip they play (axe_chop, slash_h, daggers_cut_mid)
  flame_slash: 'rl', frost_bash: 'rl', venom_blade: 'rl',
};

/** the line skills that get a streak over the ground */
export const STREAK_SKILLS: ReadonlySet<string> = new Set(['shock_line', 'lightning_line', 'piercing_arrow']);

/**
 * The sizes and lives of the reach effects (the effect table, as AREA_FX; user ruling 2026-11-30: they must
 * read at play distance).
 */
export const REACH_FX = {
  slash: {
    /** a wave sample's fade (ms); heavy skills (power tier 2) a little longer */
    life_ms: 230, heavy_life_ms: 270,
    /** the crescent's depth at its middle, as a share of the radius; heavy waves are thicker */
    thick: 0.42, heavy_thick: 0.62,
    /** a spin's ring is shallower (its radius is larger and it turns all round) */
    spin_thick: 0.28,
    /** the sheet tilts down outward (m from the inner to the outer edge), so it faces the attacker's camera and an observer above */
    tilt_in: 0.15, tilt_out: 0.45,
    /** the sweep (ms of the caster's clock) of an arc; the wave front passes the cone's centre at the contact */
    sweep_ms: 110, spin_ms: 240,
    /** at most this angle (rad) between two samples (the ribbon breaks a strip past RIBBON_BREAK_M) */
    step_rad: 0.17,
    /** the rim: a bright band this deep (m) just inside the radius */
    rim_m: 0.16,
    /** additive cubes per sample: at the rim and scattered over the band (heavy: more) */
    rim_cubes: 2, band_cubes: 2, heavy_rim_cubes: 4, heavy_band_cubes: 3,
    /** the sheet's height over the caster's feet: the level cuts at the chest, the bursts low, spins at the waist */
    y: { rl: 1.05, lr: 1.05, centre: 0.55, spin: 0.95 } as Record<SwingDir, number>,
    /** heavy skills: a scuff ring of dust round the feet at the contact */
    scuff: 36, scuff_r: 0.7, scuff_speed: 3.2,
  },
  streak: {
    /** steps along the line, `step_ms` apart; a sample every `sample_m`; edge cubes every `edge_m` */
    steps: 5, step_ms: 40, sample_m: 1, edge_m: 0.5, life_ms: 450, y: 0.25, start_m: 0.6,
  },
  wake: {
    /** one sample about every `sample_m` of the dash, life (ms), height over the ground */
    sample_m: 1, life_ms: 500, y: 0.2, edge_cubes: 2,
  },
} as const;

/** the slash wave of a skill: its cone, the swing and the sweep; null when the skill has none */
export interface SlashArc {
  dir: SwingDir;
  /** the effective range_m (cone) or radius (circle) */
  radius: number;
  /** half the effective cone angle (rad); π for a spin */
  half: number;
  /** the caster's yaw (0 faces −Z) */
  yaw: number;
  /** samples of the wave (per side for 'centre') */
  n: number;
  /** ms of the sweep */
  sweepMs: number;
}

/** the slash wave of sk cast facing yaw, written into `out` when given (no allocation), or null */
export function slashArc(sk: SkillDef, yaw: number, out?: SlashArc): SlashArc | null {
  const dir = SWING[sk.id];
  if (!dir) return null;
  const spin = dir === 'spin';
  const radius = spin ? sk.radius_or_half_width_m : sk.range_m;
  const half = spin ? Math.PI : (sk.angle_deg * Math.PI) / 360;
  if (!(radius > 0) || !(half > 0)) return null;
  const S = REACH_FX.slash, span = dir === 'centre' ? half : 2 * half;
  // the chord between two samples stays well inside RIBBON_BREAK_M at any radius
  const step = Math.min(S.step_rad, 1 / radius);
  const n = Math.max(3, Math.ceil(span / step) + 1);
  // a spin turns once per hit interval at most
  const sweepMs = spin ? (sk.hit_count > 1 && sk.hit_interval_ms > 0 ? Math.min(S.spin_ms, sk.hit_interval_ms * 0.9) : S.spin_ms) : S.sweep_ms;
  if (!out) return { dir, radius, half, yaw, n, sweepMs };
  out.dir = dir; out.radius = radius; out.half = half; out.yaw = yaw; out.n = n; out.sweepMs = sweepMs;
  return out;
}

/** the angle (rad, + = to the caster's left) of sample i: 'centre' gives the + side; the − side mirrors it */
export function sampleAngle(a: SlashArc, i: number): number {
  const u = a.n > 1 ? i / (a.n - 1) : 0;
  switch (a.dir) {
    case 'rl': return -a.half + 2 * a.half * u;
    case 'lr': return a.half - 2 * a.half * u;
    case 'centre': return a.half * u;
    case 'spin': return -Math.PI + 2 * Math.PI * u;
  }
}

/** when sample i fires, ms after the contact: the front passes the centre at the contact (a burst starts there) */
export function sampleDelay(a: SlashArc, i: number): number {
  const u = a.n > 1 ? i / (a.n - 1) : 0;
  return a.dir === 'centre' ? u * a.sweepMs : (u - 0.5) * a.sweepMs;
}

/** the crescent's depth at share u of the sweep, as a share of the radius: thin tips, full in the middle */
function depthAt(dir: SwingDir, u: number, thick: number): number {
  if (dir === 'centre') return thick * (1 - 0.6 * u);
  if (dir === 'spin') return thick * (0.65 + 0.35 * Math.sin(Math.PI * u));
  return thick * (0.3 + 0.7 * Math.sin(Math.PI * u));
}

const C_WHITE = new THREE.Color('#ffffff');

/** the ribbon keys of the waves: disjoint from the weapon trails (entityId·4 + f) and the shot streaks (1e6 + id) */
export const REACH_KEY = 3e6;
/** keys a wave or a streak reserves (centre: two bands and two rims; streak: two halves) */
const KEYS_PER = 4;
const KEY_SLOTS = 250_000;

/**
 * The step functions of the reach effects, writing into the pools with one reused spawn argument and
 * scratch points. Each wave, streak or wake takes a fresh key block (nextKey) so its strips never join
 * another's.
 */
export class ReachFx {
  private readonly s: CubeSpawn = { pos: [0, 0, 0], vel: [0, 0, 0], size: 0, life: 0, colour: new THREE.Color() };
  private readonly a: [number, number, number] = [0, 0, 0];
  private readonly b: [number, number, number] = [0, 0, 0];
  private readonly c: [number, number, number] = [0, 0, 0];
  private seq = 0;

  constructor(private readonly pools: FxPools, private readonly groundAt: (x: number, z: number) => number) {}

  /** a fresh block of KEYS_PER ribbon keys */
  nextKey(): number {
    const k = REACH_KEY + (this.seq % KEY_SLOTS) * KEYS_PER;
    this.seq++;
    return k;
  }

  /**
   * Sample i of a slash wave from the caster's feet (x, y, z): one band sample (inner edge → the radius)
   * and one rim sample per side, with additive cubes at the rim and over the band. r: the event's random.
   */
  slashStep(a: SlashArc, i: number, x: number, y: number, z: number, key: number, heavy: boolean, pal: readonly THREE.Color[], rim: THREE.Color, now: number, r: () => number): void {
    const S = REACH_FX.slash, u = a.n > 1 ? i / (a.n - 1) : 0;
    const life = heavy ? S.heavy_life_ms : S.life_ms;
    const R = a.radius, inner = R * (1 - depthAt(a.dir, u, a.dir === 'spin' ? S.spin_thick : heavy ? S.heavy_thick : S.thick));
    const h = y + S.y[a.dir], th = sampleAngle(a, i), lo = h - S.tilt_out;
    for (let side = 0; side < (a.dir === 'centre' ? 2 : 1); side++) {
      const yw = a.yaw + (side ? -th : th), dx = -Math.sin(yw), dz = -Math.cos(yw), k = key + side * 2;
      this.put(this.a, x + dx * inner, h + S.tilt_in, z + dz * inner);
      this.put(this.b, x + dx * R, lo, z + dz * R);
      this.pools.ribbons.add(k, this.a, this.b, pal[0], now, 1, life);
      const rimK = S.rim_m / Math.max(0.01, R - inner);
      this.put(this.a, x + dx * (R - S.rim_m), lo + (h + S.tilt_in - lo) * rimK, z + dz * (R - S.rim_m));
      this.pools.ribbons.add(k + 1, this.a, this.b, rim, now, 1, life * 0.8);
      // sparkle: bright grains thrown out at the rim, smaller ones over the band
      const nr = heavy ? S.heavy_rim_cubes : S.rim_cubes, nb = heavy ? S.heavy_band_cubes : S.band_cubes, add = this.pools.add;
      for (let j = 0; j < nr; j++) {
        const d = R - r() * 0.15, sp = 1 + r() * 1.5;
        this.at(x + dx * d, lo + (r() - 0.5) * 0.3, z + dz * d, dx * sp, (r() - 0.3) * 1.2, dz * sp,
          (j === 0 && heavy ? 0.15 : 0.088 + 0.022 * Math.floor(r() * 2)), 0.22 + r() * 0.12, j === 0 ? rim : pal[j % pal.length]);
        this.s.g = 0; this.s.drag = 4; this.s.spin = 10;
        add.spawn(this.s);
      }
      for (let j = 0; j < nb; j++) {
        const q = r(), d = inner + (R - inner) * q;
        this.at(x + dx * d, h + S.tilt_in - (h + S.tilt_in - lo) * q + (r() - 0.5) * 0.2, z + dz * d, dx * 0.6, 0.3, dz * 0.6, 0.066, 0.18 + r() * 0.1, pal[(j + 1) % pal.length]);
        this.s.g = 0; this.s.drag = 3;
        add.spawn(this.s);
      }
    }
  }

  /** a heavy skill's scuff: a ring of dust thrown out round the caster's feet at the contact */
  scuff(x: number, z: number, dust: readonly THREE.Color[], r: () => number): void {
    const S = REACH_FX.slash, y = this.groundAt(x, z), lit = this.pools.lit;
    for (let k = 0; k < S.scuff; k++) {
      const a = (k / S.scuff) * Math.PI * 2 + r() * 0.15, c = Math.cos(a), sn = Math.sin(a), sp = S.scuff_speed * (0.8 + r() * 0.4);
      this.at(x + c * S.scuff_r, y + 0.15 + r() * 0.2, z + sn * S.scuff_r, c * sp, 0.6 + r() * 0.9, sn * sp, 0.088 + 0.022 * Math.floor(r() * 3), 0.45 + r() * 0.25, dust[k % dust.length]);
      this.s.g = -3; this.s.drag = 2.5; this.s.grow = 1; this.s.spin = 3;
      lit.spawn(this.s);
    }
  }

  /**
   * One stretch of a band along a line or dash, over the ground from the caster (x, z) along yaw: the
   * stretch [d0, d1] of the length, sampled every sampleM, two halves (centre → each edge) of the
   * effective half width hw, with additive cubes on both edges every edgeM (0: none). y: over the ground.
   * first: the band's first stretch (it also lays the sample at d0, so the band starts there).
   */
  band(x: number, z: number, yaw: number, d0: number, d1: number, hw: number, key: number, colour: THREE.Color, edge: THREE.Color,
    lifeMs: number, y: number, sampleM: number, edgeM: number, first: boolean, now: number): void {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw), sx = -fz, sz = fx;
    const n = Math.max(1, Math.ceil((d1 - d0) / sampleM));
    for (let k = first ? 0 : 1; k <= n; k++) {
      const d = d0 + ((d1 - d0) * k) / n, cx = x + fx * d, cz = z + fz * d, gy = this.groundAt(cx, cz) + y;
      this.put(this.c, cx, gy, cz);
      this.put(this.a, cx - sx * hw, this.groundAt(cx - sx * hw, cz - sz * hw) + y, cz - sz * hw);
      this.pools.ribbons.add(key, this.c, this.a, colour, now, 1, lifeMs);
      this.put(this.b, cx + sx * hw, this.groundAt(cx + sx * hw, cz + sz * hw) + y, cz + sz * hw);
      this.pools.ribbons.add(key + 1, this.c, this.b, colour, now, 1, lifeMs);
    }
    if (edgeM <= 0) return;
    const m = Math.max(1, Math.round((d1 - d0) / edgeM)), add = this.pools.add;
    for (let k = 0; k < m; k++) {
      const d = d0 + ((d1 - d0) * (k + 0.5)) / m;
      for (let side = -1; side <= 1; side += 2) {
        const ex = x + fx * d + sx * hw * side, ez = z + fz * d + sz * hw * side;
        this.at(ex, this.groundAt(ex, ez) + y + 0.05, ez, 0, 0.4, 0, k % 2 ? 0.088 : 0.11, lifeMs / 1000, edge);
        this.s.g = 0; this.s.drag = 2; this.s.hold = true; this.s.align = true; this.s.bounce = false;
        add.spawn(this.s);
      }
    }
  }

  private put(p: [number, number, number], x: number, y: number, z: number): void {
    p[0] = x; p[1] = y; p[2] = z;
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
}

/** the line streak's half width and length: the effective hit shape */
export function streakShape(sk: SkillDef): { hw: number; length: number } {
  return { hw: sk.radius_or_half_width_m, length: sk.range_m };
}
