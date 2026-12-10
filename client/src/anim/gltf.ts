// glTF clip override (Task 22): a <grip>/<name>.glb file replaces the code clip of that name.
// Markers, loop, additive and fadeInMs travel in the animation's extras (clip.userData).
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ClipMarkers } from './bake';
import { BONE_NAMES, DUMMY_BONE_NAMES, GRIPS, type Grip } from './bones';
import { clipEntry, hasClip, setClipOverride, type ClipEntry } from './library';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** extras {windEnd, contact, followEnd, trail?, impact?} → markers; undefined unless every field has the right type and order */
export function markersFromExtras(x: unknown): ClipMarkers | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  if (!num(o.windEnd) || !num(o.followEnd) || !Array.isArray(o.contact) || o.contact.length === 0 || !o.contact.every(num)) return undefined;
  const contact = o.contact as number[];
  if (!(o.windEnd <= contact[0]) || !contact.every((c, i) => i === 0 || c >= contact[i - 1]) || !(contact[contact.length - 1] <= o.followEnd)) return undefined;
  const m: ClipMarkers = { windEnd: o.windEnd, contact: [...contact], followEnd: o.followEnd };
  if (o.trail !== undefined) {
    if (!Array.isArray(o.trail) || o.trail.length !== 2 || !o.trail.every(num) || o.trail[0] > o.trail[1]) return undefined;
    m.trail = [o.trail[0], o.trail[1]];
  }
  if (o.impact !== undefined) {
    if (!num(o.impact)) return undefined;
    m.impact = o.impact;
  }
  return m;
}

export async function parseGlbClips(buf: ArrayBuffer): Promise<THREE.AnimationClip[]> {
  const gltf = await new GLTFLoader().parseAsync(buf, '');
  return gltf.animations;
}

/** keeps only <bone>.quaternion, hips.position, arrowNock.scale tracks of known bones; loop/additive/fadeInMs from extras, else the code clip's;
 *  throws `glTF clip <grip>/<name>: …` when markers are missing but the code clip has them, or when no known-bone track remains */
export function overrideEntry(clip: THREE.AnimationClip, grip: Grip | 'dummy', name: string): ClipEntry {
  const fail = (why: string) => new Error(`glTF clip ${grip}/${name}: ${why}`);
  const known: readonly string[] = grip === 'dummy' ? DUMMY_BONE_NAMES : BONE_NAMES;
  const tracks = clip.tracks.filter((t) => {
    const i = t.name.lastIndexOf('.');
    const bone = t.name.slice(0, i), prop = t.name.slice(i + 1);
    return known.includes(bone) && (prop === 'quaternion' || (bone === 'hips' && prop === 'position') || (bone === 'arrowNock' && prop === 'scale'));
  });
  if (tracks.length === 0) throw fail('no track of a known bone');
  const code = hasClip(grip, name) ? clipEntry(grip, name) : undefined;
  const x = clip.userData as Record<string, unknown> | undefined;
  const markers = markersFromExtras(x);
  if (code?.markers && !markers) throw fail('markers missing or malformed in extras');
  const loop = typeof x?.loop === 'boolean' ? x.loop : code?.loop ?? false;
  const additive = typeof x?.additive === 'boolean' ? x.additive : code?.additive ?? false;
  const fadeInMs = num(x?.fadeInMs) ? x.fadeInMs : code?.fadeInMs ?? 0;
  const duration = clip.duration > 0 ? clip.duration : Math.max(...tracks.map((t) => t.times[t.times.length - 1]));
  let out = new THREE.AnimationClip(name, duration, tracks);
  if (additive) out = THREE.AnimationUtils.makeClipAdditive(out);
  return { clip: out, loop, additive, fadeInMs, duration, ...(markers ? { markers } : {}) };
}

const defaultFiles = (): Record<string, () => Promise<string>> =>
  import.meta.glob<string>('./clips/**/*.glb', { query: '?url', import: 'default' });
const defaultFetch = async (url: string): Promise<ArrayBuffer> => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.arrayBuffer();
};

/** each path ./clips/<grip>/<name>.glb; a failing file is skipped with console.warn; returns the applied '<grip>/<name>' list */
export async function loadGltfOverrides(
  files: Record<string, () => Promise<string>> = defaultFiles(),
  fetchBuf: (url: string) => Promise<ArrayBuffer> = defaultFetch,
): Promise<string[]> {
  const applied: string[] = [];
  for (const [path, url] of Object.entries(files)) {
    const m = /\.\/clips\/([^/]+)\/([^/]+)\.glb$/.exec(path);
    try {
      if (!m) throw new Error('path is not ./clips/<grip>/<name>.glb');
      const grip = m[1] as Grip | 'dummy', name = m[2];
      if (grip !== 'dummy' && !GRIPS.includes(grip)) throw new Error(`unknown grip ${grip}`);
      const clips = await parseGlbClips(await fetchBuf(await url()));
      const clip = clips.find((c) => c.name === name) ?? clips[0];
      if (!clip) throw new Error('no animation');
      setClipOverride(grip, name, overrideEntry(clip, grip, name));
      applied.push(`${grip}/${name}`);
    } catch (e) {
      console.warn(`glTF override ${path} skipped`, e);
    }
  }
  return applied;
}
