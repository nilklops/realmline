// Sprint dust (anim/sprint.ts): a sprinting body kicks a few grains of dust behind its feet about once a footfall.
// The tier per puff comes from the fx budget (fxbudget.ts: mine full, others by distance, charged like a cast), so a
// crowd of runners far away costs nothing. Drawing only.
import * as THREE from 'three/webgpu';
import type { CubeSpawn, FxPools } from './fxpool';
import type { FxTier } from './fxbudget';
import { DUST_COLOURS } from './hitfx';
import { SPRINT_DUST_EVERY_M, sprintDustCount } from './anim/sprint';

/** one character grain (m), as hitfx.ts */
const GRAIN = 0.022;
/** below this shown sprint amount the body is not sprinting (no dust) */
const DUST_FROM_K = 0.6;
const C_DUST = DUST_COLOURS.map((h) => new THREE.Color(h));

interface Track { x: number; z: number; acc: number; n: number }

export class SprintDust {
  private readonly tracks = new Map<number, Track>();
  private readonly s: CubeSpawn = { pos: [0, 0, 0], vel: [0, 0, 0], size: 0, life: 0, colour: C_DUST[0] };
  /** puffs spawned (tests, debug) */
  spawned = 0;

  constructor(private readonly pools: Pick<FxPools, 'lit'>) {}

  /**
   * One body's frame: k its shown sprint amount (SkinRig.sprintK), (x, y, z) its feet, yaw its facing. tier is
   * asked only when a puff is due.
   */
  frame(id: number, k: number, x: number, y: number, z: number, yaw: number, tier: () => FxTier): void {
    if (k < DUST_FROM_K) {
      this.tracks.delete(id);
      return;
    }
    let t = this.tracks.get(id);
    if (!t) {
      this.tracks.set(id, (t = { x, z, acc: SPRINT_DUST_EVERY_M * 0.5, n: 0 }));
      return;
    }
    const step = Math.hypot(x - t.x, z - t.z);
    t.x = x;
    t.z = z;
    if (step > 3) return; // a teleport or a respawn: no trail across it
    t.acc += step;
    if (t.acc < SPRINT_DUST_EVERY_M) return;
    t.acc -= SPRINT_DUST_EVERY_M;
    t.n++;
    const n = sprintDustCount(tier());
    // behind the body, off the foot that just pushed (alternating sides)
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw), side = t.n % 2 ? 0.12 : -0.12;
    const s = this.s, p = s.pos as [number, number, number], v = s.vel as [number, number, number];
    for (let i = 0; i < n; i++) {
      const r1 = hash(id, t.n, i), r2 = hash(id, t.n, i + 7);
      p[0] = x - fx * 0.25 - fz * side + (r1 - 0.5) * 0.15;
      p[1] = y + 0.05 + r2 * 0.08;
      p[2] = z - fz * 0.25 + fx * side + (r2 - 0.5) * 0.15;
      const back = 0.6 + r1 * 0.6;
      v[0] = -fx * back + (r2 - 0.5) * 0.5;
      v[1] = 0.5 + r1 * 0.7;
      v[2] = -fz * back + (r1 - 0.5) * 0.5;
      s.size = GRAIN * (2 + Math.floor(r2 * 2));
      s.life = 0.45 + r1 * 0.25;
      s.colour = C_DUST[(t.n + i) % C_DUST.length];
      s.g = -0.8; s.drag = 3.5; s.grow = 1.6; s.spin = 2;
      s.bounce = s.hold = undefined;
      this.pools.lit.spawn(s);
      this.spawned++;
    }
  }

  /** forgets a body (left the game) */
  drop(id: number): void {
    this.tracks.delete(id);
  }
}

/** a small deterministic 0..1 noise per (id, puff, grain): no Math.random, no allocation */
function hash(a: number, b: number, c: number): number {
  let h = (a * 374761393 + b * 668265263 + c * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
