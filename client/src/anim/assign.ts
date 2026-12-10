// Grain -> bone (spec 6.2): a painted grain's mark first, then the row rules, which every grain
// matches (so nothing falls through to a last-resort bone). The row and skirt/robe rules live in
// voxchars.ts beside the painters that use them as marks; this module is their public face.
import { type PartMark, armRows, dummyRows, offRows, robeBone, skirtBone, torsoRows } from '../voxchars';
import { BONE_NAMES, type BoneName, DUMMY_BONE_NAMES, type DummyBoneName } from './bones';

export { robeBone, skirtBone };

/** which painted canvas a grain is on */
export type CanvasPart = 'torso' | 'arm' | 'off' | 'staff';

const INFANTRY = new Set<string>(BONE_NAMES);
const DUMMY = new Set<string>(DUMMY_BONE_NAMES);

/**
 * Spec 6.2 row fallback. torso: y≤3 foot, ≤14 shin, ≤19 thigh (R if x<0), ≤43 hips, ≤51 spine,
 * else chest; arm/off: y≥48 upperArm, ≥41 forearm, else hand (R for 'arm', L for 'off'); staff: weaponR.
 */
export function rowBone(part: CanvasPart, x: number, y: number, z: number): BoneName {
  switch (part) {
    case 'torso': return torsoRows(x, y, z);
    case 'arm': return armRows(x, y, z);
    case 'off': return offRows(x, y, z);
    case 'staff': return 'weaponR';
  }
}

/** an infantry grain's bone: its mark when that is an infantry bone, else the row fallback */
export function boneOf(part: CanvasPart, x: number, y: number, z: number, mark: PartMark | undefined): { bone: BoneName; marked: boolean } {
  return mark !== undefined && INFANTRY.has(mark) ? { bone: mark as BoneName, marked: true } : { bone: rowBone(part, x, y, z), marked: false };
}

/**
 * A dummy grain's bone: its mark when that is a dummy bone, else arm -> armR, off -> armL;
 * torso y≤2 -> root, y≥60 and |x|≤9 -> head, else post.
 */
export function dummyBoneOf(part: CanvasPart, x: number, y: number, mark: PartMark | undefined): { bone: DummyBoneName; marked: boolean } {
  if (mark !== undefined && DUMMY.has(mark)) return { bone: mark as DummyBoneName, marked: true };
  let bone: DummyBoneName;
  if (part === 'arm') bone = 'armR';
  else if (part === 'off') bone = 'armL';
  else if (y >= 60 && Math.abs(x) <= 9) bone = 'head';
  else bone = dummyRows(x, y, 0);
  return { bone, marked: false };
}

/** a coarse grain's bone = the most common bone among its ≤8 fine grains (ties -> lowest bone index) */
export function majorityBone(bones: readonly number[]): number {
  const n = new Map<number, number>();
  let best = -1, bestN = 0;
  for (const b of bones) {
    const k = (n.get(b) ?? 0) + 1;
    n.set(b, k);
    if (k > bestN || (k === bestN && b < best)) (best = b), (bestN = k);
  }
  return best;
}
