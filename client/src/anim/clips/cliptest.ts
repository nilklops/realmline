// Test helpers for the attack clips (tests only, shared by Tasks 15–19): a clip definition by grip and
// name, and the solved weapon hull of one weapon frame at a clip time.
import { weaponFrames, type Grip } from '../bones';
import { CLIP_DEFS } from './index';
import { solvePose } from '../solve';
import type { Pose } from '../author';

export const defOf = (g: Grip, n: string) => CLIP_DEFS.find((d) => d.grip === g && d.name === n)!;
/** model-space hull points of weapon frame `f` at clip time t */
export function hullAt(g: Grip, n: string, t: number, f = 0) {
  const s = solvePose(defOf(g, n).pose(t) as Pose, g);
  const fr = weaponFrames(g);
  const start = fr.slice(0, f).reduce((k, w) => k + w.hull.length, 0);
  return s.weaponPts.slice(start, start + fr[f].hull.length);
}
