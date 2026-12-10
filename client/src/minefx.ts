// A pick strike's effects (Task 39 addition): each time a mining body's pick hits (the mine clip's
// contact marker, SkinRig.takeMineStrike), a few crystal chips (cyan and violet, lit cubes) jump off the
// point and a small spark flashes (additive cubes), all from the shared effect pools (no new draws).
// The "tink" sound goes through the mineAudio hook: Task 40's audio sets it; until then it is null.
import * as THREE from 'three/webgpu';
import type { CubePool, CubeSpawn } from './fxpool';
import { rng } from './fxpool';

/** chip and spark counts, sizes (grains of 2.2 cm), lives (s) and speeds (m/s); presentation only */
export const MINE_FX = {
  chips: 5, chipGrains: [2, 3], chipLife: [0.55, 0.85], chipSpeed: [1.4, 2.6],
  sparks: 4, sparkGrains: [1, 2], sparkLife: [0.12, 0.22], sparkSpeed: [2, 4],
  /** strikes farther than this from the camera draw nothing and make no sound */
  maxM: 45,
} as const;
const GRAIN = 0.022;

const CHIP = ['#7fe9ff', '#5fc6f2', '#b48cff', '#9a6ff0', '#d8f6ff'].map((h) => new THREE.Color(h));
const SPARK = ['#fffbe8', '#ffe9a8', '#c8f4ff'].map((h) => new THREE.Color(h));

/** the audio hook: called once per drawn strike with its world point; null until audio lands (Task 40) */
export const mineAudio: { tink: ((x: number, y: number, z: number) => void) | null } = { tink: null };

const lerp = (r: () => number, [a, b]: readonly [number, number] | readonly number[]) => a + (b - a) * r();

/**
 * One strike at `p` (the pick's point, world), the body standing at `from` (x, z): chips thrown back
 * toward the miner and up, a spark at the point. `seed` makes it repeatable.
 */
export function mineStrike(pools: { lit: CubePool; add: CubePool }, p: THREE.Vector3, from: readonly [number, number], seed: number, s: CubeSpawn = spawnArg()): void {
  const r = rng(seed);
  // back toward the miner (unit, horizontal); straight up when the point is on top of them
  let bx = from[0] - p.x, bz = from[1] - p.z;
  const l = Math.hypot(bx, bz);
  if (l > 1e-3) (bx /= l), (bz /= l);
  else bx = bz = 0;
  for (let i = 0; i < MINE_FX.chips; i++) {
    const sp = lerp(r, MINE_FX.chipSpeed), side = (r() - 0.5) * 1.6;
    fill(s, p, (bx * 0.6 - bz * side * 0.5) * sp, (0.9 + r() * 0.6) * sp, (bz * 0.6 + bx * side * 0.5) * sp,
      GRAIN * Math.round(lerp(r, MINE_FX.chipGrains)), lerp(r, MINE_FX.chipLife), CHIP[i % CHIP.length]);
    s.g = -12; s.drag = 0.8; s.spin = 14;
    pools.lit.spawn(s);
  }
  for (let i = 0; i < MINE_FX.sparks; i++) {
    const sp = lerp(r, MINE_FX.sparkSpeed), a = r() * Math.PI * 2;
    fill(s, p, Math.cos(a) * sp * 0.7 + bx * sp * 0.4, (0.4 + r() * 0.8) * sp, Math.sin(a) * sp * 0.7 + bz * sp * 0.4,
      GRAIN * Math.round(lerp(r, MINE_FX.sparkGrains)), lerp(r, MINE_FX.sparkLife), SPARK[i % SPARK.length]);
    s.g = -4; s.drag = 4; s.spin = 30;
    pools.add.spawn(s);
  }
  mineAudio.tink?.(p.x, p.y, p.z);
}

/** a reusable spawn argument */
export const spawnArg = (): CubeSpawn => ({ pos: [0, 0, 0], vel: [0, 0, 0], size: 0, life: 0, colour: CHIP[0] });

function fill(s: CubeSpawn, p: THREE.Vector3, vx: number, vy: number, vz: number, size: number, life: number, colour: THREE.Color): void {
  const q = s.pos as [number, number, number], v = s.vel as [number, number, number];
  q[0] = p.x; q[1] = p.y; q[2] = p.z;
  v[0] = vx; v[1] = vy; v[2] = vz;
  s.size = size; s.life = life; s.colour = colour;
  s.g = s.drag = s.grow = s.spin = undefined;
  s.bounce = s.hold = undefined;
}
