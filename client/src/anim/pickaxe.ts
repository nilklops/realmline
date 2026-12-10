// The mining pickaxe (Task 39 addition): a voxel pick painted at the character grain (2.2 cm), held in
// both hands while a body mines. It lives in the weaponR bone's space: the main hand grips the haft at
// the bone origin, the haft runs up +Y to the iron head, the pick's point faces -Z. The mining clip
// (clips/mine.ts) aims these axes with a Pose's `pick` flag (solve.ts swaps in this item's slot), and
// SkinRig hangs one rigid mesh of it on the hand while the weapon is stowed (all its grains ride one
// bone, so nothing bends).
import * as THREE from 'three/webgpu';
import { VoxGrid } from '../voxcore';
import { arraysGeometry, meshVoxArrays } from '../voxlook';
import { G, type Grip, type V3, weaponFrames } from './bones';
import { GATHER_TOOL } from './gatherkinds';
import { toolShape } from './tools';

/** the item's rest axes in weaponR space: the haft (hand to head) and the point */
export const PICK_AXES: { dir: V3; up: V3 } = { dir: [0, 1, 0], up: [0, 0, -1] };

/** grain rows along the haft (0 = the main hand's grip), the head's rows, and the arms' reach (grains) */
export const PICK = {
  butt: -13, top: 27,
  headLo: 22, headHi: 26,
  point: 14, back: 8,
  /** the off hand sits this far down the haft from the main hand (m): a wrapped grip there */
  offAt: 0.2,
} as const;

const WOOD = [0x8a5a2e, 0x7b4f28, 0x936338];
const WRAP = 0x4a3020;
const IRON = [0x8d969e, 0x9aa3ab, 0x838c94];
const IRON_DARK = 0x5c636b;
const EDGE = 0xd2d9de;

/** grid cell (i, j, k) -> grain-centre in bone space is ORIGIN + (i + 0.5, j + 0.5, k + 0.5)·G */
const X0 = -2, Y0 = PICK.butt, Z0 = -PICK.point - 1;
const SX = 4, SY = PICK.top - PICK.butt + 1, SZ = PICK.point + PICK.back + 2;
export const PICK_ORIGIN: V3 = [X0 * G, Y0 * G, Z0 * G];

const hash = (a: number, b: number, c: number) => {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
};

/**
 * The pick as a grain grid. Haft: 2×2 grains of wood from `butt` to `top`, a leather wrap at each hand.
 * Head: an iron bar across the haft at rows headLo..headHi, the long arm tapering and curving down to a
 * bright point `point` grains forward (-Z), the short arm a flat chisel `back` grains behind.
 */
export function pickaxeGrid(): VoxGrid {
  const g = new VoxGrid(SX, SY, SZ);
  const set = (x: number, y: number, z: number, c: number) => g.set(x - X0, y - Y0, z - Z0, c);
  const offRow = Math.round(-PICK.offAt / G);
  for (let y = PICK.butt; y <= PICK.top; y++)
    for (const x of [-1, 0])
      for (const z of [-1, 0]) {
        const wrap = Math.abs(y) <= 2 || Math.abs(y - offRow) <= 2 || y <= PICK.butt + 1;
        set(x, y, z, wrap ? WRAP : WOOD[Math.floor(hash(x, y >> 1, z) * WOOD.length)]);
      }
  const mid = (PICK.headLo + PICK.headHi) / 2;
  for (let k = -PICK.point; k <= PICK.back; k++) {
    const fwd = k < 0, a = Math.abs(k);
    // the eye round the haft is the full height and a grain wider each side
    const reach = fwd ? PICK.point : PICK.back;
    const u = Math.max(0, (a - 2) / (reach - 2));
    const half = a <= 2 ? (PICK.headHi - PICK.headLo + 1) / 2 + 0.5 : fwd ? Math.max(0.5, 2.5 * (1 - u) + 0.5 * u) : 2;
    // the long arm curves down toward the hands
    const c = mid - (fwd ? 3 * u * u : 0);
    const xs = a <= 2 ? [-2, -1, 0, 1] : [-1, 0];
    for (let y = Math.round(c - half); y <= Math.round(c + half - 1); y++)
      for (const x of xs) {
        const tip = fwd ? a >= PICK.point - 1 : a >= PICK.back;
        const col = tip ? EDGE : a <= 2 ? IRON_DARK : IRON[Math.floor(hash(x, y, k) * IRON.length)];
        set(x, y, k, col);
      }
  }
  return g;
}

/** a grid cell's grain centre in bone space */
const centreOf = (i: number, j: number, k: number): V3 => [PICK_ORIGIN[0] + (i + 0.5) * G, PICK_ORIGIN[1] + (j + 0.5) * G, PICK_ORIGIN[2] + (k + 0.5) * G];

let hullCache: { hull: V3[]; tip: V3 } | null = null;
/** the extreme grain centres (butt, top, point, back, the head's corners) and the point (bone space) */
export function pickaxeShape(): { hull: V3[]; tip: V3 } {
  if (hullCache) return hullCache;
  const g = pickaxeGrid();
  let tip: V3 = [0, 0, Infinity], back: V3 = [0, 0, -Infinity], top: V3 = [0, -Infinity, 0], butt: V3 = [0, Infinity, 0];
  for (let k = 0; k < g.sz; k++)
    for (let j = 0; j < g.sy; j++)
      for (let i = 0; i < g.sx; i++) {
        if (!g.get(i, j, k)) continue;
        const p = centreOf(i, j, k);
        if (p[2] < tip[2] || (p[2] === tip[2] && p[1] < tip[1])) tip = p;
        if (p[2] > back[2]) back = p;
        if (p[1] > top[1]) top = p;
        if (p[1] < butt[1]) butt = p;
      }
  const lo = centreOf(0, PICK.headLo - Y0, 0)[1], hi = centreOf(0, PICK.headHi - Y0, 0)[1];
  const hull: V3[] = [butt, top, tip, back, [0, lo, back[2]], [0, hi, back[2]], [0, lo, -3 * G], [0, hi, -3 * G]];
  hullCache = { hull, tip };
  return hullCache;
}

let geoCache: THREE.BufferGeometry | null = null;
/** the pick's mesh (shared by every rig): flat normals for the body's lit material */
export function pickaxeGeometry(): THREE.BufferGeometry {
  if (geoCache) return geoCache;
  const geo = arraysGeometry(meshVoxArrays(pickaxeGrid(), G, { origin: PICK_ORIGIN, jitter: 0.05 }));
  geo.computeVertexNormals(); // faces share no vertices, so the normals stay flat
  geo.computeBoundingSphere();
  return (geoCache = geo);
}

/** the clips that hold the pickaxe (Pose.pick) with the weapon stowed: their held item is the pick */
export const PICK_CLIPS: ReadonlySet<string> = new Set(['mine']);
/** every clip that stows the weapon for a gathering tool or empty hands (the mine clip too): no arrow is loosed */
export const STOW_CLIPS: ReadonlySet<string> = new Set(Object.keys(GATHER_TOOL));

/**
 * The held items of a grip's clip, as (bone, hull in that bone's space): the pickaxe on weaponR for a
 * PICK_CLIPS clip (the weapon is stowed, its bones scaled to 0), else the grip's weapon frames.
 */
export function heldHulls(grip: Grip, clip: string): { bone: 'weaponR' | 'weaponL'; hull: V3[] }[] {
  // the town's emotes (anim/clips/emotes.ts) stow the held items: the hands are empty
  if (clip.startsWith('emote_')) return [];
  // P2 gathering (clips/gather.ts): the clip's tool on weaponR, or empty hands
  if (clip in GATHER_TOOL && !PICK_CLIPS.has(clip)) {
    const t = GATHER_TOOL[clip];
    return t && t !== 'pick' ? [{ bone: 'weaponR', hull: toolShape(t).hull }] : [];
  }
  return PICK_CLIPS.has(clip) ? [{ bone: 'weaponR', hull: pickaxeShape().hull }] : weaponFrames(grip);
}
