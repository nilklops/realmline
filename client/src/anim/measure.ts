// The animation failure criteria as numbers (tests only; nothing in the game imports this):
// foot slide, seam gaps, weapons in the body and skin weights, measured over the whole clip library and every
// skinned model. measure.test.ts asserts the limits (MEASURE_OUT=<dir>: also writes measures.json there).
import * as THREE from 'three/webgpu';
import { STYLES } from '../voxchars';
import { ANKLE_Y } from './author';
import { BONE_NAMES, DUMMY_BONES, DUMMY_BONE_NAMES, G, GRIPS, INFANTRY_BONES, type Grip } from './bones';
import { WALK_CYCLE_M, WALK_T } from './clips/locomotion';
import { clipEntry, clipNames } from './library';
import { boneGrains, skinModel } from './skin';
import { GATHER_TOOL } from './gatherkinds';
import { heldHulls } from './pickaxe';
import { bodyVols, volGap } from './solve';
import { sampleClip } from './testkit';

type Sample = ReturnType<typeof sampleClip>;

const LOCO = ['walk', 'walk_back', 'strafe_L', 'strafe_R'] as const;
/** the root's direction of travel (x, z) per locomotion clip */
const DIR: Record<(typeof LOCO)[number], [number, number]> = { walk: [0, -1], walk_back: [0, 1], strafe_L: [-1, 0], strafe_R: [1, 0] };
/** the styles that hold each grip (the seam check runs on each style's own grains) */
const STYLES_OF: Record<Grip, string[]> = { shieldSword: ['guardian'], axe: ['vanguard'], staff: ['pyromancer', 'frostbinder', 'stormcaller', 'mender'], bow: ['ranger'], daggers: ['infiltrator'] };
/** 10 evenly spaced times over a clip, both ends included */
const times = (d: number) => Array.from({ length: 10 }, (_, k) => (k / 9) * d);
/** a weapon hull point may graze a body volume by this much (m), as the bake allows */
const WEAPON_TOLERANCE_M = 0.002;
/** a foot counts as planted while its ankle is this close to the ankle's rest height (m) */
const PLANT_EPS_M = 0.01;
/** steps over one second of travel in the foot-slide check */
const SLIDE_STEPS = 120;

/** sampleClip, cached: the seam and weapon checks read the same (grip, clip, t) poses */
const sampleCache = new Map<string, Sample>();
function sample(grip: Grip | 'dummy', name: string, t: number): Sample {
  const k = `${grip}|${name}|${t}`;
  let s = sampleCache.get(k);
  if (!s) sampleCache.set(k, (s = sampleClip(grip, name, t)));
  return s;
}

/**
 * The fastest a planted foot moves in the world (m/s) over one second of walk, walk_back, strafe_L and
 * strafe_R at `mps`, the clip advanced by distance (WALK_CYCLE_M per WALK_T of clip) as the driver does.
 * A foot is planted while its ankle is at most 1 cm above ANKLE_Y in two successive steps.
 */
export function footSlideMax(grip: Grip, mps: number): number {
  let worst = 0;
  const root = new THREE.Vector3();
  for (const name of LOCO) {
    let prevR: THREE.Vector3 | null = null, prevL: THREE.Vector3 | null = null;
    for (let i = 0; i <= SLIDE_STEPS; i++) {
      const t = i / SLIDE_STEPS, d = mps * t, ct = ((d / WALK_CYCLE_M) % 1) * WALK_T;
      const s = sampleClip(grip, name, ct);
      root.set(DIR[name][0] * d, 0, DIR[name][1] * d);
      const R = s.footR.p.clone().add(root), L = s.footL.p.clone().add(root);
      for (const [cur, prev] of [[R, prevR], [L, prevL]] as const)
        if (prev && cur.y <= ANKLE_Y + PLANT_EPS_M && prev.y <= ANKLE_Y + PLANT_EPS_M) worst = Math.max(worst, cur.distanceTo(prev) * SLIDE_STEPS);
      prevR = R;
      prevL = L;
    }
  }
  return worst;
}

const WEAPON_BONES = new Set(['weaponR', 'weaponL', 'arrowNock']);

const NEIGHBOURS: readonly [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const gridKey = (x: number, y: number, z: number) => `${Math.round(x / G)},${Math.round(y / G)},${Math.round(z / G)}`;

interface Seam { child: string; parent: string; childAt: THREE.Vector3; parentAt: THREE.Vector3; kid: Float64Array; par: Float64Array }

/** per joint (parent–child, plan D2): the seam grains of each side, the grains whose 6-neighbour at rest is a grain of the other bone */
function seams(style: string | undefined, dummy: boolean): Seam[] {
  const defs = dummy ? DUMMY_BONES : INFANTRY_BONES, grains = boneGrains(style, 0, dummy);
  const by = new Map<number, [number, number, number][]>();
  for (const g of grains) (by.get(g.bone) ?? by.set(g.bone, []).get(g.bone)!).push(g.p);
  const facing = (pts: [number, number, number][], other: Set<string>) =>
    pts.filter(([x, y, z]) => NEIGHBOURS.some(([a, b, c]) => other.has(gridKey(x + a * G, y + b * G, z + c * G))));
  const out: Seam[] = [];
  defs.forEach((d, ci) => {
    if (!d.parent || d.name === 'arrowNock') return;
    const pi = defs.findIndex((x) => x.name === d.parent);
    const kid = by.get(ci) ?? [], par = by.get(pi) ?? [];
    const seamK = facing(kid, new Set(par.map((p) => gridKey(...p))));
    if (!seamK.length) return;
    const seamP = facing(par, new Set(kid.map((p) => gridKey(...p))));
    // the rounding of half-grain centres can find the seam from one side only (the dummy's root-post)
    if (!seamP.length) return;
    out.push({ child: d.name, parent: d.parent, childAt: new THREE.Vector3(...d.at), parentAt: new THREE.Vector3(...defs[pi].at), kid: new Float64Array(seamK.flat()), par: new Float64Array(seamP.flat()) });
  });
  return out;
}

/** model-space rest points (xyz triples) posed by a bone: (p − at) rotated by q, plus the bone's position */
function pose(src: Float64Array, at: THREE.Vector3, b: { p: THREE.Vector3; q: THREE.Quaternion }): Float64Array {
  const out = new Float64Array(src.length), v = new THREE.Vector3();
  for (let i = 0; i < src.length; i += 3) {
    v.set(src[i] - at.x, src[i + 1] - at.y, src[i + 2] - at.z).applyQuaternion(b.q).add(b.p);
    out[i] = v.x; out[i + 1] = v.y; out[i + 2] = v.z;
  }
  return out;
}

/**
 * Plan D2: over every joint of every style (and the dummy) and 10 frames of every clip of its grip, the
 * closest (child seam grain, parent seam grain) centre distance minus G, in metres; the maximum. 0 or less
 * means every joint still has two touching grains across its seam; the §2 limit is one grain (G).
 */
export function seamGapMax(): number {
  let worst = -Infinity;
  const check = (grip: Grip | 'dummy', style: string | undefined, dummy: boolean) => {
    const js = seams(style, dummy);
    for (const name of clipNames(grip))
      for (const t of times(clipEntry(grip, name).duration)) {
        const s = sample(grip, name, t);
        for (const j of js) {
          // P2: a gather clip stows the weapon (its bones scaled to 0; the tool is a separate mesh): no weapon seam shows
          if (name in GATHER_TOOL && WEAPON_BONES.has(j.child)) continue;
          const a = pose(j.kid, j.childAt, s[j.child]), b = pose(j.par, j.parentAt, s[j.parent]);
          let best = Infinity;
          for (let i = 0; i < a.length; i += 3)
            for (let k = 0; k < b.length; k += 3) {
              const dx = a[i] - b[k], dy = a[i + 1] - b[k + 1], dz = a[i + 2] - b[k + 2], d2 = dx * dx + dy * dy + dz * dz;
              if (d2 < best) best = d2;
            }
          worst = Math.max(worst, Math.sqrt(best) - G);
        }
      }
  };
  for (const grip of GRIPS) for (const style of STYLES_OF[grip]) check(grip, style, false);
  check('dummy', undefined, true);
  return worst;
}

/**
 * Weapons in the body: over every clip of every grip and 10 frames of each, the weapon hull points (decoded
 * from the clip, in weapon bone space) more than 2 mm inside the head, hips/skirt or thigh volumes, plus one
 * for each clip whose bake stats already report a negative head or body gap. Must be 0.
 */
export function weaponInBodyCount(): number {
  let n = 0;
  const w = new THREE.Vector3();
  for (const grip of GRIPS)
    for (const name of clipNames(grip)) {
      const e = clipEntry(grip, name), st = e.stats;
      if (st && (st.headGap < 0 || st.bodyGap < 0)) n++;
      for (const t of times(e.duration)) {
        const s = sample(grip, name, t);
        const vols = bodyVols((b) => s[b].p, (b) => s[b].q);
        for (const f of heldHulls(grip, name))
          for (const h of f.hull) {
            w.set(...h).applyQuaternion(s[f.bone].q).add(s[f.bone].p);
            for (const v of vols) if (volGap(w, v) < -WEAPON_TOLERANCE_M) n++;
          }
      }
    }
  return n;
}

/**
 * Bent grains: the vertices of every skinned model (each style and the unstyled body, both teams, fine and
 * coarse, and the dummy) that are not weighted 1 to exactly one bone of the model, i.e. skinWeight is not
 * (1, 0, 0, 0) or skinIndex is not (bone in range, 0, 0, 0). Must be 0.
 */
export function skinWeightViolations(): number {
  const kinds: [string | undefined, boolean][] = [...STYLES.map((s): [string, boolean] => [s, false]), [undefined, false], [undefined, true]];
  let n = 0;
  for (const [style, dummy] of kinds)
    for (const team of [0, 1])
      for (const coarse of [false, true]) {
        const g = skinModel(style, team, dummy, coarse).geometry;
        const si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight');
        const nb = dummy ? DUMMY_BONE_NAMES.length : BONE_NAMES.length;
        for (let i = 0; i < si.count; i++) {
          const oneBone = si.getX(i) >= 0 && si.getX(i) < nb && si.getY(i) === 0 && si.getZ(i) === 0 && si.getW(i) === 0;
          const fullWeight = sw.getX(i) === 1 && sw.getY(i) === 0 && sw.getZ(i) === 0 && sw.getW(i) === 0;
          if (!oneBone || !fullWeight) n++;
        }
      }
  return n;
}
