// The clip authoring kit (spec 6.15): pose types, key blending, easings and each grip's carry stance.
// A clip is a function of time that returns a Pose; bake.ts samples it, solve.ts turns it into bone
// rotations. Model space: faces -Z, right hand (main weapon) at +X, ground at y 0.
import * as THREE from 'three/webgpu';
import { type Grip, INFANTRY_BONES, type V3 } from './bones';
import { chestFrame } from './solve';

/** Euler YXZ, bone-local (rest = identity) */
export type E = [number, number, number];
/**
 * an ankle target in model space; pitch + = toe up, yaw + = toe turned left. knee: the model-space yaw
 * the knee points to (a spin on the spot); left out, the knee follows the hips turned by 0.7·yaw.
 */
export interface Foot { p: V3; pitch: number; yaw: number; knee?: number }
/**
 * A hand target, the held item's axis (`dir`, the WeaponFrame's dir) and `up` (made square to dir), and
 * where the elbow points. All in the chest frame, written in rest-model coordinates, so a hold rides
 * on the torso's twist and lean.
 */
export interface Hold {
  p: V3; dir: V3; up: V3; pole: V3;
  /** the item fixed on the forearm at this bone-local rotation (x, y, z, w), after every IK correction; dir/up are then unused */
  rigid?: [number, number, number, number];
}
export interface Pose {
  /** offset of the hips from rest */
  hipsPos: V3;
  hips: E; spine: E; chest: E; head: E;
  footR: Foot; footL: Foot;
  /** right hand + weaponR (the bow: the nocked arrow, arrowNock) */
  main: Hold;
  /** left hand + weaponL by IK; null -> the Euler arm below */
  off: Hold | null;
  upperArmL: E; forearmL: E; handL: E;
  /** left hand on the main haft (axe, two-hand staff): metres down the haft from the main hand, blend */
  offOnMain: { at: number; w: number } | null;
  /** lowest main-item point above the ground (m); 0..1 pull onto it (the slam) */
  minY: number; snap: number;
  /** bow: arrowNock scale (0 hides the nocked arrow); baked from Task 16 */
  nock: 0 | 1;
  /** share of the thigh swing the skirt panels follow */
  skirt: number;
  /**
   * rad every skirt or robe panel is swung at least: the front forward, the back back, each side panel
   * the way its thigh swings; a long robe spread round a kneel; left out = 0
   */
  flare?: number;
  /**
   * 1: the hands hold the mining pickaxe (pickaxe.ts) instead of the grip's weapon: `main` aims the
   * pick's axes (dir: up the haft to the head, up: the point) and solve.ts checks the pick's hull
   */
  pick?: 1;
  /** P2 gathering: the hands hold this tool (anim/tools.ts) in the pickaxe's convention instead of the weapon */
  tool?: import('./tools').ToolId;
  /**
   * 1: both hands empty (the town's emotes, anim/clips/emotes.ts): the held items are stowed (the game
   * scales their bones to 0), `main` and `off` are only hand targets (the item bones keep their rest
   * turn; the bare hands follow the forearms) and nothing checks an item hull
   */
  stow?: 1;
}
export type PP = Partial<Omit<Pose, 'main' | 'off'>> & { main?: Partial<Hold>; off?: Partial<Hold> | null };

/** INFANTRY_BONES footR.at[1] = 0.088: the ankle height of a flat foot */
export const ANKLE_Y = INFANTRY_BONES.find((b) => b.name === 'footR')!.at[1];

// ------------------------------------------------------------------ blending

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const smooth = (x: number): number => {
  x = clamp01(x);
  return x * x * (3 - 2 * x);
};
export const easeOut = (x: number): number => 1 - (1 - clamp01(x)) ** 3;
export const easeIn = (x: number): number => clamp01(x) ** 2.2;
export const lin = (x: number): number => clamp01(x);

/** lerps every number, array and nested object of two values; null on either side switches at k = 0.5 */
export function mix<T>(a: T, b: T | undefined, k: number): T {
  if (b === undefined) return a;
  if (a === null || b === null) return k < 0.5 ? a : b;
  if (typeof a === 'number') return (a + ((b as number) - a) * k) as T;
  if (Array.isArray(a)) return a.map((v, i) => mix(v, (b as unknown[])[i], k)) as T;
  if (typeof a !== 'object') return k < 0.5 ? a : b;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(a as object)) out[key] = mix((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], k);
  return out as T;
}

/** keyed poses; a key's easing (default smooth) shapes the segment that ends at it */
export function keyed(keys: [number, Pose, ((x: number) => number)?][]): (t: number) => Pose {
  return (t) => {
    if (t <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      const [t1, p1, e] = keys[i];
      const [t0, p0] = keys[i - 1];
      if (t <= t1) return mix(p0, p1, (e ?? smooth)((t - t0) / (t1 - t0)));
    }
    return keys[keys.length - 1][1];
  };
}

export function foot(x: number, z: number, pitch = 0, y = ANKLE_Y, yaw = 0): Foot {
  return { p: [x, y, z], pitch, yaw };
}

/** unit vector */
export function n3(x: number, y: number, z: number): V3 {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

/** a pose from a base with some fields replaced (the holds merged field by field) */
export function P(base: Pose, o: PP): Pose {
  const off = o.off === undefined ? base.off : o.off === null ? null : ({ ...base.off, ...o.off } as Hold);
  return { ...base, ...o, main: { ...base.main, ...(o.main ?? {}) }, off } as Pose;
}

const REST_CHEST = new THREE.Vector3(...INFANTRY_BONES.find((b) => b.name === 'chest')!.at);
/** a hold given in model space -> the chest frame of pose `p` */
function inChest(p: Pose, h: Partial<Hold>): Partial<Hold> {
  const { chestQ, chestP } = chestFrame(p);
  const iq = chestQ.clone().invert();
  const out: Partial<Hold> = {};
  if (h.p) out.p = new THREE.Vector3(...h.p).sub(chestP).applyQuaternion(iq).add(REST_CHEST).toArray() as V3;
  for (const k of ['dir', 'up', 'pole'] as const) if (h[k]) out[k] = new THREE.Vector3(...h[k]!).normalize().applyQuaternion(iq).toArray() as V3;
  return out;
}

/**
 * A pose from a base with some fields replaced, its main hold (and optionally its off hold) given in
 * MODEL space and stored in the chest frame of the new pose, so keys still blend in the chest frame
 * and ride on the torso between keys.
 */
export function PM(base: Pose, o: PP, main: Partial<Hold>, off?: Partial<Hold>): Pose {
  const p = P(base, o);
  return P(p, off ? { main: inChest(p, main), off: inChest(p, off) } : { main: inChest(p, main) });
}

// ------------------------------------------------------------------ carry stances
// Shoulders at y 1.31, x ±0.31; hands at rest y 0.83; hips y 0.70.

/** the shared body of the ready stance: shoulder-width, toes out, weight a little low */
const BODY: Pose = {
  hipsPos: [0, -0.045, 0.01],
  hips: [0, 0.1, 0],
  spine: [-0.04, -0.04, 0],
  chest: [-0.03, -0.06, 0],
  head: [0.07, 0, 0],
  footR: foot(0.16, 0.06, 0, ANKLE_Y, -0.17),
  footL: foot(-0.16, -0.06, 0, ANKLE_Y, 0.17),
  main: { p: [0.31, 0.83, 0], dir: [0, 1, 0], up: [0, 0, -1], pole: [1, 0, 0] },
  off: null,
  upperArmL: [0.1, 0, -0.12],
  forearmL: [0.35, 0, 0],
  handL: [0, 0, 0],
  offOnMain: null,
  minY: 0.1,
  snap: 0,
  nock: 1,
  skirt: 0.55,
};

export const READY: Record<Grip, Pose> = {
  // sword low and forward, edge down; the shield on the left forearm at the front-left
  shieldSword: PM(BODY, {}, {
    p: [0.25, 0.93, -0.25],
    dir: n3(-0.12, -0.22, -1),
    up: n3(0.05, 1, 0),
    pole: n3(0.6, -0.75, 0.3),
  }, {
    p: [-0.2, 0.96, -0.24],
    dir: n3(0.05, 1, 0.1),
    up: n3(-0.3, 0, -1),
    pole: n3(-0.7, -0.6, 0.4),
  }),
  // the axe two-handed in front of the right shoulder, the haft ~17° off vertical, ~8 cm clear of the face
  axe: PM(P(BODY, { offOnMain: { at: 0.21, w: 1 }, upperArmL: [0.4, 0, -0.25], forearmL: [0.9, 0, 0] }), {}, {
    p: [0.04, 1.24, -0.33],
    dir: n3(0.27, 0.94, -0.1),
    up: n3(0.35, -0.1, -1),
    pole: n3(0.7, -0.6, 0.3),
  }),
  // the staff upright in the right hand, out at x ≈ 0.36, clear of the head
  staff: PM(P(BODY, { minY: 0.05 }), {}, {
    p: [0.36, 0.95, -0.12],
    dir: [0, 1, 0],
    up: n3(0, 0, -1),
    pole: n3(0.7, -0.6, 0.35),
  }),
  // the bow upright in the left hand, an arrow loosely in the right, point down and forward
  bow: PM(BODY, {}, {
    p: [0.3, 0.86, -0.1],
    dir: n3(0, -0.6, -0.8),
    up: [1, 0, 0],
    pole: n3(0.6, -0.6, 0.5),
  }, {
    p: [-0.3, 0.9, -0.16],
    dir: n3(-0.04, 1, -0.1),
    up: n3(-1, 0, -0.15),
    pole: n3(-0.7, -0.6, 0.35),
  }),
  // both blades low: the right forward, the left reversed along the forearm
  daggers: PM(BODY, {}, {
    p: [0.29, 0.86, -0.22],
    dir: n3(0.15, -0.25, -1),
    up: n3(0, 1, -0.2),
    pole: n3(0.6, -0.7, 0.35),
  }, {
    p: [-0.28, 0.86, -0.18],
    dir: n3(-0.3, -1, -0.15),
    up: n3(-1, 0.2, 0),
    pole: n3(-0.6, -0.7, 0.35),
  }),
};
