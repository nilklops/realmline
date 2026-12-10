// Baking (spec 6.13, plan decision 5): each clip's pose function is sampled on a fixed grid, solved,
// and stored as compact tracks, one JSON file per grip under anim/baked/. `npm run bake-anim` writes
// the files; without it, bake.test.ts checks that they still match the code keys.
import * as THREE from 'three/webgpu';
import type { E, Pose } from './author';
import { BONE_NAMES, DUMMY_BONE_NAMES, type DummyBoneName, type Grip, GRIPS } from './bones';
import { encodeF, encodeQ } from './codec';
import { emptyStats, eq, type SolveStats, solvePose } from './solve';

/** clip seconds (re-exported by timing.ts); impact: the visible slam when it is not contact[0] (only leap_strike, 0.55) */
export interface ClipMarkers { windEnd: number; contact: number[]; followEnd: number; trail?: [number, number]; impact?: number }
export interface ClipDef {
  name: string; grip: Grip | 'dummy'; duration: number; fps: 30 | 60 | 120;
  loop: boolean; additive: boolean; fadeInMs: number;
  pose: ((t: number) => Pose) | ((t: number) => Record<DummyBoneName, E>);
  markers?: ClipMarkers;
}
export interface BakedClip {
  name: string; duration: number; fps: number; loop: boolean; additive: boolean; fadeInMs: number; markers?: ClipMarkers;
  /** bone name -> encodeQ of its quaternions (one key when constant) */
  tracks: Record<string, string>;
  /** encodeF of the hips positions (one key when constant); infantry only */
  hips?: string;
  stats?: SolveStats;
  /** bow only, Task 16: (time, value) at each change, first key at t = 0 */
  nock?: [number, 0 | 1][];
}
export interface BakedFile { version: 1; clips: Record<string, BakedClip> }

/** the number of keys of a baked clip: round(duration·fps) + 1, at t_i = i/(n−1)·duration */
export const keyCount = (duration: number, fps: number): number => Math.max(2, Math.round(duration * fps) + 1);

const EPS = 1 / 32767;
/** one key when every frame is within 1/32767 of the first */
function squash(v: number[], width: number): number[] {
  for (let i = width; i < v.length; i++) if (Math.abs(v[i] - v[i % width]) > EPS) return v;
  return v.slice(0, width);
}
/** no long-way interpolation between neighbouring samples */
function continuous(v: number[]): number[] {
  for (let i = 4; i < v.length; i += 4)
    if (v[i] * v[i - 4] + v[i + 1] * v[i - 3] + v[i + 2] * v[i - 2] + v[i + 3] * v[i - 1] < 0) for (let j = 0; j < 4; j++) v[i + j] = -v[i + j];
  return v;
}
const round4 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : x);

/**
 * Samples a clip's pose function and solves each sample. Infantry clips get a quaternion track per bone
 * (root excluded: the rig owns it) and hips.position, plus the solve statistics; dummy clips give Euler
 * angles per dummy bone and solve nothing.
 */
export function bakeClip(def: ClipDef): BakedClip {
  const n = keyCount(def.duration, def.fps);
  const q: Record<string, number[]> = {};
  const hips: number[] = [];
  const stats = def.grip === 'dummy' ? undefined : emptyStats();
  const push = (b: string, v: THREE.Quaternion) => (q[b] ??= []).push(v.x, v.y, v.z, v.w);
  /** the arrow's shown/hidden value at each sample (infantry only) */
  const nocks: [number, 0 | 1][] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * def.duration;
    if (def.grip === 'dummy') {
      const e = (def.pose as (t: number) => Record<DummyBoneName, E>)(t);
      for (const b of DUMMY_BONE_NAMES) if (b !== 'root') push(b, eq(e[b]));
    } else {
      const p = (def.pose as (t: number) => Pose)(t);
      nocks.push([t, p.nock === 0 ? 0 : 1]);
      const s = solvePose(p, def.grip, stats);
      for (const b of BONE_NAMES) if (b !== 'root') push(b, s.q[b]);
      hips.push(s.hipsP.x, s.hipsP.y, s.hipsP.z);
    }
  }
  const tracks: Record<string, string> = {};
  for (const [b, v] of Object.entries(q)) tracks[b] = encodeQ(squash(continuous(v), 4));
  const out: BakedClip = {
    name: def.name, duration: def.duration, fps: def.fps, loop: def.loop, additive: def.additive, fadeInMs: def.fadeInMs,
    ...(def.markers ? { markers: def.markers } : {}),
    tracks,
  };
  if (hips.length) out.hips = encodeF(squash(hips, 3));
  if (stats) out.stats = Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, round4(v)])) as unknown as SolveStats;
  // the nocked arrow: only a clip that hides it somewhere gets the track, as its change points
  if (nocks.some(([, v]) => v === 0)) out.nock = nocks.filter(([, v], i) => i === 0 || v !== nocks[i - 1][1]).map(([t, v]) => [round4(t), v]);
  return out;
}

/** every clip baked, grouped by grip (every grip and the dummy get a file), in `defs` order */
export function bakeAll(defs: readonly ClipDef[]): Record<Grip | 'dummy', BakedFile> {
  const files = Object.fromEntries([...GRIPS, 'dummy'].map((g) => [g, { version: 1, clips: {} }])) as Record<Grip | 'dummy', BakedFile>;
  for (const d of defs) {
    const clips = files[d.grip].clips;
    if (Object.hasOwn(clips, d.name)) throw new Error(`duplicate clip ${d.grip}:${d.name}`);
    clips[d.name] = bakeClip(d);
  }
  return files;
}

/** null when equal, else `<grip>.json is stale: run npm run bake-anim` */
export function checkBaked(existing: string | null, want: string, grip: string): string | null {
  return existing === want ? null : `${grip}.json is stale: run npm run bake-anim`;
}
