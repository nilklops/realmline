// Open world P2 (A4): the gathering poses, one per kind besides ore (the mine clip's pickaxe swing): wood — a
// felling axe chopped level into a trunk; herb — crouched, the left hand gathering stalks, a sickle sweeping under
// them; fish — a cast (one-shot) then the rod held out, its tip bobbing (loop); forage — crouched, the hands
// picking at the ground in turn; spring — bent over a pool, a ladle dipped and lifted. Same for every grip (the
// weapon is stowed; Pose.tool holds the tool, tools.ts), baked into every grip file. Model space: faces -Z, right
// hand at +X, shoulders at y 1.31, x ±0.31.
import { ANKLE_Y, easeIn, easeOut, foot, keyed, n3, PM, type Pose, smooth } from '../author';
import type { ClipDef } from '../bake';
import { GRIPS } from '../bones';
import type { ToolId } from '../tools';
import { TOOL_OFF_AT } from '../tools';

export { GATHER_CLIP, GATHER_HOLD_CLIP, GATHER_TOOL } from '../gatherkinds';

const base = (tool: ToolId | null, o: Partial<Pose>): Pose => ({
  hipsPos: [0, -0.04, 0],
  hips: [0, 0, 0],
  spine: [0, 0, 0],
  chest: [0, 0, 0],
  head: [0.05, 0, 0],
  footR: foot(0.16, 0.06, 0, ANKLE_Y, -0.25),
  footL: foot(-0.16, -0.1, 0, ANKLE_Y, 0.15),
  main: { p: [0.3, 0.9, -0.1], dir: [0, 1, 0], up: [0, 0, -1], pole: n3(0.8, -0.5, 0.3) },
  off: tool && TOOL_OFF_AT[tool] !== undefined ? null : { p: [-0.33, 0.86, -0.02], dir: [0, -1, 0], up: [0, 0, -1], pole: n3(-1, 0, 0.3) },
  upperArmL: [0, 0, 0],
  forearmL: [0, 0, 0],
  handL: [0, 0, 0],
  offOnMain: tool && TOOL_OFF_AT[tool] !== undefined ? { at: TOOL_OFF_AT[tool]!, w: 1 } : null,
  minY: 0.03,
  snap: 0,
  nock: 1,
  skirt: 0.55,
  ...(tool ? { tool } : { stow: 1 as const }),
  ...o,
});

// ------------------------------------------------------------------ wood: the axe, level into a trunk in front

export const CHOP_T = 1.0;
export const CHOP_MARKS = { windEnd: 0.32, contact: [0.5], followEnd: 0.6 };
const CHOP_STANCE = base('axe', { hipsPos: [0, -0.08, 0.02], hips: [-0.06, 0, 0], footR: foot(0.2, 0.1, 0, ANKLE_Y, -0.4), footL: foot(-0.18, -0.14, 0, ANKLE_Y, 0.2) });
/** wound up: the axe back over the right shoulder, the bit up and back */
const CHOP_WIND = PM(CHOP_STANCE, { hips: [-0.04, -0.35, 0], spine: [0.04, -0.2, 0], chest: [0.04, -0.15, 0], head: [0, 0.55, 0] }, {
  p: [0.2, 1.36, 0.04], dir: n3(0.45, 0.55, 0.7), up: n3(-0.2, 0.7, -0.6), pole: n3(0.9, -0.3, 0.3),
});
/** the strike: turned left, the haft level forward, the bit's edge into the trunk */
const CHOP_HIT = PM(CHOP_STANCE, { hips: [-0.12, 0.3, 0], spine: [-0.04, 0.15, 0], chest: [-0.02, 0.12, 0], head: [0.15, -0.4, 0] }, {
  p: [-0.1, 1.04, -0.42], dir: n3(-0.3, 0.12, -1), up: n3(-1, 0, 0.3), pole: n3(0.6, -0.8, 0.2),
});
/** stuck a moment, then pulled back */
const CHOP_PULL = PM(CHOP_STANCE, { hips: [-0.1, 0.15, 0], spine: [-0.02, 0.08, 0], chest: [0, 0.06, 0], head: [0.12, -0.2, 0] }, {
  p: [0.0, 1.08, -0.36], dir: n3(-0.1, 0.25, -1), up: n3(-1, 0.1, 0.1), pole: n3(0.7, -0.7, 0.2),
});
export const chopPose = keyed([
  [0, CHOP_WIND],
  [CHOP_MARKS.windEnd, CHOP_WIND, smooth],
  [CHOP_MARKS.contact[0], CHOP_HIT, easeIn],
  [CHOP_MARKS.followEnd, CHOP_HIT, smooth],
  [0.8, CHOP_PULL, smooth],
  [CHOP_T, CHOP_WIND, smooth],
]);

// ------------------------------------------------------------------ herb: crouched, gather the stalks, sweep the sickle

export const SICKLE_T = 1.1;
export const SICKLE_MARKS = { windEnd: 0.35, contact: [0.6], followEnd: 0.72 };
const SQUAT: Partial<Pose> = {
  hipsPos: [0, -0.24, 0.1], hips: [-0.42, 0, 0], spine: [-0.3, 0, 0], chest: [-0.1, 0, 0], head: [0.75, 0, 0],
  footR: foot(0.19, 0.02, 0, ANKLE_Y, -0.35), footL: foot(-0.19, -0.02, 0, ANKLE_Y, 0.35), skirt: 1, flare: 1.3,
};
const HERB_L = { p: [-0.14, 0.52, -0.34] as [number, number, number], dir: n3(0.2, -0.6, -1), up: n3(0, 1, -0.3), pole: n3(-1, -0.2, 0.2) };
const SICKLE_BACK = PM(base('sickle', SQUAT), { hips: [-0.44, -0.1, 0] }, { p: [0.28, 0.6, -0.3], dir: n3(0.5, 0.5, -0.7), up: n3(-0.6, 0.3, -0.4), pole: n3(1, 0, 0.2) }, HERB_L);
const SICKLE_CUT = PM(base('sickle', SQUAT), { hips: [-0.46, 0.1, 0] }, { p: [0.02, 0.52, -0.34], dir: n3(-0.4, 0.4, -0.8), up: n3(-0.9, 0.1, 0.2), pole: n3(0.7, -0.6, 0.2) }, { ...HERB_L, p: [-0.2, 0.58, -0.3] });
export const sicklePose = keyed([
  [0, SICKLE_BACK],
  [SICKLE_MARKS.windEnd, SICKLE_BACK, smooth],
  [SICKLE_MARKS.contact[0], SICKLE_CUT, easeIn],
  [SICKLE_MARKS.followEnd, SICKLE_CUT, smooth],
  [SICKLE_T, SICKLE_BACK, smooth],
]);

// ------------------------------------------------------------------ fish: cast (one-shot), then hold the rod out

export const FISH_CAST_T = 1.3;
export const FISH_HOLD_T = 2.4;
const FISH_STANCE = base('rod', { hipsPos: [0, -0.05, 0], footR: foot(0.15, 0.08, 0, ANKLE_Y, -0.2), footL: foot(-0.15, -0.12, 0, ANKLE_Y, 0.15) });
/** the rod held out over the water, the tip ~30° up */
const fishHold = (bob: number) => PM(FISH_STANCE, { hips: [0.02, 0.05, 0], chest: [0.02, 0.05, 0], head: [0.1, -0.05, 0] }, {
  p: [0.14, 1.04, -0.34], dir: n3(0.05, 0.55 + bob, -1), up: n3(0, 1, 0.55), pole: n3(0.9, -0.5, 0.2),
});
/** the rod raised back over the shoulder */
const FISH_BACK = PM(FISH_STANCE, { hips: [0.02, -0.15, 0], spine: [0.04, -0.08, 0], head: [0.05, 0.15, 0] }, {
  p: [0.24, 1.42, -0.06], dir: n3(0.15, 1, 0.35), up: n3(0, -0.3, 1), pole: n3(0.9, -0.3, 0.3),
});
/** the flick: forward and down past the hold */
const FISH_FLICK = PM(FISH_STANCE, { hips: [-0.06, 0.1, 0], spine: [-0.06, 0.05, 0], head: [0.15, -0.05, 0] }, {
  p: [0.16, 1.16, -0.4], dir: n3(0.05, 0.3, -1), up: n3(0, 1, 0.3), pole: n3(0.9, -0.5, 0.2),
});
export const fishCastPose = keyed([
  [0, fishHold(0)],
  [0.45, FISH_BACK, easeOut],
  [0.62, FISH_FLICK, easeIn],
  [FISH_CAST_T, fishHold(0), smooth],
]);
export const fishHoldPose = keyed([
  [0, fishHold(0)],
  [FISH_HOLD_T * 0.3, fishHold(-0.06), smooth],
  [FISH_HOLD_T * 0.55, fishHold(0.02), smooth],
  [FISH_HOLD_T, fishHold(0), smooth],
]);

// ------------------------------------------------------------------ forage: crouched, picking at the ground

export const FORAGE_T = 1.6;
const pickR = { p: [0.12, 0.5, -0.28] as [number, number, number], dir: n3(0, -1, -0.2), up: n3(0, 0, -1), pole: n3(1, 0, 0.3) };
const pickL = { p: [-0.12, 0.5, -0.27] as [number, number, number], dir: n3(0, -1, -0.2), up: n3(0, 0, -1), pole: n3(-1, 0, 0.3) };
const upR = { p: [0.2, 0.68, -0.24] as [number, number, number], dir: n3(0, -0.4, -1), up: n3(0, 1, -0.3), pole: n3(1, -0.3, 0.3) };
const upL = { p: [-0.2, 0.68, -0.24] as [number, number, number], dir: n3(0, -0.4, -1), up: n3(0, 1, -0.3), pole: n3(-1, -0.3, 0.3) };
const FORAGE_A = PM(base(null, SQUAT), { hips: [-0.44, -0.05, 0] }, pickR, upL);
const FORAGE_B = PM(base(null, SQUAT), { hips: [-0.44, 0.05, 0] }, upR, pickL);
export const foragePose = keyed([
  [0, FORAGE_A],
  [FORAGE_T * 0.5, FORAGE_B, smooth],
  [FORAGE_T, FORAGE_A, smooth],
]);

// ------------------------------------------------------------------ spring: the ladle dipped into the pool and lifted

export const SCOOP_T = 1.8;
const BEND: Partial<Pose> = {
  hipsPos: [0, -0.24, 0.07], hips: [-0.5, 0, 0], spine: [-0.1, 0, 0], chest: [0, 0, 0], head: [0.4, 0, 0],
  footR: foot(0.18, 0.04, 0, ANKLE_Y, -0.25), footL: foot(-0.18, -0.12, 0, ANKLE_Y, 0.25), skirt: 1, flare: 0.8,
};
const KNEE_L = { p: [-0.2, 0.56, -0.22] as [number, number, number], dir: n3(0, -1, -0.2), up: n3(0, 0, -1), pole: n3(-1, 0, 0.3) };
const SCOOP_DIP = PM(base('ladle', BEND), {}, { p: [0.14, 0.55, -0.36], dir: n3(0, -0.5, -1), up: n3(0, 1, -0.5), pole: n3(1, -0.2, 0.3) }, KNEE_L);
const SCOOP_LIFT = PM(base('ladle', BEND), { hips: [-0.38, 0, 0], head: [0.3, 0, 0] }, { p: [0.2, 0.86, -0.38], dir: n3(0, 0.2, -1), up: n3(0, 1, 0.2), pole: n3(1, -0.4, 0.3) }, KNEE_L);
export const scoopPose = keyed([
  [0, SCOOP_LIFT],
  [SCOOP_T * 0.35, SCOOP_DIP, smooth],
  [SCOOP_T * 0.5, SCOOP_DIP, smooth],
  [SCOOP_T * 0.85, SCOOP_LIFT, easeOut],
  [SCOOP_T, SCOOP_LIFT, smooth],
]);

// ------------------------------------------------------------------ warp (駅渡り): hands together at the chest, head bowed

export const PRAY_T = 2.4;
const prayBody = (b: number): Pose => PM(base(null, { hipsPos: [0, -0.03, 0], head: [0.3 + b, 0, 0], chest: [0.04 + b * 0.5, 0, 0], footR: foot(0.12, 0.02, 0, ANKLE_Y, -0.15), footL: foot(-0.12, 0.02, 0, ANKLE_Y, 0.15) }), {},
  { p: [0.03, 1.12, -0.24], dir: n3(0, 1, -0.1), up: n3(-1, 0, 0), pole: n3(1, -0.6, 0.2) },
  { p: [-0.03, 1.12, -0.24], dir: n3(0, 1, -0.1), up: n3(1, 0, 0), pole: n3(-1, -0.6, 0.2) });
const PRAY_IN = prayBody(0), PRAY_OUT = prayBody(0.04);
export const prayPose = keyed([
  [0, PRAY_IN],
  [PRAY_T / 2, PRAY_OUT, smooth],
  [PRAY_T, PRAY_IN, smooth],
]);

const def = (name: string, duration: number, loop: boolean, pose: (t: number) => Pose, markers?: ClipDef['markers']): ClipDef[] =>
  GRIPS.map((grip) => ({ name, grip, duration, fps: 30, loop, additive: false, fadeInMs: 200, pose, ...(markers ? { markers } : {}) }));

export const GATHER_DEFS: ClipDef[] = [
  ...def('chop', CHOP_T, true, chopPose, CHOP_MARKS),
  ...def('sickle', SICKLE_T, true, sicklePose, SICKLE_MARKS),
  ...def('fish_cast', FISH_CAST_T, false, fishCastPose),
  ...def('fish_hold', FISH_HOLD_T, true, fishHoldPose),
  ...def('forage', FORAGE_T, true, foragePose),
  ...def('scoop', SCOOP_T, true, scoopPose),
  ...def('pray', PRAY_T, true, prayPose),
];
