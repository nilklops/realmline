// The clip library: the baked JSON files (anim/baked/<grip>.json) decoded into shared
// THREE.AnimationClips, once per grip on first use. Track names are the bone contract:
// <bone>.quaternion, hips.position and, on bow clips that loose an arrow, arrowNock.scale.
import * as THREE from 'three/webgpu';
import type { BakedClip, BakedFile, ClipMarkers } from './bake';
import { keyCount } from './bake';
import type { Grip } from './bones';
import { decodeF, decodeQ } from './codec';
import type { SolveStats } from './solve';

export interface ClipEntry { clip: THREE.AnimationClip; loop: boolean; additive: boolean; fadeInMs: number; duration: number; markers?: ClipMarkers; stats?: SolveStats }

const FILES: Record<string, BakedFile> = Object.fromEntries(
  Object.entries(import.meta.glob<BakedFile>('./baked/*.json', { eager: true, import: 'default' }))
    .map(([path, file]) => [path.slice(path.lastIndexOf('/') + 1, -'.json'.length), file]),
);

/** the key times of a track: [0] for a single key, else the clip's sample grid */
function times(c: BakedClip, keys: number): Float32Array {
  if (keys === 1) return new Float32Array([0]);
  const n = keyCount(c.duration, c.fps);
  if (keys !== n) throw new Error(`clip ${c.name}: ${keys} keys, want ${n}`);
  return Float32Array.from({ length: n }, (_, i) => (i / (n - 1)) * c.duration);
}

function decode(c: BakedClip): ClipEntry {
  const tracks: THREE.KeyframeTrack[] = Object.entries(c.tracks).map(([bone, s]) => {
    const v = decodeQ(s);
    return new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, times(c, v.length / 4), v);
  });
  if (c.hips) {
    const v = decodeF(c.hips);
    tracks.push(new THREE.VectorKeyframeTrack('hips.position', times(c, v.length / 3), v));
  }
  if (c.nock) {
    // discrete: the arrow is either on the string or gone, never half-scaled
    // the change points, held to the clip's end (every multi-key track ends at the duration)
    const keys = c.nock[c.nock.length - 1][0] < c.duration ? [...c.nock, [c.duration, c.nock[c.nock.length - 1][1]] as const] : c.nock;
    const t = Float32Array.from(keys, ([k]) => k), v = Float32Array.from(keys.flatMap(([, s]) => [s, s, s]));
    tracks.push(new THREE.VectorKeyframeTrack('arrowNock.scale', t, v, THREE.InterpolateDiscrete));
  }
  let clip = new THREE.AnimationClip(c.name, c.duration, tracks);
  if (c.additive) clip = THREE.AnimationUtils.makeClipAdditive(clip);
  return {
    clip, loop: c.loop, additive: c.additive, fadeInMs: c.fadeInMs, duration: c.duration,
    ...(c.markers ? { markers: c.markers } : {}), ...(c.stats ? { stats: c.stats } : {}),
  };
}

const decoded = new Map<string, Map<string, ClipEntry>>();
function gripClips(grip: Grip | 'dummy'): Map<string, ClipEntry> {
  let m = decoded.get(grip);
  if (!m) {
    m = new Map(Object.entries(FILES[grip]?.clips ?? {}).map(([name, c]) => [name, decode(c)]));
    decoded.set(grip, m);
  }
  return m;
}

/** throws `no clip <grip>:<name>` */
export function clipEntry(grip: Grip | 'dummy', name: string): ClipEntry {
  const e = overrides.get(`${grip}:${name}`) ?? gripClips(grip).get(name);
  if (!e) throw new Error(`no clip ${grip}:${name}`);
  return e;
}

export function hasClip(grip: Grip | 'dummy', name: string): boolean {
  return overrides.has(`${grip}:${name}`) || gripClips(grip).has(name);
}

export function clipNames(grip: Grip | 'dummy'): string[] {
  return [...new Set([...gripClips(grip).keys(), ...[...overrides.keys()].filter((k) => k.startsWith(`${grip}:`)).map((k) => k.slice(grip.length + 1))])];
}

/** glTF overrides (Task 22): replace a code clip by grip and name; consulted before the baked clips */
const overrides = new Map<string, ClipEntry>();
export function setClipOverride(grip: Grip | 'dummy', name: string, e: ClipEntry): void {
  overrides.set(`${grip}:${name}`, e);
}
export function clearClipOverrides(): void { overrides.clear(); }
