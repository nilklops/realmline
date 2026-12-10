// The town's emotes (spec 6.1, Task 11): one clip per TOWN.emotes id, named `emote_<id>`, baked into
// every grip file. The hands are empty (Pose.stow: the game scales the held items to 0 while an emote
// shows), so the poses are the same for every grip. Holds are given in model space (faces -Z, right hand
// at +X); shoulders at y 1.31, x ±0.31, an arm reaches 0.48 m.
//
// Loops hold while the emote lasts (wave, sit, clap); one-shots play once and the body returns to idle
// (cheer, bow, point), so they start and end on the standing pose. The emote lasts until the body moves
// (the town's rule): the driver drops it on the first step.
import { ANKLE_Y, easeIn, easeOut, foot, keyed, lin, n3, PM, type Pose, smooth } from '../author';
import type { ClipDef } from '../bake';
import { GRIPS } from '../bones';
import { settleGround } from './settle';

/** emote id → whether its clip loops (true) or plays once (false); every TOWN.emotes id has one */
export const EMOTE_LOOP: Record<string, boolean> = {
  wave: true,
  sit: true,
  clap: true,
  cheer: false,
  bow: false,
  point: false,
  // W1, not in TOWN.emotes: the client shows them for the sit emote on a seat and in a hot-spring pool
  sitseat: true,
  soak: true,
};

/** W1: clips the client picks itself (not TOWN.emotes ids): sitting on a seat, soaking in a pool */
export const SCENE_EMOTES = ['sitseat', 'soak'] as const;

/** the clip name of an emote id */
export const emoteClip = (id: string): string => `emote_${id}`;

// ------------------------------------------------------------------ the standing pose, empty hands

const HAND_DOWN = { dir: [0, -1, 0] as [number, number, number], up: [0, 0, -1] as [number, number, number] };

/** relaxed, feet a little apart, the hands at the sides (bare: HAND_REST axes) */
const STAND: Pose = {
  hipsPos: [0, -0.02, 0],
  hips: [0, 0, 0],
  spine: [0, 0, 0],
  chest: [0, 0, 0],
  head: [0.03, 0, 0],
  footR: foot(0.13, 0.02, 0, ANKLE_Y, -0.12),
  footL: foot(-0.13, -0.02, 0, ANKLE_Y, 0.12),
  main: { p: [0.33, 0.86, -0.02], ...HAND_DOWN, pole: n3(1, 0, 0.3) },
  off: { p: [-0.33, 0.86, -0.02], ...HAND_DOWN, pole: n3(-1, 0, 0.3) },
  upperArmL: [0, 0, 0],
  forearmL: [0, 0, 0],
  handL: [0, 0, 0],
  offOnMain: null,
  minY: 0,
  snap: 0,
  nock: 1,
  skirt: 0.55,
  stow: 1,
};

const sideR = { p: [0.33, 0.86, -0.02] as [number, number, number], ...HAND_DOWN, pole: n3(1, 0, 0.3) };
const sideL = { p: [-0.33, 0.86, -0.02] as [number, number, number], ...HAND_DOWN, pole: n3(-1, 0, 0.3) };

/** a body pose with both holds in model space */
const B = (o: Partial<Pose>, main = sideR, off = sideL): Pose => PM(STAND, o, main, off);

const STANDING = B({});

// ------------------------------------------------------------------ wave (loop): the right hand up, side to side

export const WAVE_T = 1.2;
const waveHand = (x: number, tilt: number) => ({ p: [x, 1.54, -0.14] as [number, number, number], dir: n3(tilt, 1, -0.1), up: n3(0, 0, -1), pole: n3(0.9, -0.4, 0.2) });
const WAVE_BODY: Partial<Pose> = { hips: [0, 0.06, 0.02], chest: [0, 0.08, 0.04], head: [0.0, 0.1, -0.06] };
const WAVE_A = B(WAVE_BODY, waveHand(0.44, 0.35));
const WAVE_B = B(WAVE_BODY, waveHand(0.28, -0.3));
export const wavePose = keyed([
  [0, WAVE_A],
  [WAVE_T * 0.25, WAVE_B, smooth],
  [WAVE_T * 0.5, WAVE_A, smooth],
  [WAVE_T * 0.75, WAVE_B, smooth],
  [WAVE_T, WAVE_A, smooth],
]);

// ------------------------------------------------------------------ sit (loop): on the ground, knees up, hands on the knees

export const SIT_T = 3.2;
const sitBody = (breath: number): Pose => B(
  {
    hipsPos: [0, -0.56, 0.08],
    hips: [-0.06, 0, 0],
    spine: [0.06 + breath, 0, 0],
    chest: [0.04 + breath, 0, 0],
    head: [0.04 - breath, 0, 0],
    footR: foot(0.15, -0.4, 0.15, ANKLE_Y, -0.15),
    footL: foot(-0.15, -0.4, 0.15, ANKLE_Y, 0.15),
    skirt: 1,
    // a robe spreads round the seat instead of propping the body up
    flare: 1.2,
  },
  { p: [0.19, 0.41, -0.24], dir: n3(0.1, -0.5, -1), up: n3(0, 1, -0.3), pole: n3(1, -0.2, 0.4) },
  { p: [-0.19, 0.41, -0.24], dir: n3(-0.1, -0.5, -1), up: n3(0, 1, -0.3), pole: n3(-1, -0.2, 0.4) },
);
const SIT_IN = sitBody(0), SIT_OUT = sitBody(0.025);
export const sitPose = keyed([
  [0, SIT_IN],
  [SIT_T / 2, SIT_OUT, smooth],
  [SIT_T, SIT_IN, smooth],
]);

// ------------------------------------------------------------------ sitseat (loop, W1): on a chair or bench, feet on the floor

export const SITSEAT_T = 3.6;
const seatBody = (breath: number): Pose => B(
  {
    // the hips rest 0.48 m over the feet (seats.ts SEAT_H_M), the thighs level, the shins down
    hipsPos: [0, -0.38, 0.04],
    hips: [-0.04, 0, 0],
    spine: [0.04 + breath, 0, 0],
    chest: [0.03 + breath, 0, 0],
    head: [0.02 - breath, 0, 0],
    footR: foot(0.15, -0.52, 0.1, ANKLE_Y, -0.1),
    footL: foot(-0.15, -0.5, 0.1, ANKLE_Y, 0.1),
    skirt: 1,
    flare: 1.1,
  },
  { p: [0.18, 0.56, -0.3], dir: n3(0.05, -0.3, -1), up: n3(0, 1, -0.2), pole: n3(1, -0.3, 0.3) },
  { p: [-0.18, 0.56, -0.3], dir: n3(-0.05, -0.3, -1), up: n3(0, 1, -0.2), pole: n3(-1, -0.3, 0.3) },
);
const SEAT_IN = seatBody(0), SEAT_OUT = seatBody(0.02);
export const sitseatPose = keyed([
  [0, SEAT_IN],
  [SITSEAT_T / 2, SEAT_OUT, smooth],
  [SITSEAT_T, SEAT_IN, smooth],
]);

// ------------------------------------------------------------------ soak (loop, W1): sitting in the water, legs out, leaning back

export const SOAK_T = 4.8;
const soakBody = (breath: number, tilt: number): Pose => B(
  {
    hipsPos: [0, -0.56, 0.1],
    hips: [0.02, 0, 0],
    spine: [0.06 + breath, 0, 0],
    chest: [0.04 + breath, 0, 0],
    head: [-0.1 - breath, tilt, 0],
    footR: foot(0.16, -0.46, 0.12, ANKLE_Y, -0.15),
    footL: foot(-0.16, -0.44, 0.12, ANKLE_Y, 0.15),
    skirt: 1,
    flare: 1.2,
  },
  // the arms rest out to the sides on the water
  { p: [0.34, 0.5, -0.06], dir: n3(0.5, -0.4, -0.3), up: n3(0, 1, 0), pole: n3(1, 0.1, 0.5) },
  { p: [-0.34, 0.5, -0.06], dir: n3(-0.5, -0.4, -0.3), up: n3(0, 1, 0), pole: n3(-1, 0.1, 0.5) },
);
export const soakPose = keyed([
  [0, soakBody(0, 0.05)],
  [SOAK_T / 2, soakBody(0.03, -0.05), smooth],
  [SOAK_T, soakBody(0, 0.05), smooth],
]);

// ------------------------------------------------------------------ clap (loop): hands together in front of the chest

export const CLAP_T = 0.9;
const clapHands = (gap: number): [Pose['main'], NonNullable<Pose['off']>] => [
  { p: [gap, 1.13, -0.3], dir: n3(-0.25, 0.7, -0.6), up: n3(-1, -0.1, 0.1), pole: n3(1, -0.6, 0.3) },
  { p: [-gap, 1.13, -0.3], dir: n3(0.25, 0.7, -0.6), up: n3(1, -0.1, 0.1), pole: n3(-1, -0.6, 0.3) },
];
const CLAP_BODY: Partial<Pose> = { chest: [-0.03, 0, 0], head: [-0.04, 0, 0] };
const CLAP_OPEN = B(CLAP_BODY, ...clapHands(0.13));
const CLAP_SHUT = B({ ...CLAP_BODY, chest: [-0.05, 0, 0] }, ...clapHands(0.045));
export const clapPose = keyed([
  [0, CLAP_OPEN],
  [CLAP_T * 0.22, CLAP_SHUT, easeIn],
  [CLAP_T * 0.5, CLAP_OPEN, easeOut],
  [CLAP_T * 0.72, CLAP_SHUT, easeIn],
  [CLAP_T, CLAP_OPEN, easeOut],
]);

// ------------------------------------------------------------------ cheer (one-shot): a dip, both arms thrown up, back down

export const CHEER_T = 1.6;
const CHEER_DIP = B(
  { hipsPos: [0, -0.09, 0.02], hips: [-0.08, 0, 0], chest: [-0.06, 0, 0], head: [0.1, 0, 0] },
  { p: [0.24, 0.95, -0.18], dir: n3(0, 0.3, -1), up: n3(0, 1, 0.3), pole: n3(1, -0.5, 0.2) },
  { p: [-0.24, 0.95, -0.18], dir: n3(0, 0.3, -1), up: n3(0, 1, 0.3), pole: n3(-1, -0.5, 0.2) },
);
const CHEER_UP = B(
  { hipsPos: [0, 0.0, 0], hips: [0.04, 0, 0], chest: [0.1, 0, 0], head: [-0.2, 0, 0] },
  { p: [0.3, 1.76, -0.04], dir: n3(0.25, 1, 0), up: n3(0, 0, -1), pole: n3(1, -0.2, 0.3) },
  { p: [-0.3, 1.76, -0.04], dir: n3(-0.25, 1, 0), up: n3(0, 0, -1), pole: n3(-1, -0.2, 0.3) },
);
const CHEER_UP2 = B(
  { hipsPos: [0, -0.01, 0], hips: [0.03, 0, 0], chest: [0.08, 0, 0], head: [-0.16, 0, 0] },
  { p: [0.33, 1.72, -0.06], dir: n3(0.35, 1, 0), up: n3(0, 0, -1), pole: n3(1, -0.2, 0.3) },
  { p: [-0.33, 1.72, -0.06], dir: n3(-0.35, 1, 0), up: n3(0, 0, -1), pole: n3(-1, -0.2, 0.3) },
);
export const cheerPose = keyed([
  [0, STANDING],
  [0.25, CHEER_DIP, smooth],
  [0.45, CHEER_UP, easeOut],
  [0.7, CHEER_UP2, smooth],
  [0.95, CHEER_UP, smooth],
  [1.35, STANDING, smooth],
  [CHEER_T, STANDING, lin],
]);

// ------------------------------------------------------------------ bow (one-shot): from the hips, hands at the thighs

export const BOW_T = 1.8;
const BOW_DOWN = B(
  { hipsPos: [0, -0.02, 0.07], hips: [-0.6, 0, 0], spine: [-0.12, 0, 0], chest: [-0.1, 0, 0], head: [0.02, 0, 0] },
  { p: [0.17, 0.74, -0.26], dir: n3(0, -1, -0.5), up: n3(0, -0.5, 1), pole: n3(1, 0, 0.4) },
  { p: [-0.17, 0.74, -0.26], dir: n3(0, -1, -0.5), up: n3(0, -0.5, 1), pole: n3(-1, 0, 0.4) },
);
const BOW_READY = B(
  {},
  { p: [0.2, 0.82, -0.08], dir: n3(0, -1, -0.2), up: n3(0, 0, -1), pole: n3(1, 0, 0.3) },
  { p: [-0.2, 0.82, -0.08], dir: n3(0, -1, -0.2), up: n3(0, 0, -1), pole: n3(-1, 0, 0.3) },
);
export const bowPose = keyed([
  [0, STANDING],
  [0.25, BOW_READY, smooth],
  [0.6, BOW_DOWN, smooth],
  [1.05, BOW_DOWN, lin],
  [1.45, BOW_READY, smooth],
  [1.65, STANDING, smooth],
  [BOW_T, STANDING, lin],
]);

// ------------------------------------------------------------------ point (one-shot): the right arm out forward

export const POINT_T = 1.8;
const POINT_OUT = B(
  { hips: [0, -0.06, 0], chest: [0, -0.06, 0], head: [0, 0.1, 0] },
  { p: [0.24, 1.36, -0.39], dir: n3(-0.1, 0.05, -1), up: n3(0, 1, 0), pole: n3(1, -0.3, 0.2) },
);
export const pointPose = keyed([
  [0, STANDING],
  [0.3, POINT_OUT, easeOut],
  [1.3, POINT_OUT, lin],
  [1.65, STANDING, smooth],
  [POINT_T, STANDING, lin],
]);

const POSES: Record<string, { pose: (t: number) => Pose; duration: number; fadeInMs: number }> = {
  wave: { pose: wavePose, duration: WAVE_T, fadeInMs: 220 },
  sit: { pose: sitPose, duration: SIT_T, fadeInMs: 450 },
  clap: { pose: clapPose, duration: CLAP_T, fadeInMs: 200 },
  cheer: { pose: cheerPose, duration: CHEER_T, fadeInMs: 120 },
  bow: { pose: bowPose, duration: BOW_T, fadeInMs: 120 },
  point: { pose: pointPose, duration: POINT_T, fadeInMs: 120 },
  sitseat: { pose: sitseatPose, duration: SITSEAT_T, fadeInMs: 400 },
  soak: { pose: soakPose, duration: SOAK_T, fadeInMs: 600 },
};

/** the emote's pose function as baked for a grip (sit is raised clear of the ground) */
export const EMOTE_DEFS: ClipDef[] = GRIPS.flatMap((grip) =>
  Object.entries(POSES).map(([id, d]): ClipDef => ({
    name: emoteClip(id), grip, duration: d.duration, fps: 30, loop: EMOTE_LOOP[id], additive: false, fadeInMs: d.fadeInMs,
    pose: id === 'sit' || id === 'soak' ? settleGround(d.pose, grip, { duration: d.duration, fps: 30, loop: true }) : d.pose,
  })),
);
