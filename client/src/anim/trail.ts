// Weapon trails (spec 6.11, M2): during a melee swing's trail window (the clip's `trail` marker) the two
// trail points of each trailing weapon frame (hilt side, tip; anim/bones.ts weaponFrames) are sampled
// into the shared RibbonPool, one ribbon per body and weapon frame. The ribbon fades over
// fx.trail_life_ms (the scene steps the pool). A fire or poison blade (SKILL_FX blade) also sheds embers
// or drops from the tip into the spark pool. Nothing is allocated per sample (spec 6.13).
import * as THREE from 'three/webgpu';
import { ELEMENT_COLOURS, SKILL_FX, colourOf } from '../elemfx';
import { type CubePool, type CubeSpawn, RIBBON_BREAK_M, type RibbonPool, rng } from '../fxpool';
import type { ActorRig } from '../rigs';
import type { ClipMarkers } from './bake';
import { type Grip, gripOf } from './bones';

/** the band colour by skill id: white, the fire blade orange, the poison dash green */
export const TRAIL_COLOUR: Record<string, string> = { default: '#ffffff', searing_edge: '#ff9a3c', venom_dash: '#6ee06a' };

/** which weaponFrames entries trail, per grip: the sword (not the shield), the axe, the staff, both daggers; the bow none */
export const TRAIL_FRAMES: Record<Grip, readonly number[]> = { shieldSword: [0], axe: [0], staff: [0], bow: [], daggers: [0, 1] };

/** clips whose strike is the shield: its frame trails instead of the sword's */
export const TRAIL_FRAMES_BY_CLIP: Record<string, readonly number[]> = { shield_strike: [1], shield_sweep: [1] };

/**
 * What a blade sheds per trail sample at the tip (spec 6.12): fire, additive embers that rise (g +1.5);
 * poison, lit drops that fall (g −9). The plan's 1 per sample and lives of 0.3 / 0.4 s, raised to 3 per
 * sample, 3–6 grains and longer lives for the user ruling of 2026-11-30 (trails denser and longer-lived).
 */
export const BLADE_SHED = {
  fire: { n: 3, life: 0.45, g: 1.5, size: 0.066 },
  poison: { n: 3, life: 0.6, g: -9, size: 0.066 },
} as const;
/** the poison blade's drop colour (the fire embers use ELEMENT_COLOURS.fire, read at sample time: import cycle) */
const POISON_DROP = ['#5fae3a'] as const;

/** sub-samples between two frames' samples of one ribbon, so a fast swing stays an arc */
const SUB = [1 / 4, 2 / 4, 3 / 4] as const;

/**
 * The sub-samples swing round a pivot at this fraction of the body height above the feet (the
 * shoulders), not along the straight chord: a chop from overhead-behind to the front covers ~1.6 m
 * in one 60 Hz frame, and the chord would cut through the head.
 */
const PIVOT_FRAC = 0.75;

/** past this many remembered ribbons, the ones idle for FORGET_MS are dropped */
const MAX_RIBBONS = 256;
const FORGET_MS = 1000;

/** the newest sample of one ribbon */
interface Last { a: [number, number, number]; b: [number, number, number]; t: number; root: [number, number, number] }

export class WeaponTrails {
  private readonly pts: THREE.Vector3[] = [];
  private readonly last = new Map<number, Last>();
  private readonly colours = new Map<string, THREE.Color>();
  private readonly ta: [number, number, number] = [0, 0, 0];
  private readonly tb: [number, number, number] = [0, 0, 0];
  /** the `now` of this frame's samples and of the frame before (a new value starts a new frame) */
  private curNow = NaN;
  private prevNow = NaN;
  /** where blade embers and drops go (the scene's additive pool); none until set */
  private sparks: CubePool | null = null;
  private drops: CubePool | null = null;
  private readonly spawn: CubeSpawn = { pos: [0, 0, 0], vel: [0, 0, 0], size: 0, life: 0, colour: new THREE.Color() };
  private readonly rand = rng(21);

  constructor(private readonly pool: RibbonPool) {}

  /**
   * The cube pool the fire blade's embers go to. The poison drops are lit cubes: they go to `lit`
   * when given, else to this pool too.
   */
  setSparkPool(pool: CubePool, lit?: CubePool): void {
    this.sparks = pool;
    this.drops = lit ?? pool;
  }

  /**
   * One frame of body `key`'s trail: nothing unless clipTime is inside markers.trail. Ribbon key
   * key·4 + frame index; colour by skillId; alpha the body's look opacity (skillPlayback).
   */
  sample(key: number, rig: ActorRig, clipTime: number, markers: ClipMarkers | undefined, skillId: string, now: number): void {
    const win = markers?.trail;
    if (!win || clipTime < win[0] || clipTime > win[1]) return;
    if (now !== this.curNow) {
      this.prevNow = this.curNow;
      this.curNow = now;
      // ribbons of bodies that left: forget them once there are many
      if (this.last.size > MAX_RIBBONS) for (const [k, l] of this.last) if (!(now - l.t < FORGET_MS)) this.last.delete(k);
    }
    const pb = rig.skillPlayback();
    const frames = (pb && TRAIL_FRAMES_BY_CLIP[pb.clip]) ?? TRAIL_FRAMES[gripOf(rig.style)];
    if (frames.length === 0) return;
    const n = rig.weaponPoints(this.pts);
    const colour = this.colour(skillId), alpha = pb?.opacity ?? 1, root = rig.root.position;
    for (const f of frames) {
      if (2 * f + 1 >= n) continue;
      const pa = this.pts[2 * f], pbt = this.pts[2 * f + 1], k = key * 4 + f;
      let l = this.last.get(k);
      if (!l) this.last.set(k, (l = { a: [0, 0, 0], b: [0, 0, 0], t: NaN, root: [0, 0, 0] }));
      // the previous sample is from the last frame and the body did not jump (a teleport is left to
      // the pool's break): fill the gap with 3 sub-samples swung round the shoulders
      const lr = l.root;
      if (l.t === this.prevNow && Math.hypot(root.x - lr[0], root.y - lr[1], root.z - lr[2]) <= RIBBON_BREAK_M) {
        const lift = rig.height * PIVOT_FRAC;
        for (const u of SUB) {
          const px = lr[0] + (root.x - lr[0]) * u, py = lr[1] + (root.y - lr[1]) * u + lift, pz = lr[2] + (root.z - lr[2]) * u;
          swing(this.ta, l.a, lr, pa, root, lift, px, py, pz, u);
          swing(this.tb, l.b, lr, pbt, root, lift, px, py, pz, u);
          this.pool.add(k, this.ta, this.tb, colour, l.t + (now - l.t) * u, alpha);
        }
      }
      l.a[0] = pa.x; l.a[1] = pa.y; l.a[2] = pa.z;
      l.b[0] = pbt.x; l.b[1] = pbt.y; l.b[2] = pbt.z;
      lr[0] = root.x; lr[1] = root.y; lr[2] = root.z;
      l.t = now;
      this.pool.add(k, l.a, l.b, colour, now, alpha);
      this.shed(skillId, pbt);
    }
  }

  /** a fire or poison blade's embers or drops at the tip */
  private shed(skillId: string, tip: THREE.Vector3): void {
    if (!this.sparks) return;
    const blade = SKILL_FX[skillId]?.blade;
    if (!blade) return;
    const b = BLADE_SHED[blade], pool = blade === 'fire' ? this.sparks : this.drops!, s = this.spawn, r = this.rand;
    const colours = blade === 'fire' ? ELEMENT_COLOURS.fire : POISON_DROP;
    const p = s.pos as [number, number, number], v = s.vel as [number, number, number];
    for (let i = 0; i < b.n; i++) {
      p[0] = tip.x + (r() - 0.5) * 0.06; p[1] = tip.y + (r() - 0.5) * 0.06; p[2] = tip.z + (r() - 0.5) * 0.06;
      v[0] = (r() - 0.5) * 0.8; v[1] = blade === 'fire' ? 0.4 + r() * 0.6 : 0; v[2] = (r() - 0.5) * 0.8;
      s.size = b.size * (1 + Math.floor(r() * 2)); s.life = b.life * (0.8 + r() * 0.4);
      s.colour = colourOf(colours[i % colours.length]);
      s.g = b.g; s.drag = 1.5; s.spin = 8; s.bounce = false;
      pool.spawn(s);
    }
  }

  private colour(skillId: string): THREE.Color {
    let c = this.colours.get(skillId);
    if (!c) this.colours.set(skillId, (c = new THREE.Color(TRAIL_COLOUR[skillId] ?? TRAIL_COLOUR.default)));
    return c;
  }
}

/**
 * A point between p0 (last frame, body root r0) and p1 (this frame, root r1) at u: its offset from the
 * shoulder pivot turns along the great circle (slerp) and its length eases linearly, then it is put
 * back on the pivot (px, py, pz) of u. Offsets almost parallel or opposite fall back to the chord.
 */
function swing(out: [number, number, number], p0: readonly number[], r0: readonly number[], p1: THREE.Vector3, r1: THREE.Vector3, lift: number, px: number, py: number, pz: number, u: number): void {
  const ax = p0[0] - r0[0], ay = p0[1] - r0[1] - lift, az = p0[2] - r0[2];
  const bx = p1.x - r1.x, by = p1.y - r1.y - lift, bz = p1.z - r1.z;
  const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
  const cos = la > 1e-6 && lb > 1e-6 ? (ax * bx + ay * by + az * bz) / (la * lb) : 1;
  if (cos > 0.9995 || cos < -0.98) {
    out[0] = px + ax + (bx - ax) * u;
    out[1] = py + ay + (by - ay) * u;
    out[2] = pz + az + (bz - az) * u;
    return;
  }
  const th = Math.acos(cos), sn = Math.sin(th);
  const ka = (Math.sin((1 - u) * th) / sn) / la, kb = (Math.sin(u * th) / sn) / lb, len = la + (lb - la) * u;
  out[0] = px + (ax * ka + bx * kb) * len;
  out[1] = py + (ay * ka + by * kb) * len;
  out[2] = pz + (az * ka + bz * kb) * len;
}
