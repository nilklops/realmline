// The bone table: the one place bone names live (they are the glTF name contract, spec 6.1/6.14),
// the rest positions, which grip each style holds, and each held item's geometry in its bone's space.
//
// Runtime import of voxchars.ts is safe: voxchars imports only types from anim/*.
import { ARM_X, CHAR_PAINT_GRAIN, HAND_Y, centre, toRig } from '../voxchars';

export const G = CHAR_PAINT_GRAIN;
export type V3 = [number, number, number];
/** artist position (grains, unshifted) -> model metres (faces -Z, right hand at +X) */
export const art = (x: number, y: number, z = 0): V3 => [-x * G, y * G, -z * G];

export const BONE_NAMES = [
  'root', 'hips', 'spine', 'chest', 'head',
  'upperArmR', 'forearmR', 'handR', 'weaponR', 'arrowNock',
  'upperArmL', 'forearmL', 'handL', 'weaponL', 'prop',
  'skirtR', 'skirtL', 'skirtF', 'skirtB',
  'thighR', 'shinR', 'footR', 'thighL', 'shinL', 'footL',
] as const;
export type BoneName = (typeof BONE_NAMES)[number];
/** name -> index (the skinIndex) */
export const Bone = Object.fromEntries(BONE_NAMES.map((n, i) => [n, i])) as { readonly [K in BoneName]: number };

export const DUMMY_BONE_NAMES = ['root', 'post', 'head', 'armR', 'armL'] as const;
export type DummyBoneName = (typeof DUMMY_BONE_NAMES)[number];

export interface BoneDef { name: string; parent: string | null; at: V3 } // model-space rest, rest rotation identity

const def = (name: BoneName, parent: BoneName | null, at: V3): BoneDef => ({ name, parent, at });

export const INFANTRY_BONES: readonly BoneDef[] = [
  def('root', null, [0, 0, 0]),
  def('hips', 'root', art(0, 32)),
  def('spine', 'hips', art(0, 43)),
  def('chest', 'spine', art(0, 52)),
  def('head', 'chest', art(0, 61)),
  def('upperArmR', 'chest', art(-14, 59.5)),
  def('forearmR', 'upperArmR', art(-14, 48)),
  def('handR', 'forearmR', art(-14, 37.5)),
  def('weaponR', 'handR', art(-14, 37.5)),
  def('arrowNock', 'handR', art(-14, 37.5)),
  def('upperArmL', 'chest', art(14, 59.5)),
  def('forearmL', 'upperArmL', art(14, 48)),
  def('handL', 'forearmL', art(14, 37.5)),
  def('weaponL', 'handL', art(14, 37.5)),
  def('prop', 'chest', art(0, 52)),
  def('skirtR', 'hips', art(-3.5, 31, 0.5)),
  def('skirtL', 'hips', art(3.5, 31, 0.5)),
  def('skirtF', 'hips', art(0, 31, 4)),
  def('skirtB', 'hips', art(0, 31, -4)),
  def('thighR', 'hips', art(-3.5, 30, 0.5)),
  def('shinR', 'thighR', art(-3.5, 15, 0.5)),
  def('footR', 'shinR', art(-3.5, 4, 0.5)),
  def('thighL', 'hips', art(3.5, 30, 0.5)),
  def('shinL', 'thighL', art(3.5, 15, 0.5)),
  def('footL', 'shinL', art(3.5, 4, 0.5)),
];

export const DUMMY_BONES: readonly BoneDef[] = [
  { name: 'root', parent: null, at: [0, 0, 0] },
  { name: 'post', parent: 'root', at: art(0, 3) },
  { name: 'head', parent: 'post', at: art(0, 60) },
  { name: 'armR', parent: 'post', at: art(-14, 56) },
  { name: 'armL', parent: 'post', at: art(14, 56) },
];

// ------------------------------------------------------------------ grips

export type Grip = 'shieldSword' | 'axe' | 'staff' | 'bow' | 'daggers';
export const GRIPS: readonly Grip[] = ['shieldSword', 'axe', 'staff', 'bow', 'daggers'];

export const GRIP_OF_STYLE: Record<'guardian' | 'vanguard' | 'pyromancer' | 'frostbinder' | 'stormcaller' | 'ranger' | 'infiltrator' | 'mender', Grip> = {
  guardian: 'shieldSword',
  vanguard: 'axe',
  pyromancer: 'staff',
  frostbinder: 'staff',
  stormcaller: 'staff',
  ranger: 'bow',
  infiltrator: 'daggers',
  mender: 'staff',
};

/** unknown or missing style (the plain model) -> shieldSword */
export function gripOf(style: string | undefined): Grip {
  return style !== undefined && Object.hasOwn(GRIP_OF_STYLE, style) ? GRIP_OF_STYLE[style as keyof typeof GRIP_OF_STYLE] : 'shieldSword';
}

// ------------------------------------------------------------------ weapon frames

/**
 * A held item's geometry in its bone's space (weaponR, or weaponL for the shield, bow and off dagger).
 * hull: the item's extreme points (Task 3 checks every painted grain lies within 1 grain of their
 * oriented box). blade: the striking edge sampled along the item (trail and hit-contact sources).
 * trail: [hilt side, tip]. dir/up: unit rest axes, square to each other.
 */
export interface WeaponFrame { bone: 'weaponR' | 'weaponL'; hull: V3[]; blade: V3[]; trail: [V3, V3]; dir: V3; up: V3 }

const REST: Record<'weaponR' | 'weaponL', V3> = {
  weaponR: art(-14, 37.5),
  weaponL: art(14, 37.5),
};

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** a painter's artist-space vector turned through toRig (x and z negated), unit */
const rigDir = (v: V3): V3 => norm([-v[0], v[1], -v[2]]);
/** up made square to dir */
const squareUp = (dir: V3, up: V3): V3 => {
  const k = dot(up, dir);
  return norm([up[0] - k * dir[0], up[1] - k * dir[1], up[2] - k * dir[2]]);
};

/**
 * Builds a frame from artist-space points. `at(p)` turns an artist grain-centre point into the bone's
 * space: toRig(p) minus the bone's rest position.
 */
function frame(bone: 'weaponR' | 'weaponL', dir: V3, up: V3, hull: V3[], blade: V3[], trail: [V3, V3]): WeaponFrame {
  const d = rigDir(dir);
  return { bone, hull, blade, trail, dir: d, up: squareUp(d, rigDir(up)) };
}

/** artist grain-centre point -> bone space */
const inBone = (bone: 'weaponR' | 'weaponL', p: V3): V3 => sub(toRig(p), REST[bone]);
/** a bone-space point moved by an artist-space offset (grains) */
const nudge = (p: V3, dx: number, dy: number, dz: number): V3 => [p[0] - dx * G, p[1] + dy * G, p[2] - dz * G];

/** artist grain index -> its grain centre -> bone space */
const grain = (bone: 'weaponR' | 'weaponL', x: number, y: number, z: number): V3 => inBone(bone, centre(x, y, z));

/** the axe's geometry in the weapon bone's space (offsets from the hand), same numbers as paintVanguard */
function axeFrame(): WeaponFrame {
  // haft direction d, blade outward o square to it
  const dl = Math.hypot(0.25, 0.45, 0.86);
  const d: V3 = [-0.25 / dl, -0.45 / dl, 0.86 / dl];
  const od = -d[0];
  const ol = Math.hypot(-1 + od * d[0], od * d[1], od * d[2]);
  const o: V3 = [(-1 + od * d[0]) / ol, (od * d[1]) / ol, (od * d[2]) / ol];
  /** a point t grains along the haft from the hand and k grains outward, in Rig metres */
  const p = (t: number, k: number): V3 => [-(d[0] * t + o[0] * k) * G, (d[1] * t + o[1] * k) * G, -(d[2] * t + o[2] * k) * G];
  const dir = rigDir(d);
  return {
    bone: 'weaponR',
    // the extreme points: pommel, top, spike, beard, blade corners and edge
    hull: [p(-14, 0), p(36, 0), p(25, -6), p(9, 10), p(41, 16), p(9, 19), p(41, 19), p(25, 19), p(17, 19), p(33, 19), p(21, 2), p(29, 2),
      // the blade is painted two rows deep (y, y + 1) and the haft three grains square: their far faces
      ...[p(-14, 0), p(36, 0), p(25, -6), p(41, 16), p(9, 19), p(41, 19)].map((q) => nudge(q, 0, 1, 0)),
      ...[p(-14, 0), p(36, 0)].flatMap((q) => [nudge(q, 0, -1, 0), nudge(q, 1, 0, 0), nudge(q, -1, 0, 0)])],
    blade: [p(9, 19), p(17, 19), p(25, 19), p(33, 19), p(41, 19)],
    trail: [p(25, 8), p(25, 18)],
    dir,
    // the painter's o is not exactly square to d (it adds the haft component instead of removing it): square it here
    up: squareUp(dir, rigDir(o)),
  };
}

function swordFrame(): WeaponFrame {
  const hx = -ARM_X, dy = -0.45, dz = 0.89;
  // a point t grains along the blade from the hand, k grains across it (artist x)
  const s = (t: number, k = 0) => grain('weaponR', hx + k, HAND_Y + t * dy, t * dz);
  return frame('weaponR', [0, dy, dz], [-1, 0, 0],
    [s(-6), s(30), s(4.5, -5), s(4.5, 5), s(6, -2), s(6, 2), s(26, -2), s(26, 2),
      // the blade and pommel are painted two rows deep (y, y + 1): their top rows and the tip
      nudge(s(30), 0, 1, 1), nudge(s(6), 0, 1, 0), nudge(s(-6), 0, 1, -1)],
    [s(6), s(14), s(22), s(30)],
    [s(6), s(30)]);
}

function shieldFrame(): WeaponFrame {
  const g = (x: number, y: number, z: number) => grain('weaponL', x, y, z);
  const corners = [g(9, 20, 12), g(33, 20, 12), g(9, 62, 12), g(33, 62, 12)];
  return frame('weaponL', [0, 1, 0], [0, 0, 1],
    [...corners, g(21, 45, 14)],
    corners,
    [g(21, 41.5, 12), g(21, 62, 12)]);
}

function staffFrame(): WeaponFrame {
  // centre line x -14, z -0.5 at the listed rows; the glow centre is already in grain-centre units
  const line = [0, 20, 40, 60, 80, 97].map((y) => grain('weaponR', -14, y, -1));
  const glow = inBone('weaponR', [-14, 109, -0.5]); // stormcaller's: the highest glow
  // the widest painted heads: the stormcaller's fork (x -14 ± 6, up to y 117), the pyromancer's
  // prongs (z -1 ± 5 round y 104)
  const crown = [grain('weaponR', -20, 112, -1), grain('weaponR', -8, 112, -1), grain('weaponR', -14, 104, -6), grain('weaponR', -14, 104, 4), grain('weaponR', -14, 117, -1)];
  return frame('weaponR', [0, 1, 0], [0, 0, 1],
    [...line, glow, ...crown],
    [line[5], glow],
    [inBone('weaponR', [-14, 95, -0.5]), glow]);
}

function bowFrame(): WeaponFrame {
  const g = (x: number, y: number) => inBone('weaponL', [x, y, 0]);
  const gripP = g(14, 37.5), top = g(22, 68);
  return frame('weaponL', [0, 1, 0], [1, 0, 0],
    // the limbs are painted up to 3 grains deep (z -1..1): grain centres z -0.5 to 1.5
    [g(14 + 8, 6), top, gripP, g(22, 37.5), inBone('weaponL', [14, 37.5, -0.5]), inBone('weaponL', [14, 37.5, 1.5])],
    [gripP, top, g(22, 6)],
    [gripP, top]);
}

function daggerFrame(bone: 'weaponR' | 'weaponL', hx: number, d: V3, up: V3, broad: 'x' | 'y'): WeaponFrame {
  const s = (t: number, k = 0) => grain(bone, hx + (broad === 'x' ? k : 0) + t * d[0], HAND_Y + (broad === 'y' ? k : 0) + t * d[1], t * d[2]);
  return frame(bone, d, up,
    // the pommel is a 2×2 box from its rounded point up and out (+x, +y)
    [s(-4), s(21), s(3.5, -1), s(3.5, 1), nudge(s(-4), 1, 1, 0)],
    [s(4), s(12), s(21)],
    [s(4), s(21)]);
}

const FRAMES: Record<Grip, () => WeaponFrame[]> = {
  shieldSword: () => [swordFrame(), shieldFrame()],
  axe: () => [axeFrame()],
  staff: () => [staffFrame()],
  bow: () => [bowFrame()],
  daggers: () => [
    daggerFrame('weaponR', -ARM_X, [-0.45, -0.35, 0.82], [0, 1, 0], 'y'),
    daggerFrame('weaponL', ARM_X, [0.35, -0.9, -0.25], [1, 0, 0], 'x'),
  ],
};

const cache = new Map<Grip, WeaponFrame[]>();
/** shieldSword: [sword, shield]; axe: [axe]; staff: [staff]; bow: [bow]; daggers: [right, left]. Built once per grip. */
export function weaponFrames(grip: Grip): WeaponFrame[] {
  let f = cache.get(grip);
  if (!f) cache.set(grip, (f = FRAMES[grip]()));
  return f;
}
