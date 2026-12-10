// The mining clip (Task 39 addition): a two-handed pickaxe swing on the spot, looped while a body
// mines (crouch held at a live crystal node, the server's rule). Raise over the right shoulder, swing
// down into the crystal in front, a small recoil off it, lift and raise again: one strike per loop.
// The pose is the same for every grip (the weapon is stowed and the pick held instead: Pose.pick), so it
// is baked once per grip file. Holds are given in model space (faces -Z, right hand at +X).
import { ANKLE_Y, easeIn, easeOut, foot, keyed, n3, PM, type Pose, smooth } from '../author';
import type { ClipDef } from '../bake';
import { GRIPS } from '../bones';
import { PICK } from '../pickaxe';

/** one swing (s): the loop's length; a steady ~0.8–1 s rhythm */
export const MINE_T = 0.9;
/** clip seconds: the raise ends, the point strikes the crystal, the recoil ends */
export const MINE_MARKS = { windEnd: 0.24, contact: [0.42], followEnd: 0.52 };

/** the mining stance: feet apart, the left foot forward, knees bent (it replaces the crouch pose) */
const STANCE: Pose = {
  hipsPos: [0, -0.1, 0.04],
  hips: [-0.1, 0.12, 0],
  spine: [0, 0, 0],
  chest: [0, 0, 0],
  head: [0.08, 0, 0],
  footR: foot(0.2, 0.12, 0, ANKLE_Y, -0.35),
  footL: foot(-0.17, -0.16, 0, ANKLE_Y, 0.12),
  main: { p: [0.25, 1, -0.2], dir: [0, 1, 0], up: [0, 0, -1], pole: n3(0.7, -0.6, 0.3) },
  off: null,
  upperArmL: [0, 0, 0],
  forearmL: [0, 0, 0],
  handL: [0, 0, 0],
  // the left hand on the haft below the right, where the pick has its lower wrap
  offOnMain: { at: PICK.offAt, w: 1 },
  minY: 0.03,
  snap: 0,
  nock: 1,
  skirt: 0.55,
  pick: 1,
};

/** raised: the hands over the right shoulder, the head of the pick behind, its point up */
const RAISE = PM(STANCE, { hips: [-0.04, -0.2, 0], spine: [0.06, -0.15, 0], chest: [0.06, -0.15, 0], head: [0.02, 0.45, 0] }, {
  p: [0.16, 1.52, -0.02],
  dir: n3(0.12, 0.62, 0.78),
  up: n3(0, 0.8, -0.6),
  pole: n3(0.8, -0.3, 0.4),
});
/** the top of the wind-up: a little higher and further back */
const WIND = PM(STANCE, { hips: [-0.02, -0.24, 0], spine: [0.09, -0.18, 0], chest: [0.08, -0.18, 0], head: [0.0, 0.55, 0] }, {
  p: [0.16, 1.56, 0.02],
  dir: n3(0.1, 0.5, 0.86),
  up: n3(0, 0.86, -0.5),
  pole: n3(0.8, -0.3, 0.4),
});
/** the strike: bent forward from the hips, the haft forward and down, the point in the crystal */
const STRIKE = PM(STANCE, { hipsPos: [0, -0.16, 0.08], hips: [-0.42, 0.06, 0], spine: [-0.1, 0.02, 0], chest: [-0.06, 0.04, 0], head: [0.4, -0.08, 0] }, {
  p: [0.05, 0.74, -0.42],
  dir: n3(-0.02, -0.4, -1),
  up: n3(0, -1, 0.4),
  pole: n3(0.7, -0.6, 0.3),
});
/** the recoil: the pick bounces up off the crystal */
const RECOIL = PM(STANCE, { hipsPos: [0, -0.15, 0.07], hips: [-0.36, -0.02, 0], spine: [-0.08, 0.02, 0], chest: [-0.04, 0.03, 0], head: [0.36, 0, 0] }, {
  p: [0.07, 0.9, -0.4],
  dir: n3(-0.02, -0.1, -1),
  up: n3(0, -1, 0.1),
  pole: n3(0.7, -0.6, 0.3),
});
/** lifting: the pick drawn up in front of the chest on its way over the shoulder */
const LIFT = PM(STANCE, { hips: [-0.12, -0.1, 0], spine: [0.02, -0.08, 0], chest: [0.02, -0.1, 0], head: [0.1, 0.25, 0] }, {
  p: [0.2, 1.3, -0.2],
  dir: n3(0.08, 0.95, 0.3),
  up: n3(0, 0.3, -1),
  pole: n3(0.8, -0.4, 0.3),
});

/** the swing at clip time t (s); t = 0 and t = MINE_T are the same raised pose, so it loops */
export const minePose: (t: number) => Pose = keyed([
  [0, RAISE],
  [MINE_MARKS.windEnd, WIND, easeOut],
  [MINE_MARKS.contact[0], STRIKE, easeIn],
  [MINE_MARKS.followEnd, RECOIL, easeOut],
  [0.7, LIFT, smooth],
  [MINE_T, RAISE, smooth],
]);

export const MINE_DEFS: ClipDef[] = GRIPS.map((grip) => ({
  name: 'mine', grip, duration: MINE_T, fps: 60, loop: true, additive: false, fadeInMs: 180,
  pose: minePose, markers: MINE_MARKS,
}));
