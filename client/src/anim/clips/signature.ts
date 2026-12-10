// Signature clips (spec 6.8 専用クリップ): the guardian's shield_strike, shield_charge and quake, the
// vanguard's heavy_cleave, triple_cleave and leap_strike (the spike's leapPose re-timed to 1.1 s, spec
// 6.9/6.15), the casters' inferno, ice_field and storm, the ranger's arrow_rain and piercing_arrow, the
// infiltrator's hide and ambush; and `run` for every grip (spec 6.6 last line), whose strides
// shield_charge also runs.
//
// A signature clip is authored on its skill's own timeline, so the 6.7 map is the identity:
// duration = (S + A' + R)/1000, contact[i] = (S + i·iv)/1000, followEnd = (S + A')/1000.
//
// Model space: faces -Z, right hand (main item) at +X. Euler x − leans forward, y + turns left. The
// sword's `up` is its edge, the shield's `dir` runs up the shield and its `up` is the outer face; the
// axe's `dir` is the haft from the hand and its `up` the edge (attacks-axe.ts g()).
import * as THREE from 'three/webgpu';
import { eq } from '../solve';
import { ANKLE_Y, type E, easeIn, easeOut, type Foot, foot, type Hold, keyed, lin, mix, n3, P, PM, type Pose, READY, smooth } from '../author';
import type { ClipDef, ClipMarkers } from '../bake';
import { GRIPS, type Grip, INFANTRY_BONES, type V3 } from '../bones';
import { g, keyedA, ONE, TWO } from './attacks-axe';
import { type Attack, attack, attackDefs, bitten, onFeet, selfClip, steps } from './attacks-shieldsword';
import { groundPitch, shift } from './locomotion';
import { SIT_SKIRT, wristed } from './react';
import { drawn, FRONT, keyedB, nocked, quiver, R as BOW_R, SIDE, tiltedBack } from './attacks-bow';
import { at as dAt, h as dh, keyedD, R as RD } from './attacks-daggers';
import { free, R as RST, two } from './attacks-staff';

const TAU = Math.PI * 2;
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

// ------------------------------------------------------------------ run

/** s per run cycle (two strides) */
export const RUN_T = 0.3;

/** one ankle key of the run: share of the cycle, z from the hips, height above a flat ankle, pitch */
type RunKey = [u: number, z: number, lift: number, pitch: number];
/** the stance: [0, DUTY) on the ground, travelling back at a steady speed; the swing kicks up behind and drives the knee high */
const DUTY = 0.32;
const RUN_SWING: readonly RunKey[] = [
  [DUTY, 0.22, 0.0, -0.55], // toe-off behind
  [0.5, 0.16, 0.1, -1.0], // the heel kicked up under the hips
  [0.72, -0.22, 0.12, -0.55], // the knee driven high in front, the shin hanging
  [0.88, -0.3, 0.05, -0.05], // reaching for the ground
  [1, -0.24, 0.0, 0.08], // the touch-down (the next cycle's u = 0)
];
const RUN_TD: RunKey = [0, -0.24, 0.0, 0.08];

/** Catmull–Rom through four values at u ∈ [0, 1] of the middle segment */
const cr = (a: number, b: number, c: number, d: number, u: number) =>
  0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u * u * u);

/** one foot of the run at its own cycle phase u (0 = touch-down); x the track, s +1 right / −1 left */
export function runFoot(u: number, x: number, s: 1 | -1): Foot {
  u = ((u % 1) + 1) % 1;
  let z: number, y: number, pitch: number;
  if (u < DUTY) {
    // on the ground: straight back, heel to toe
    const k = u / DUTY;
    z = lerp(RUN_TD[1], RUN_SWING[0][1], k);
    y = ANKLE_Y;
    pitch = lerp(RUN_TD[3], RUN_SWING[0][3], smooth((k - 0.2) / 0.8));
  } else {
    // the swing: a spline through the keys, its ends continued along the stance
    const K = RUN_SWING;
    let i = 0;
    while (i < K.length - 2 && u > K[i + 1][0]) i++;
    const v = (u - K[i][0]) / (K[i + 1][0] - K[i][0]);
    const stanceStep = (RUN_SWING[0][1] - RUN_TD[1]) / 3;
    const before = (j: number): RunKey => (j >= 0 ? K[j] : [0, K[0][1] - stanceStep, 0, K[0][3]]);
    const after = (j: number): RunKey => (j < K.length ? K[j] : [1, K[K.length - 1][1] + stanceStep, 0, K[K.length - 1][3]]);
    const a = before(i - 1), b = K[i], c = K[i + 1], d = after(i + 2);
    z = cr(a[1], b[1], c[1], d[1], v);
    y = ANKLE_Y + Math.max(0, cr(a[2], b[2], c[2], d[2], v));
    pitch = cr(a[3], b[3], c[3], d[3], v);
  }
  return { p: [x, y, z], pitch: groundPitch(y, pitch), yaw: -s * 0.08 };
}

/** both feet at cycle phase ph (the right foot touches down at 0, the left at 0.5) */
const runFeet = (ph: number) => ({ footR: runFoot(ph, 0.1, 1), footL: runFoot(ph + 0.5, -0.1, -1) });

/** the torso of the run at phase ph: lowest at each mid-stance, the hips turning with the leading leg, the chest against them */
function runTorso(ph: number, lean: number, low: number): Pick<Pose, 'hipsPos' | 'hips' | 'spine' | 'chest' | 'head'> {
  const c = Math.cos(TAU * ph), bob = -Math.cos(2 * TAU * (ph - DUTY / 2)), sway = Math.sin(TAU * ph);
  return {
    hipsPos: [0.012 * sway, low + 0.022 * bob, 0.02],
    hips: [-0.08 + lean * 0.35, 0.2 * c, 0.035 * sway],
    spine: [lean * 0.4, -0.12 * c, 0],
    chest: [lean * 0.25, -0.12 * c, -0.02 * sway],
    head: [-lean * 0.9 + 0.08 - bob * 0.02, 0.05 * c, 0],
  };
}

/** how far each grip's holds swing fore and aft with the legs (chest-frame m) */
const ARM_SWING: Record<Grip, [main: number, off: number]> = {
  shieldSword: [0.09, 0.05], axe: [0.035, 0], staff: [0.07, 0], bow: [0.05, 0.07], daggers: [0.1, 0.1],
};

/** the run of one grip at clip time t: two strides per RUN_T, the knees high, the grip's carry swinging */
export function runPose(grip: Grip, t: number): Pose {
  const ph = (t / RUN_T) % 1, c = Math.cos(TAU * ph), bob = -Math.cos(2 * TAU * (ph - DUTY / 2));
  const [sm, so] = ARM_SWING[grip];
  // the right foot ahead (c = +1) swings the right arm back and the left forward
  const p = shift(P(READY[grip], { ...runTorso(ph, -0.3, -0.05), ...runFeet(ph) }), [0, 0.02 + bob * 0.015, sm * c], [0, 0.02 + bob * 0.015, -so * c]);
  if (grip === 'staff') return { ...p, upperArmL: [0.15 - 0.75 * c, 0, -0.18], forearmL: [1.0 + 0.3 * Math.max(0, -c), 0, 0] };
  return p;
}

export const RUN_CLIPS: readonly ClipDef[] = GRIPS.map((grip) => {
  const span = { duration: RUN_T, fps: 60 as const, loop: true };
  return { name: 'run', grip, duration: RUN_T, fps: 60, loop: true, additive: false, fadeInMs: 80, pose: wristed((g) => (t) => runPose(g, t), span)(grip) };
});

// ------------------------------------------------------------------ the guardian

const RS = READY.shieldSword;
const FR0 = RS.footR, FL0 = RS.footL;
type Torso = Pick<Pose, 'hipsPos' | 'hips' | 'spine' | 'chest' | 'head'>;
const torso = (hipsPos: V3, hips: E, spine: E, chest: E, head: E): Torso => ({ hipsPos, hips, spine, chest, head });
/** a guardian pose with this torso, both holds given in model space */
const at = (t: Torso, main: Partial<Hold>, off: Partial<Hold>, o: Partial<Pose> = {}): Pose => PM(P(RS, { ...t, ...o }), {}, main, off);

// ---------------------------------------------- shield_strike: the shield drawn back, then the whole body behind it

function shieldStrike() {
  // coiled: the left shoulder back (the body turned left), the weight on the rear foot, the shield
  // drawn in to the left chest with its face forward; the sword cocked low by the right hip
  const coil = at(torso([0.02, -0.09, 0.06], [0.03, 0.32, 0], [0.04, 0.12, 0], [0.04, 0.14, 0], [0, -0.5, 0]),
    { p: [0.34, 0.92, 0.06], dir: n3(0.2, -0.25, -1), up: n3(0.1, 1, 0), pole: n3(0.6, -0.7, 0.4) },
    { p: [-0.3, 1.1, 0.0], dir: n3(0.0, 1, 0.12), up: n3(-0.5, 0, -1), pole: n3(-0.8, -0.5, 0.2) });
  const held = P(coil, { hipsPos: [0.02, -0.1, 0.07], chest: [0.05, 0.16, 0] });
  // the drive: the hips through, the left shoulder forward, the arm straight behind the shield
  const drive = at(torso([-0.02, -0.13, -0.17], [-0.08, -0.3, 0], [-0.1, -0.12, 0], [-0.06, -0.12, 0], [0.18, 0.5, 0]),
    { p: [0.36, 0.9, 0.08], dir: n3(0.15, -0.3, -1), up: n3(0.1, 1, 0), pole: n3(0.5, -0.7, 0.5) },
    { p: [-0.1, 1.1, -0.52], dir: n3(0.0, 1, 0.05), up: n3(0.1, 0, -1), pole: n3(-0.9, -0.3, 0.2) });
  // it stops dead: a 2 cm give, the body still settling into the lunge
  const stop = P(drive, { hipsPos: [-0.02, -0.14, -0.16] });
  const recoil = at(torso([-0.01, -0.12, -0.12], [-0.06, -0.2, 0], [-0.07, -0.08, 0], [-0.04, -0.08, 0], [0.12, 0.3, 0]),
    { p: [0.36, 0.9, 0.04], dir: n3(0.1, -0.25, -1), up: n3(0.1, 1, 0), pole: n3(0.5, -0.7, 0.5) },
    { p: [-0.12, 1.08, -0.44], dir: n3(0.0, 1, 0.08), up: n3(0, 0, -1), pole: n3(-0.9, -0.35, 0.2) });
  const body = keyed([
    [0, RS], [0.2, coil, easeOut], [0.28, held, smooth], [0.33, drive, easeIn], [0.43, stop, easeOut],
    [0.6, recoil, smooth], [0.85, mix(recoil, RS, 0.6), smooth], [1.12, RS, smooth], [1.23, RS],
  ]);
  const FR_PUSH = foot(0.18, 0.2, 0, ANKLE_Y, -0.35), FL_BACK = foot(-0.15, 0.0, 0, ANKLE_Y, 0.2), FL_LUNGE = foot(-0.15, -0.5, 0, ANKLE_Y, 0.05);
  const FR_IN = foot(0.17, 0.06, 0, ANKLE_Y, -0.3);
  return onFeet(body,
    steps([[0, FR0], [0.16, FR_PUSH], [0.36, FR_PUSH], [0.5, FR_IN], [0.9, FR_IN], [1.08, FR0]]),
    steps([[0, FL0], [0.06, FL0], [0.2, FL_BACK], [0.27, FL_BACK], [0.34, FL_LUNGE], [0.62, FL_LUNGE], [0.86, FL0]], 0.07));
}

// ---------------------------------------------- shield_charge: the shield up in front, three strides, the brake

/** the charge's run: one cycle (two strides) per CHARGE_T, from the window start; 3 strides fill [0.125, 0.45] */
const CHARGE = [0.125, 0.45] as const;
const CHARGE_T = ((CHARGE[1] - CHARGE[0]) / 3) * 2;

function shieldCharge() {
  // the shield square in front of the chest, its face forward; the sword low and back by the right hip
  const shieldOn = (t: Torso, o: Partial<Pose> = {}) => at(t,
    { p: [0.32, 0.86, 0.1], dir: n3(0.12, -0.55, 0.8), up: n3(0.1, 0.8, 0.55), pole: n3(0.6, -0.7, 0.3) },
    { p: [-0.12, 1.02, -0.3], dir: n3(0.05, 1, -0.08), up: n3(0.25, 0.1, -1), pole: n3(-0.9, -0.4, 0.1) }, o);
  const set = shieldOn(torso([0, -0.08, 0.03], [-0.2, 0.0, 0], [-0.18, 0, 0], [-0.1, 0, 0], [0.38, 0, 0]));
  const lean = shieldOn(torso([0, -0.06, 0.0], [-0.22, 0.0, 0], [-0.2, 0, 0], [-0.12, 0, 0], [0.45, 0, 0]));
  // the brake: the lead foot planted far forward, the body thrown back over the rear leg
  const brake = shieldOn(torso([0, -0.15, -0.04], [0.02, 0.1, 0], [0.04, 0.04, 0], [0.02, 0.04, 0], [0.05, -0.08, 0]));
  // standing up, the sword brought round the outside (its tip out to the right) to the front
  const up = at(torso([0, -0.08, 0.0], [0, 0.08, 0], [-0.02, -0.02, 0], [-0.02, -0.04, 0], [0.06, 0, 0]),
    { p: [0.4, 0.94, -0.08], dir: n3(0.85, -0.25, -0.45), up: n3(0.2, 1, 0), pole: n3(0.5, -0.8, 0.3) },
    { p: [-0.2, 0.98, -0.3], dir: n3(0.05, 1, 0.1), up: n3(-0.2, 0, -1), pole: n3(-0.7, -0.6, 0.4) });
  const arms = keyed([[0, RS], [0.11, set, easeOut], [0.125, lean, smooth], [0.45, lean, lin], [0.56, brake, easeOut], [0.78, up, smooth], [0.95, RS, smooth], [1.05, RS]]);
  // the run's torso rides on the keys inside the window, faded in and out at its ends
  const ph = (t: number) => (t - CHARGE[0]) / CHARGE_T;
  const inRun = (t: number) => smooth((t - CHARGE[0] + 0.02) / 0.04) * (1 - smooth((t - CHARGE[1] + 0.02) / 0.06));
  // the feet: from the stance onto the run's first touch-down, the strides, then the brake and home
  const run0 = runFeet(0), runEnd = runFeet(ph(CHARGE[1]));
  const FL_BRAKE = foot(-0.13, -0.42, 0.1, ANKLE_Y, 0.08), FR_BRAKE = foot(0.17, 0.3, -0.05, ANKLE_Y, -0.25);
  const R = steps([[CHARGE[1], runEnd.footR], [0.55, FR_BRAKE], [0.72, FR_BRAKE], [0.92, FR0]], 0.08);
  const L = steps([[CHARGE[1], runEnd.footL], [0.52, FL_BRAKE], [0.76, FL_BRAKE], [0.9, FL0]], 0.06);
  return (t: number): Pose => {
    const a = arms(t), w = inRun(t);
    let footR: Foot, footL: Foot;
    if (t < CHARGE[0]) {
      const k = smooth((t - 0.04) / (CHARGE[0] - 0.04));
      footR = mix(FR0, run0.footR, k);
      footL = mix(FL0, run0.footL, k);
      // the push-off: the left foot leaves the ground on an arc
      footL = { ...footL, p: [footL.p[0], Math.max(footL.p[1], ANKLE_Y + 0.08 * Math.sin(Math.PI * Math.min(1, k * 1.2)) * k), footL.p[2]] };
    } else if (t <= CHARGE[1]) {
      const f = runFeet(ph(t));
      footR = f.footR;
      footL = f.footL;
    } else {
      footR = R(t);
      footL = L(t);
    }
    if (w <= 0) return { ...a, footR, footL };
    const r = runTorso(ph(t), 0, 0);
    const add = (x: E, y: E): E => [x[0] + y[0] * w, x[1] + y[1] * w, x[2] + y[2] * w];
    return {
      ...a, footR, footL,
      hipsPos: [a.hipsPos[0] + r.hipsPos[0] * w, a.hipsPos[1] + r.hipsPos[1] * w, a.hipsPos[2]],
      hips: add(a.hips, [r.hips[0] + 0.08, r.hips[1] * 0.6, r.hips[2]]),
      spine: add(a.spine, [0, r.spine[1] * 0.5, 0]),
      chest: add(a.chest, [0, r.chest[1] * 0.4, r.chest[2]]),
    };
  };
}

// ---------------------------------------------- quake: the right knee high, the stamp, the crouch

function quake() {
  // onto the left leg: the hips over the left foot, the arms opening for balance
  const onLeft = at(torso([-0.07, -0.02, 0.0], [0.02, 0.05, -0.08], [0.02, 0, 0.05], [0.02, -0.04, 0.03], [0, 0, 0]),
    { p: [0.42, 1.0, -0.1], dir: n3(0.4, -0.2, -1), up: n3(0, 1, 0), pole: n3(0.6, -0.6, 0.4) },
    { p: [-0.32, 1.06, -0.2], dir: n3(-0.05, 1, 0.1), up: n3(-0.5, 0, -1), pole: n3(-0.8, -0.5, 0.3) });
  // the knee drawn up as high as it goes, the body upright over the standing leg, the arms wide and up
  const lift = at(torso([-0.08, 0.0, 0.02], [0.08, 0.05, -0.1], [0.06, 0, 0.06], [0.06, -0.04, 0.04], [-0.06, 0, 0]),
    { p: [0.5, 1.22, -0.02], dir: n3(0.6, 0.6, -0.5), up: n3(-0.3, 0.6, 0.6), pole: n3(0.7, -0.6, 0.4) },
    { p: [-0.38, 1.18, -0.16], dir: n3(-0.1, 1, 0.1), up: n3(-0.6, 0, -1), pole: n3(-0.8, -0.4, 0.4) });
  const top = P(lift, { hipsPos: [-0.08, 0.01, 0.02], spine: [0.08, 0, 0.06] });
  // the stamp lands: the knees give, the body drops and folds forward, the arms driven down and out
  const stamp = at(torso([-0.01, -0.17, 0.04], [-0.24, 0.02, 0], [-0.1, 0, 0], [-0.05, 0, 0], [0.34, 0, 0]),
    { p: [0.46, 0.78, -0.2], dir: n3(0.4, -0.35, -1), up: n3(0, 1, -0.3), pole: n3(0.6, -0.6, 0.4) },
    { p: [-0.36, 0.88, -0.3], dir: n3(-0.05, 1, 0.2), up: n3(-0.4, 0.1, -1), pole: n3(-0.8, -0.4, 0.3) });
  const deep = P(stamp, { hipsPos: [-0.01, -0.2, 0.05], hips: [-0.28, 0.02, 0], head: [0.4, 0, 0] });
  const rise = mix(deep, RS, 0.5);
  const body = keyed([
    [0, RS], [0.12, onLeft, smooth], [0.25, lift, easeOut], [0.34, top, smooth], [0.395, stamp, easeIn], [0.47, deep, easeOut],
    [0.62, deep, lin], [0.88, rise, smooth], [1.12, RS, smooth], [1.25, RS],
  ]);
  const FR_UP = foot(0.14, -0.4, -0.45, 0.5, -0.15), FR_TOP = foot(0.14, -0.38, -0.4, 0.52, -0.15);
  const FR_STAMP = foot(0.22, -0.06, 0, ANKLE_Y, -0.3), FL_W = foot(-0.2, -0.04, 0, ANKLE_Y, 0.3);
  // the right foot: a lift (not a step) up to the knee-high top, then straight down
  const R = (t: number): Foot => {
    if (t <= 0.1) return FR0;
    if (t <= 0.25) {
      const k = easeOut((t - 0.1) / 0.15);
      return mix(FR0, FR_UP, k);
    }
    if (t <= 0.34) return mix(FR_UP, FR_TOP, smooth((t - 0.25) / 0.09));
    if (t <= 0.395) return mix(FR_TOP, FR_STAMP, easeIn((t - 0.34) / 0.055));
    if (t <= 0.9) return FR_STAMP;
    return steps([[0.9, FR_STAMP], [1.1, FR0]])(t);
  };
  return onFeet(body, R, steps([[0, FL0], [0.4, FL0], [0.47, FL_W], [0.9, FL_W], [1.08, FL0]], 0.04));
}

// ------------------------------------------------------------------ the vanguard

const RA = READY.axe;
const AR0 = RA.footR, AL0 = RA.footL;

// ---------------------------------------------- heavy_cleave: the axe down the back, into the ground, wrenched out

function heavyCleave() {
  // up: the axe rises out to the right first (the hilt clear of the face), then overhead
  const lift = PM(mix(RA, P(RA, { ...TWO }), 1), {}, g([0.44, 1.4, -0.2], n3(0.3, 0.92, 0.25), n3(0.35, 0.1, -1), n3(0.9, -0.4, 0.1)));
  // wound up: both hands above the head, the head of the axe hanging down the back, the back arched
  const wound = PM(P(RA, { ...TWO, hipsPos: [0, -0.05, 0.07], hips: [0.06, -0.06, 0], spine: [0.1, -0.03, 0], chest: [0.12, -0.04, 0], head: [-0.12, 0.08, 0] }), {},
    g([0.14, 1.7, 0.04], n3(0.15, -0.35, 0.92), n3(0, 0.92, 0.35), n3(0.85, 0.15, -0.5)));
  const wound2 = PM(P(RA, { ...TWO, hipsPos: [0, -0.06, 0.08], hips: [0.07, -0.06, 0], spine: [0.11, -0.03, 0], chest: [0.13, -0.04, 0], head: [-0.13, 0.08, 0] }), {},
    g([0.14, 1.72, 0.05], n3(0.15, -0.4, 0.9), n3(0, 0.9, 0.4), n3(0.85, 0.15, -0.5)));
  // the downswing: straight up over the head, then level in front
  const over = PM(P(RA, { ...TWO, hipsPos: [0, -0.08, 0.02], hips: [-0.02, -0.02, 0], spine: [-0.02, 0, 0], chest: [0, 0, 0], head: [0.05, 0, 0] }), {},
    g([0.12, 1.78, -0.14], n3(0, 1, -0.2), n3(0, 0.2, -1), n3(0.9, 0.2, -0.3)));
  const level = PM(P(RA, { ...TWO, hipsPos: [0, -0.15, -0.04], hips: [-0.12, 0.02, 0], spine: [-0.1, 0, 0], chest: [-0.06, 0, 0], head: [0.22, 0, 0] }), {},
    g([0.12, 1.3, -0.46], n3(0, 0.1, -1), n3(0, -1, 0.1), n3(0.8, -0.3, 0.4)));
  // the bite: the blade in the ground in front, the body folded over a deep lunge
  // (the hand stays where the blade bit, in model space, while the body settles and tugs above it)
  const BITE = g([0.12, 0.68, -0.56], n3(-0.04, -0.5, -0.87), n3(0, -0.87, 0.5), n3(0.8, -0.3, 0.4));
  const planted = (o: Partial<Pose>) => ({ ...PM(P(RA, { ...TWO, ...o }), {}, BITE), minY: 0.006, snap: 1 });
  const bite = planted({ hipsPos: [0, -0.24, -0.02], hips: [-0.24, 0.04, 0], spine: [-0.3, 0, 0], chest: [-0.16, 0, 0], head: [0.5, 0, 0] });
  const sunk = planted({ hipsPos: [0, -0.25, -0.01], hips: [-0.25, 0.04, 0], spine: [-0.31, 0, 0], chest: [-0.16, 0, 0], head: [0.52, 0, 0] });
  // a first tug on the stuck haft, then the wrench: up and back
  const tug = planted({ hipsPos: [0, -0.22, 0.01], hips: [-0.22, 0.04, 0], spine: [-0.28, 0, 0], chest: [-0.14, 0, 0], head: [0.46, 0, 0] });
  const pull = PM(P(RA, { ...TWO, hipsPos: [0, -0.12, 0.05], hips: [-0.06, 0.02, 0], spine: [-0.03, 0, 0], chest: [0, 0, 0], head: [0.15, 0, 0] }), {},
    g([0.16, 1.12, -0.34], n3(0, 0.3, -0.95), n3(0, -0.95, -0.3), n3(0.8, -0.4, 0.4)));
  const body = keyedA([
    [0, RA], [0.1, lift, smooth], [0.22, wound, smooth], [0.27, wound2, smooth], [0.3, over, easeIn], [0.315, level, lin], [0.33, bite, lin],
    [0.42, sunk, easeOut], [0.7, tug, smooth], [0.9, pull, smooth], [1.2, mix(pull, RA, 0.6), smooth], [1.45, RA, smooth], [1.55, RA],
  ]);
  const FL_DEEP = foot(-0.16, -0.48, 0, ANKLE_Y, 0.1), FR_DEEP = foot(0.17, 0.26, -0.1, ANKLE_Y, -0.3), FR_B = foot(0.16, 0.16, 0, ANKLE_Y, -0.25);
  return bitten(onFeet(body,
    steps([[0, AR0], [0.16, FR_B], [0.28, FR_B], [0.34, FR_DEEP], [0.9, FR_DEEP], [1.3, AR0]]),
    steps([[0, AL0], [0.24, AL0], [0.33, FL_DEEP], [0.92, FL_DEEP], [1.2, AL0]], 0.08)), 0.33, 0.7);
}

// ---------------------------------------------- triple_cleave: three turns, the axe out right, a hit each turn

const TC_CONTACT = [0.35, 0.65, 0.95];
/** the turn rate between the contacts: one turn per hit interval */
const TC_W = TAU / 0.3;
/** the axe is out in front (+X turned to −Z) at hips yaw π/2 + 2πk: each contact */
const tcKnots: [t: number, y: number, v: number][] = [
  [0, 0, 0], [0.2, -0.35, 0], [0.35, Math.PI / 2, TC_W], [0.65, Math.PI / 2 + TAU, TC_W], [0.95, Math.PI / 2 + 2 * TAU, TC_W], [1.4, 3 * TAU, 0],
];
/** cubic Hermite through the knots (a monotone turn after the coil) */
function tcYaw(t: number): number {
  const K = tcKnots;
  if (t >= K[K.length - 1][0]) return K[K.length - 1][1];
  let i = 0;
  while (t > K[i + 1][0]) i++;
  const [t0, y0, v0] = K[i], [t1, y1, v1] = K[i + 1], h = t1 - t0, s = (t - t0) / h;
  if (i === 0) return y0 + (y1 - y0) * smooth(s);
  const s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * y0 + (s3 - 2 * s2 + s) * h * v0 + (-2 * s3 + 3 * s2) * y1 + (s3 - s2) * h * v1;
}

function tripleCleave() {
  const outB = P(RA, { ...ONE, hipsPos: [0, -0.1, 0.02], spine: [-0.06, -0.04, 0], chest: [-0.04, -0.06, 0], head: [0.1, 0, 0] });
  const out = PM(outB, {}, g([0.58, 1.08, -0.16], n3(0.55, 0.1, -1), n3(-1, 0, -0.6), n3(0.2, -1, 0.3)));
  const lowB = P(RA, { ...ONE, hipsPos: [0, -0.13, 0.02], spine: [-0.09, -0.04, 0], chest: [-0.05, -0.06, 0], head: [0.13, 0, 0] });
  const low = PM(lowB, {}, g([0.6, 1.0, -0.14], n3(0.6, 0.0, -1), n3(-1, 0, -0.6), n3(0.2, -1, 0.3)));
  const tip = PM(mix(RA, outB, 0.3), {}, g([0.36, 1.22, -0.36], n3(0.35, 0.75, -0.55), n3(0.3, -0.5, -0.8), n3(0.7, -0.6, 0.3)));
  const arms = keyedA([
    [0, RA], [0.12, tip, smooth], [0.28, out, smooth],
    [0.35, low, smooth], [0.5, out, smooth], [0.65, low, smooth], [0.8, out, smooth], [0.95, low, smooth], [1.1, out, smooth],
    [1.45, mix(out, RA, 0.4), smooth], [1.82, RA, smooth], [1.95, RA],
  ]);
  // pivot on the left foot: the hips and the right foot orbit it, the right foot stepping round each turn
  const piv = AL0.p;
  const orbit = (x: number, z: number, F: number): [number, number] => {
    const c = Math.cos(F), s = Math.sin(F), dx = x - piv[0], dz = z - piv[2];
    return [piv[0] + dx * c + dz * s, piv[2] - dx * s + dz * c];
  };
  return (t: number): Pose => {
    const a = arms(t), H = tcYaw(t), F = Math.max(0, H);
    // the chest leads the hips while they speed up, and is square again as they stop
    const C = t < 0.2 ? -0.3 * easeOut(t / 0.2) : t < 1.4 ? lerp(-0.3, 0.18, smooth((t - 0.2) / 0.12)) * (1 - smooth((t - 1.1) / 0.3)) : 0;
    // the right foot is off the ground through each half turn and down as the body faces forward
    const spinning = t > 0.2 && t < 1.4, air = spinning ? Math.abs(Math.sin(F / 2)) * (1 - smooth((t - 1.2) / 0.2)) : 0;
    const [hx, hz] = orbit(a.hipsPos[0], a.hipsPos[2], F);
    const [rx, rz] = orbit(AR0.p[0], AR0.p[2], F);
    const footR: Foot = { p: [rx, AR0.p[1] + 0.09 * air, rz], pitch: -0.25 * air, yaw: AR0.yaw + F, knee: a.hips[1] + F + AR0.yaw * 0.7 };
    const ball = spinning ? smooth((t - 0.2) / 0.06) * (1 - smooth((t - 1.3) / 0.1)) : 0;
    const footL: Foot = { p: [piv[0], piv[1] + 0.014 * ball, piv[2]], pitch: -0.14 * ball, yaw: AL0.yaw + F, knee: a.hips[1] + F + AL0.yaw * 0.7 };
    return {
      ...a,
      hipsPos: [hx, a.hipsPos[1] + 0.025 * air, hz],
      hips: [a.hips[0], a.hips[1] + H, a.hips[2]],
      spine: [a.spine[0], a.spine[1] + C * 0.45, a.spine[2]],
      chest: [a.chest[0], a.chest[1] + C * 0.55, a.chest[2]],
      footR, footL,
    };
  };
}

// ---------------------------------------------- leap_strike: the spike's leapPose on the 1.1 s timeline
// Crouch 0 → 0.105 (the axe drawn low behind the right hip), the launch, the flight 0.105 → 0.40 (the
// knees tucked, the back arched, the axe swung up the right side and cocked behind the head by ~0.22, a
// hang), the downswing over the last 120 ms (straight up, level, the bite) slamming the ground at 0.40,
// the compression, a beat on the planted axe, the axe lifted out and READY by 1.05. The pelvis arc is not
// in the clip: Task 20 lifts the whole body (`motion`) by up to 1.1 m over the dash window [0.105, 0.40].
// Task 34: the slam moved from 0.55 to 0.40 with end_add_ms 150 → 0. The rise to cocked is the 0.445 s
// flight's scaled by LEAP_K; the downswing keeps its 120 ms (a quicker one leaves the ground and
// clearance passes, smoothed over ±40 ms, still lifting the axe at the slam), so the hang is shorter.

/** the flight [take-off, touch-down] (s): the visual dash window of tuning anim.visual_dash.leap_strike */
export const LEAP_AIR = [0.105, 0.4] as const;
/** the flight's beats relative to the authored 0.445 s flight */
const LEAP_K = (LEAP_AIR[1] - LEAP_AIR[0]) / 0.445;
const HIP_Y = INFANTRY_BONES.find((b) => b.name === 'thighR')!.at[1];

/** the flight's torso and feet at clip time t ∈ [take-off, touch-down] (the spike's, the arc taken out) */
function leapFlight(t: number): Pick<Pose, 'hipsPos' | 'hips' | 'spine' | 'chest' | 'head' | 'footR' | 'footL'> {
  const [a0, a1] = LEAP_AIR, fl = a1 - a0, K = LEAP_K;
  const ft = Math.min(fl, Math.max(0, t - a0)), u = ft / fl;
  // the hips sink to the landing height over the last quarter
  const hy = lerp(0, -0.2, smooth((u - 0.75) / 0.25));
  const s = clamp01((ft - (fl - 0.12)) / 0.12);
  // the pelvis pitched forward in the hang, the back arched against it; folding over the axe in the downswing
  const arch = smooth((ft - 0.08 * K) / (0.12 * K)) * (1 - smooth((ft - (fl - 0.12)) / 0.05));
  const tuck = smooth(ft / (0.12 * K)) * (1 - smooth((u - 0.72) / 0.22));
  const bend = smooth(s);
  const hz = lerp(0, -0.04, u);
  // the knees up and the shins tucked through the hang, reaching for the ground at the end
  const Hy = HIP_Y + hy, land = smooth((u - 0.72) / 0.28), reach = Math.max(ANKLE_Y, Hy - 0.55);
  return {
    hipsPos: [0, hy, hz],
    hips: [lerp(lerp(-0.05, -0.38, tuck), -0.15, Math.max(bend, land)), 0, 0],
    spine: [lerp(lerp(-0.1, 0.08, arch), -0.4, bend), 0, 0],
    chest: [lerp(lerp(0, 0.1, arch), -0.2, bend), 0, 0],
    head: [lerp(lerp(0.1, 0.2, arch), 0.55, bend), 0, 0],
    footR: { p: [lerp(0.12, 0.14, land), lerp(lerp(ANKLE_Y + 0.05, Hy - 0.33, tuck), reach, land), lerp(lerp(0.05, hz - 0.06, tuck), 0.14, land)], pitch: lerp(-0.7, 0, land) + tuck * -0.25, yaw: lerp(0, -0.15, land) },
    footL: { p: [lerp(-0.12, -0.14, land), lerp(lerp(ANKLE_Y + 0.05, Hy - 0.26, tuck), reach, land), lerp(lerp(-0.05, hz - 0.17, tuck), -0.2, land)], pitch: lerp(-0.7, 0, land) + tuck * -0.3, yaw: lerp(0, 0.1, land) },
  };
}

function leapStrike() {
  const [a0, a1] = LEAP_AIR, K = LEAP_K;
  // the crouch's body: the off arm forward for balance, the left hand off the haft
  const CROUCH_B = P(RA, {
    hipsPos: [0, -0.26, 0.05], hips: [-0.2, 0, 0], spine: [-0.3, 0, 0], chest: [-0.05, 0, 0], head: [0.5, 0, 0],
    offOnMain: { at: 0.21, w: 0 }, upperArmL: [0.95, 0, -0.15], forearmL: [0.55, 0, 0],
  });
  // the axe taken out to the right side, then drawn back low beside the right hip (the head out right,
  // level). These holds are in the chest frame: the hand kept a forearm's length from the shoulder
  // (0.31, 1.31, 0), as a hand at the shoulder leaves the elbow (and the axe riding the forearm) unaimed
  const CROUCH = P(CROUCH_B, { main: g([0.52, 1.14, -0.12], n3(0.8, 0.4, 0.45), n3(0.2, -0.45, -0.85), n3(0.6, 0.1, 0.8)) });
  // a flight key: the hold (chest frame, as the spike's) on the flight's torso at that moment
  const fk = (t: number, main: Partial<Hold>, at: number): [number, Pose] => [t, P(RA, { ...leapFlight(t), offOnMain: { at, w: 1 }, main })];
  // (not the spike's: the axe rises out at the right side, tilted out clear of the head, so it never
  // crosses the face; RISE takes the head out right and up from the hip on the way)
  const LAUNCH = fk(a0, g([0.52, 1.35, -0.25], n3(0.7, 0.65, 0.05), n3(0.3, -0.1, -1), n3(0.9, -0.4, 0.1)), 0.18);
  // the haft tipped back over the right shoulder, the head still up and out right, on its way to cocked
  const OVER = fk(a0 + 0.085 * K, g([0.4, 1.62, -0.1], n3(0.35, 0.7, 0.6), n3(0.1, 0.65, -0.75), n3(0.9, -0.1, -0.3)), 0.16);
  // cocked: both hands above the right side of the head, the head of the axe hanging down behind it
  const COCKED_H = g([0.17, 1.68, -0.02], n3(0.18, -0.42, 0.89), n3(0, 0.9, 0.42), n3(0.85, 0.1, -0.5));
  const COCKED = fk(a0 + 0.17 * K, COCKED_H, 0.13), HANG = fk(a1 - 0.12, { ...COCKED_H, p: [0.17, 1.69, -0.01] }, 0.13);
  // the downswing passes straight up over the head, then level in front, then the bite
  const SW_UP = fk(a1 - 0.08, g([0.1, 1.78, -0.12], n3(0, 1, -0.15), n3(0, 0.15, -1), n3(0.85, 0.15, -0.5)), 0.16);
  const SW_FWD = fk(a1 - 0.04, g([0.1, 1.42, -0.42], n3(0, 0.05, -1), n3(0, -1, 0.05), n3(0.85, -0.2, -0.3)), 0.18);
  // the landing (the spike's LAND), and the compression on the planted axe
  const SLAM = P(RA, {
    hipsPos: [0, -0.2, -0.04], hips: [-0.15, 0.03, 0], spine: [-0.4, 0.03, 0], chest: [-0.2, 0.03, 0], head: [0.55, 0, 0],
    footR: foot(0.14, 0.14, 0, ANKLE_Y, -0.15), footL: foot(-0.14, -0.2, 0, ANKLE_Y, 0.1),
    offOnMain: { at: 0.18, w: 1 }, main: g([0.1, 1.08, -0.33], n3(0, 0.3, -0.95), n3(0, -0.95, -0.3), n3(0.8, -0.4, 0.4)), minY: 0.006, snap: 1,
  });
  const COMPRESS = P(SLAM, { hipsPos: [0, -0.36, -0.05], spine: [-0.5, 0.03, 0], head: [0.62, 0, 0], main: { p: [0.1, 1.04, -0.31] } });
  // a beat on the planted axe, then it is lifted out
  const BEAT = P(COMPRESS, { hipsPos: [0, -0.33, -0.05] });
  const LIFT = P(COMPRESS, { hipsPos: [0, -0.27, -0.04], spine: [-0.35, 0.03, 0], minY: 0.12, snap: 0, main: { p: [0.1, 1.12, -0.3] } });
  const body = keyedA([
    [0, RA], [0.07, CROUCH, smooth], [...LAUNCH, lin],
    [...OVER, easeOut], [...COCKED, smooth], [...HANG, smooth], [...SW_UP, easeIn], [...SW_FWD, lin], [a1, SLAM, lin],
    // after the slam: the compression and the beat as before (from a1), a longer lift out to READY
    [a1 + 0.12, COMPRESS, easeOut], [a1 + 0.21, BEAT, smooth], [a1 + 0.36, LIFT, smooth], [1.05, RA, smooth], [1.1, RA],
  ]);
  const FR = SLAM.footR, FL = SLAM.footL;
  const afterR = steps([[a1, FR], [a1 + 0.36, FR], [1.02, AR0]]), afterL = steps([[a1, FL], [a1 + 0.38, FL], [1.04, AL0]]);
  return bitten((t: number): Pose => {
    const a = body(t);
    if (t <= a0) {
      // the crouch's feet at shoulder width, then onto the toes for the launch
      const k = smooth((t - 0.06) / (a0 - 0.06)), s = smooth(t / 0.06);
      const fR = mix(foot(0.14, 0.05, 0, ANKLE_Y, -0.15), foot(0.12, 0.05, -0.7, ANKLE_Y + 0.05), k);
      const fL = mix(foot(-0.14, -0.05, 0, ANKLE_Y, 0.15), foot(-0.12, -0.05, -0.7, ANKLE_Y + 0.05), k);
      return { ...a, footR: mix(AR0, fR, s), footL: mix(AL0, fL, s) };
    }
    if (t >= a1) return { ...a, footR: afterR(t), footL: afterL(t) };
    return { ...a, ...leapFlight(t) };
  }, a1, a1 + 0.25);
}

// ------------------------------------------------------------------ the casters (staff)

const SR0 = RST.footR, SL0 = RST.footL;
/** v turned about model Y by a (+ turns left) */
const rotY = (v: V3, a: number): V3 => [v[0] * Math.cos(a) + v[2] * Math.sin(a), v[1], -v[0] * Math.sin(a) + v[2] * Math.cos(a)];
/** a unit vector square to d, as near world up as can be (the staff's roll) */
const upOf = (d: V3): V3 => n3(-d[1] * d[0], 1 - d[1] * d[1], -d[1] * d[2]);
/** a torso turned by `yaw` (hips, spine and chest share it) and leaning by `lean` (x − forward), the head kept on the target */
const turned = (yaw: number, lean: number, hipsPos: V3, look = 0.6): Torso =>
  torso(hipsPos, [lean * 0.4, yaw * 0.45, 0], [lean * 0.35, yaw * 0.25, 0], [lean * 0.25, yaw * 0.3, 0], [-lean * 0.7 + 0.04, -yaw * look, 0]);
/** a staff pose: this torso, the staff hand held in the CHEST frame (rest-model coordinates) */
const staffIn = (t: Torso, p: V3, dir: V3, pole: V3, o: Partial<Pose> = {}): Pose => P(RST, { ...t, ...o, main: { p, dir, up: upOf(dir), pole } });
/** the same with the staff hand given in MODEL space (stored in the chest frame of the pose) */
const staffAt = (t: Torso, p: V3, dir: V3, pole: V3, o: Partial<Pose> = {}): Pose => PM(P(RST, { ...t, ...o }), {}, { p, dir, up: upOf(dir), pole });

// ---------------------------------------------- inferno: the staff drawn back over the right shoulder, a wide sweep left to right

function inferno() {
  // lifted out at the right side on the way back, the left hand coming up to aim
  const rise = staffIn(turned(-0.2, 0.02, [0, -0.05, 0.02]), [0.4, 1.3, -0.04], n3(0.05, 1, 0.25), n3(0.9, -0.4, 0.1), free([0.7, 0, -0.3], [0.4, 0, 0]));
  // drawn back: the hand cocked above the right shoulder, the staff's head down behind it, the chest
  // coiled right and leaning back; the left arm thrown forward at the target
  const drawn = staffIn(turned(-0.45, 0.08, [0, -0.08, 0.04], 0.75), [0.36, 1.46, 0.1], n3(0.15, 0.45, 0.88), n3(0.6, -0.4, -0.7),
    free([1.35, 0, -0.2], [0.15, 0, 0]));
  const tense = staffIn(turned(-0.5, 0.1, [0, -0.1, 0.05], 0.75), [0.36, 1.47, 0.12], n3(0.15, 0.42, 0.9), n3(0.6, -0.4, -0.7),
    free([1.4, 0, -0.18], [0.12, 0, 0]));
  // over the top: the staff upright beside the head as the chest unwinds
  const over = staffIn(turned(0.05, -0.02, [0, -0.1, 0.0]), [0.34, 1.42, -0.2], n3(-0.12, 1, -0.3), n3(0.9, -0.4, 0.1), free([0.9, 0, -0.5], [0.3, 0, 0]));
  // the sweep: the staff level-ish at the target, carried round by the body (and the arm at the left end)
  const sweep = (yaw: number, arm: number, low: number) =>
    staffIn(turned(yaw, -0.08, [0, -0.1 - low, -0.04], 0.7), rotY([0.3, 1.2, -0.42], arm * 0.6), rotY(n3(0, 0.28, -0.96), arm), n3(0.8, -0.5, 0.3),
      free([0.25, 0, -1.0], [0.4, 0, 0]));
  const left = sweep(0.35, 0.35, 0), mid = sweep(-0.15, 0.1, 0.02), right = sweep(-0.75, -0.05, 0.03), linger = sweep(-0.8, -0.08, 0.04);
  const body = keyed([
    [0, RST], [0.2, rise, easeOut], [0.38, drawn, smooth], [0.44, tense, smooth], [0.47, over, easeIn], [0.5, left, lin],
    [0.55, mid, lin], [0.65, right, easeOut], [0.85, linger, smooth], [1.15, mix(linger, RST, 0.45), smooth], [1.6, RST, smooth], [1.7, RST],
  ]);
  const FL_F = foot(-0.16, -0.26, 0, ANKLE_Y, 0.1), FR_B = foot(0.2, 0.14, 0, ANKLE_Y, -0.4);
  return onFeet(body,
    steps([[0, SR0], [0.12, SR0], [0.3, FR_B], [1.2, FR_B], [1.48, SR0]]),
    steps([[0, SL0], [0.3, SL0], [0.46, FL_F], [1.15, FL_F], [1.42, SL0]]));
}

// ---------------------------------------------- ice_field: two-handed overhead, the staff driven down, kneeling on the right knee

/**
 * rad the robe panels spread out round the kneel (a long robe would otherwise stand the kneel up off the
 * ground): the least that lets the hips down to −0.30, so the hem rests on the ground in a cone rather than
 * standing out flat (fix round 1: 1.6 read as horizontal boards)
 */
export const ICE_FLARE = 1.2;

function iceField() {
  // both hands take the shaft in front (the left below the right)
  const take = staffIn(turned(0, 0, [0, -0.05, 0.02]), [0.12, 1.22, -0.3], n3(0, 1, 0.05), n3(0.8, -0.5, 0.2), two(0.24));
  // raised: both hands up before the face, the staff upright, the butt lifted off the ground; the body up tall
  const raised = staffIn(turned(0, 0.06, [0, 0.0, 0.03]), [0.06, 1.58, -0.27], n3(0, 1, 0.12), n3(0.85, -0.4, 0.2), two(0.24));
  const top = staffIn(turned(0, 0.08, [0, 0.01, 0.04]), [0.06, 1.6, -0.26], n3(0, 1, 0.14), n3(0.85, -0.4, 0.2), two(0.24));
  // the drive: dropping, the staff on its way down
  const drop = staffAt(turned(0, -0.12, [0, -0.2, 0.05]), [0.06, 1.1, -0.38], n3(0, 1, 0.08), n3(0.8, -0.5, 0.2), { ...two(0.24), skirt: 0.1 });
  // struck: kneeling on the right knee, the butt driven into the ground in front, leaning over the staff;
  // the robe spread round the kneel
  const kneel = (k: number, lean: number) => ({
    ...staffAt(turned(0, lean, [0, -0.36 - 0.01 * k, 0.06]), [0.05, 0.84 + 0.02 * k, -0.42], n3(0, 1, 0.06), n3(0.8, -0.5, 0.2), { ...two(0.22), skirt: 0.1 }),
    minY: 0.004, snap: 1,
  });
  const struck = kneel(0, -0.28), held = kneel(1, -0.24), look = kneel(1, -0.16);
  const rising = staffAt(turned(0, -0.08, [0, -0.16, 0.05]), [0.1, 1.02, -0.32], n3(0, 1, 0.04), n3(0.8, -0.5, 0.2), two(0.24));
  const body = keyed([
    [0, RST], [0.2, take, easeOut], [0.42, raised, smooth], [0.56, top, smooth], [0.585, drop, easeIn], [0.61, struck, easeIn],
    [0.75, held, easeOut], [1.05, look, smooth], [1.32, rising, smooth], [1.58, RST, smooth], [1.65, RST],
  ]);
  // the right foot back onto its toes for the kneel, the left forward flat
  const FR_K: Foot = { p: [0.13, ANKLE_Y + 0.07, 0.54], pitch: -1.3, yaw: -0.05 }, FL_K = foot(-0.15, -0.34, 0.05, ANKLE_Y, 0.08);
  const FR_S = foot(0.15, 0.1, 0, ANKLE_Y, -0.1);
  const feet = bitten(onFeet(body,
    steps([[0, SR0], [0.4, SR0], [0.52, FR_S], [0.6, FR_K], [1.1, FR_K], [1.36, FR_S], [1.58, SR0]], 0.04),
    steps([[0, SL0], [0.42, SL0], [0.58, FL_K], [1.25, FL_K], [1.52, SL0]])), 0.65, 1.1);
  // the robe spreads round the kneel on the ground as the body drops, and gathers again as it rises
  const flare = (t: number) => ICE_FLARE * (t < 0.7 ? smooth((t - 0.52) / 0.08) : 1 - smooth((t - 1.1) / 0.3));
  return (t: number): Pose => ({ ...feet(t), flare: flare(t) });
}

// ---------------------------------------------- storm: the staff raised to the sky, a jolt at each of the three strikes

const STORM_HITS = [0.7, 1.0, 1.3];
/** the jolt at a strike: 0 → 1 (down) in 20 ms, back to 0 by 60 ms */
function jolt(t: number): number {
  for (const c of STORM_HITS) {
    const u = t - c;
    if (u > 0 && u < 0.06) return u < 0.02 ? easeOut(u / 0.02) : 1 - smooth((u - 0.02) / 0.04);
  }
  return 0;
}

function storm() {
  const rise = staffIn(turned(0, 0.02, [0, -0.02, 0.02]), [0.4, 1.36, -0.06], n3(-0.02, 1, 0.02), n3(0.9, -0.4, 0.2), free([0.4, 0, -0.6], [0.3, 0, 0]));
  // raised: the staff straight up at arm's length, the face turned up, the left arm open to the sky
  const sky = (lift: number, arch: number) => staffIn(torso([0, -0.03 + lift * 0.02, 0.03], [0.02, 0, 0], [0.04 + arch, 0, 0], [0.04 + arch, 0, 0], [0.3 + arch, 0, 0]),
    [0.3, 1.8 + lift * 0.03, -0.08], n3(-0.1, 1, 0.02), n3(0.9, -0.2, 0.3), free([2.3, 0, -0.45], [0.25, 0, 0]));
  const raised = sky(0, 0.02), up = sky(1, 0.05), hold = sky(0.6, 0.04);
  const body = keyed([
    [0, RST], [0.22, rise, easeOut], [0.48, raised, smooth], [0.6, up, smooth], [0.85, hold, smooth], [1.15, up, smooth], [1.4, hold, smooth],
    [1.6, hold, lin], [1.95, mix(hold, RST, 0.55), smooth], [2.3, RST, smooth], [2.4, RST],
  ]);
  const FR_W = foot(0.2, 0.08, 0, ANKLE_Y, -0.25), FL_W = foot(-0.2, -0.12, 0, ANKLE_Y, 0.2);
  const feet = onFeet(body,
    steps([[0, SR0], [0.12, SR0], [0.3, FR_W], [1.95, FR_W], [2.25, SR0]]),
    steps([[0, SL0], [0.2, SL0], [0.38, FL_W], [1.9, FL_W], [2.2, SL0]]));
  return (t: number): Pose => {
    const p = feet(t), j = jolt(t);
    if (!j) return p;
    // the bolt runs down the staff: the hand driven down 8 cm, the knees giving, the head flinching
    return {
      ...p, main: { ...p.main, p: [p.main.p[0], p.main.p[1] - 0.08 * j, p.main.p[2]] },
      hipsPos: [p.hipsPos[0], p.hipsPos[1] - 0.025 * j, p.hipsPos[2]], head: [p.head[0] - 0.12 * j, p.head[1], p.head[2]],
    };
  };
}

// ------------------------------------------------------------------ the ranger (bow)

const BR0 = BOW_R.footR, BL0 = BOW_R.footL;
const BFR_D = foot(0.2, 0.16, 0, ANKLE_Y, -0.65), BFL_D = foot(-0.12, -0.16, 0, ANKLE_Y, -0.2);

/**
 * Leaning back `th` rad (+ = back), the most of it from the pelvis rocked back over the planted feet and at most
 * `spineMax` from the spine: the quiver rides the chest, so a lean taken at the waist alone swings its lower end
 * forward through the hips (fix round 1). `fwd` m pushes the hips forward, over the feet.
 */
function rockedBack(p: Pose, th: number, spineMax: number, fwd = 0): Pose {
  const s = Math.sign(th) * Math.min(Math.abs(th), spineMax);
  const hq = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), th - s).multiply(eq(p.hips));
  const e = new THREE.Euler().setFromQuaternion(hq, 'YXZ');
  return tiltedBack({ ...p, hips: [e.x, e.y, e.z] }, s, fwd);
}
/** rad of a back lean the spine may take before the quiver's foot comes into the hips */
const SPINE_MAX = 0.1;

// ---------------------------------------------- arrow_rain: the bow aimed straight up, loosed in a burst

function arrowRain() {
  const UP = 0.8;
  const lean = (p: Pose, k = 1) => rockedBack({ ...p, head: [p.head[0] - 0.3 * k, p.head[1], p.head[2]] }, UP * k, SPINE_MAX, 0.05 * k);
  const nock = drawn(torso([0, -0.05, 0.02], [0, -0.3, 0], [0, -0.1, 0], [0, -0.12, 0], [0.02, 0.5, 0]), [-0.12, 1.3, -0.5], [0.06, 1.3, -0.28]);
  // drawn high: the bow above the brow, the arrow tipped up ~45° on the chest; the lean back takes it to the sky
  const bow: V3 = [-0.12, 1.58, -0.5];
  const full = drawn(SIDE(0, 0.02), bow, [0.03, 1.3, -0.16]);
  const loose = drawn(SIDE(0, 0.02), bow, [0.1, 1.28, -0.08]);
  const renock = drawn(SIDE(0, 0.02), bow, [-0.01, 1.36, -0.26]);
  const body = keyedB([
    [0, BOW_R], [0.14, nock, easeOut], [0.45, lean(full), smooth],
    // the burst: the string hand pumps back to the string and looses, twice more
    [0.5, lean(loose), easeOut, 'hold'], [0.525, lean(renock), lin, 'hold'], [0.55, lean(loose), lin, 'hold'], [0.575, lean(renock), lin, 'hold'],
    [0.6, lean(loose), easeOut, 'hold'], [0.72, lean(loose, 0.95), smooth, 'hold'],
    [0.9, mix(lean(loose, 0.5), quiver(0, FRONT), 0.3), smooth], [1.1, quiver(0, FRONT), smooth], [1.25, quiver(0.06, FRONT), easeOut], [1.4, BOW_R, smooth],
  ]);
  return onFeet(body,
    steps([[0, BR0], [0.16, BFR_D], [0.95, BFR_D], [1.32, BR0]]),
    steps([[0, BL0], [0.18, BFL_D], [0.98, BFL_D], [1.34, BL0]]));
}

// ---------------------------------------------- piercing_arrow: a deep crouched draw, the loose kicks the body back

function piercingArrow() {
  const nock = drawn(torso([0, -0.12, 0.03], [-0.04, -0.35, 0], [0, -0.1, 0], [0, -0.14, 0], [0.06, 0.6, 0]), [-0.12, 1.18, -0.52], [0.06, 1.16, -0.3]);
  // the deep draw: sunk low on a wide stance, the string drawn past the cheek
  const crouch = SIDE(0.02, 0.24);
  const full = drawn(crouch, [-0.05, 1.12, -0.6], [0.08, 1.16, -0.08]);
  const loose = drawn(crouch, [-0.05, 1.12, -0.61], [0.18, 1.2, 0.04]);
  // the recoil: the body thrown back from the hips (the spine bends little), the hips rising a little
  const recoil = rockedBack(drawn(SIDE(0, 0.2), [-0.06, 1.15, -0.6], [0.2, 1.22, 0.06]), 0.38, SPINE_MAX, -0.04);
  const follow = rockedBack(drawn(SIDE(0, 0.18), [-0.06, 1.16, -0.6], [0.2, 1.23, 0.06]), 0.26, SPINE_MAX, -0.03);
  const body = keyedB([
    [0, BOW_R], [0.08, nock, easeOut], [0.25, full, smooth], [0.3, loose, easeOut, 'hold'], [0.36, recoil, easeOut, 'hold'], [0.4, follow, smooth, 'hold'],
    [0.6, mix(follow, quiver(0, FRONT), 0.4), smooth], [0.74, quiver(0, FRONT), smooth], [0.85, quiver(0.06, FRONT), easeOut], [0.95, BOW_R, smooth],
  ]);
  const FR_W = foot(0.26, 0.28, 0, ANKLE_Y, -0.75), FL_W = foot(-0.13, -0.26, 0, ANKLE_Y, -0.2), FL_BACK = foot(-0.13, -0.16, 0, ANKLE_Y, -0.2);
  return onFeet(body,
    steps([[0, BR0], [0.14, FR_W], [0.62, FR_W], [0.9, BR0]]),
    steps([[0, BL0], [0.16, FL_W], [0.31, FL_W], [0.4, FL_BACK], [0.66, FL_BACK], [0.9, BL0]]));
}

// ------------------------------------------------------------------ the infiltrator (twin daggers)

const DR0 = RD.footR, DL0 = RD.footL;

// ---------------------------------------------- hide: sunk low, the arms wrapped round the body

function hide() {
  const tuck = dAt(torso([0, -0.14, 0.04], [-0.2, 0.0, 0], [-0.06, 0, 0], [-0.04, 0, 0], [0.2, 0, 0]),
    dh([0.12, 1.0, -0.26], n3(-0.6, -0.2, 0.7), n3(0.8, -0.5, 0.3)),
    dh([-0.12, 1.02, -0.26], n3(0.5, -0.6, 0.6), n3(-0.8, -0.5, 0.3)));
  // low: hips sunk, the back rounded over, the right hand round to the left flank and the left round to
  // the right, the blades laid back along the sides; the head ducked
  const low = (k: number) => dAt(torso([0, -0.27 - 0.02 * k, 0.07], [-0.45, 0, 0], [-0.12, 0, 0], [-0.1, 0, 0], [0.42 + 0.06 * k, 0, 0]),
    dh([-0.1, 0.92, -0.24], n3(-0.5, -0.1, 0.85), n3(0.7, -0.6, 0.3)),
    dh([0.1, 0.98, -0.24], n3(0.5, -0.5, 0.7), n3(-0.7, -0.6, 0.3)), { skirt: SIT_SKIRT });
  const body = keyedD([[0, RD], [0.16, tuck, easeOut], [0.4, low(0), smooth], [0.56, low(1), smooth], [0.82, mix(low(1), RD, 0.6), smooth], [0.9, RD, smooth]]);
  const FR_C = foot(0.19, 0.1, 0, ANKLE_Y, -0.3), FL_C = foot(-0.17, -0.1, 0, ANKLE_Y, 0.3);
  return onFeet(body,
    steps([[0, DR0], [0.08, DR0], [0.24, FR_C], [0.6, FR_C], [0.86, DR0]]),
    steps([[0, DL0], [0.14, DL0], [0.3, FL_C], [0.62, FL_C], [0.88, DL0]]));
}

// ---------------------------------------------- ambush: both daggers raised crossed, stabbed down forward crossing

function ambush() {
  const gather = dAt(torso([0, -0.16, 0.05], [-0.25, 0.05, 0], [-0.06, 0, 0], [-0.04, 0, 0], [0.25, 0, 0]),
    dh([0.3, 0.86, -0.14], n3(0.2, 0.3, -1), n3(0.8, -0.4, 0.4)),
    dh([-0.3, 0.86, -0.12], n3(-0.3, -1, -0.1), n3(-0.8, -0.4, 0.4)));
  // raised crossed: the wrists crossed above the brow, the blades fanned up and forward
  const raised = (k: number) => dAt(torso([0, -0.06 + 0.02 * k, 0.04], [0.04, 0, 0], [0.06 + 0.02 * k, 0, 0], [0.06, 0, 0], [-0.04, 0, 0]),
    dh([-0.1, 1.5 + 0.02 * k, -0.24], n3(0.4, 0.6, -0.7), n3(0.9, 0.2, 0.2)),
    dh([0.1, 1.47 + 0.02 * k, -0.22], n3(-0.3, 0.2, -1), n3(-0.9, 0.2, 0.2)));
  // the stab: a lunge, both fists driven down in front, still crossed, the blades forward-down
  const stab = (k: number) => dAt(torso([0, -0.2 - 0.03 * k, -0.12], [-0.26 - 0.04 * k, 0, 0], [-0.14 - 0.04 * k, 0, 0], [-0.08, 0, 0], [0.4 + 0.06 * k, 0, 0]),
    dh([-0.14, 0.98 - 0.08 * k, -0.42], n3(-0.7, -0.45, -0.55), n3(0.8, 0.1, 0.5)),
    dh([0.18, 0.92 - 0.08 * k, -0.4], n3(0.75, -0.45, -0.5), n3(-0.8, 0.1, 0.5)));
  // wrenched out: the arms drawn back apart, the body coming up
  const pull = dAt(torso([0, -0.14, -0.04], [-0.14, 0, 0], [-0.06, 0, 0], [-0.04, 0, 0], [0.2, 0, 0]),
    dh([0.34, 0.98, -0.28], n3(0.3, 0.1, -1), n3(0.9, -0.3, 0.3)),
    dh([-0.32, 0.96, -0.26], n3(-0.3, -1, -0.1), n3(-0.9, -0.3, 0.3)));
  const body = keyedD([
    [0, RD], [0.12, gather, easeOut], [0.32, raised(0), smooth], [0.4, raised(1), smooth], [0.45, stab(1.5), easeIn], [0.55, stab(2), easeOut],
    [0.8, stab(2), lin], [1.05, pull, smooth], [1.42, RD, smooth], [1.55, RD],
  ]);
  const FR_B = foot(0.18, 0.18, 0, ANKLE_Y, -0.35), FL_L = foot(-0.15, -0.42, 0, ANKLE_Y, 0.1);
  return onFeet(body,
    steps([[0, DR0], [0.1, FR_B], [1.1, FR_B], [1.4, DR0]]),
    steps([[0, DL0], [0.34, DL0], [0.46, FL_L], [1.04, FL_L], [1.34, DL0]], 0.08));
}

// ------------------------------------------------------------------ the clip table

/** [bow clip, arrow hidden from (the release), shown again from (the pull from the quiver)] */
// piercing_arrow's release key is one 60 fps sample early: the track's float32 time for 0.3 is 0.30000001,
// so a change stored at 0.3 would still show the arrow at contact (T16b)
const BOW_NOCK: Record<string, [number, number]> = { arrow_rain: [0.5, 1.25], piercing_arrow: [0.3 - 1 / 60, 0.85] };
/** an attack whose visible slam comes after its contact (leap_strike) */
const withImpact = (a: Attack, impact: number): Attack => ({ ...a, markers: { ...a.markers, impact } as ClipMarkers });

export const SIGNATURE_CLIPS: readonly ClipDef[] = [
  ...attackDefs('shieldSword', [
    attack('shield_strike', 1.23, 0.28, [0.33], 0.43, [0.28, 0.45], shieldStrike),
    attack('shield_charge', 1.05, 0.2, [0.25], 0.35, null, shieldCharge),
    attack('quake', 1.25, 0.36, [0.4], 0.5, null, quake),
  ]),
  ...attackDefs('axe', [
    attack('heavy_cleave', 1.55, 0.27, [0.33], 0.43, [0.27, 0.42], heavyCleave),
    attack('triple_cleave', 1.95, 0.3, TC_CONTACT, 1.05, [0.3, 1.0], tripleCleave),
    withImpact(attack('leap_strike', 1.1, 0.25, [0.3], 0.4, [0.28, 0.43], leapStrike), LEAP_AIR[1]),
  ]),
  ...attackDefs('staff', [
    attack('inferno', 1.7, 0.5, [0.55], 0.65, null, inferno),
    attack('ice_field', 1.65, 0.6, [0.65], 0.75, null, iceField),
    attack('storm', 2.4, 0.6, STORM_HITS, 1.4, null, storm),
  ]),
  ...attackDefs('bow', [
    attack('arrow_rain', 1.4, 0.45, [0.5], 0.6, null, arrowRain),
    attack('piercing_arrow', 0.95, 0.25, [0.3], 0.4, null, piercingArrow),
  ]).map((d) => nocked(d, ...BOW_NOCK[d.name])),
  ...attackDefs('daggers', [
    selfClip('hide', 0.9, 0.4, hide),
    attack('ambush', 1.55, 0.4, [0.45], 0.55, [0.4, 0.55], ambush),
  ]),
];
