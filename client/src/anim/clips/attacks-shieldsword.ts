// Base attack clips of the shield and sword (spec 6.8, 盾剣 column): slash_h, shield_sweep, wind_blade,
// ground_split, blade_raise, shield_plant. Also the helpers the attack clip files share: feet that step
// (lifted between two places, never sliding), and the clip table entry that runs a clip through the
// wrist, ground and clearance passes of react.ts.
//
// Model space: faces -Z, right hand (sword) at +X, the shield on the left forearm. Euler x − leans
// forward, y + turns left. The sword frame's `up` is the blade's edge axis (READY: edge down); the
// shield's `dir` runs up the shield from the hand and its `up` is the outer face.
import { ANKLE_Y, easeIn, easeOut, type Foot, foot, type Hold, keyed, lin, mix, n3, P, PM, type Pose, READY, smooth } from '../author';
import type { ClipDef, ClipMarkers } from '../bake';
import type { Grip } from '../bones';
import { wristed } from './react';

// ------------------------------------------------------------------ shared by the attack clip files

/**
 * A foot track: each key is where the foot stands. Between two keys at the same place it stays planted
 * (turning on the spot if the yaw changes); between two places it steps, lifted on an arc up to `lift`.
 */
export function steps(keys: [number, Foot][], lift = 0.06): (t: number) => Foot {
  return (t) => {
    if (t <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      const [t1, b] = keys[i], [t0, a] = keys[i - 1];
      if (t > t1) continue;
      const u = (t - t0) / (t1 - t0), f = mix(a, b, smooth(u));
      const d = Math.hypot(b.p[0] - a.p[0], b.p[2] - a.p[2]);
      if (d < 1e-4) return f;
      // the toe leaves last and lands first: a little toe-down at the top of the step
      const h = Math.min(lift, 0.02 + d * 0.3) * Math.sin(Math.PI * u);
      return { ...f, p: [f.p[0], f.p[1] + h, f.p[2]], pitch: f.pitch - h * 2 };
    }
    return keys[keys.length - 1][1];
  };
}

/** a pose function with its feet taken from two foot tracks */
export const onFeet = (pose: (t: number) => Pose, R: (t: number) => Foot, L: (t: number) => Foot) =>
  (t: number): Pose => ({ ...pose(t), footR: R(t), footL: L(t) });

/**
 * The bite of a slam: the main item pulled onto the ground (snap 1) only from contact to the end of the
 * bite. Elsewhere snap is 0, so the pull never drags a raised item down out of the arm's reach (the
 * solver's repeated pull would take a blended snap all the way).
 */
export const bitten = (pose: (t: number) => Pose, from: number, to: number) => (t: number): Pose => {
  const p = pose(t);
  return { ...p, snap: t >= from - 1e-9 && t <= to + 1e-9 ? 1 : 0 };
};

/** an attack clip: one grip, 60 fps, one-shot, 60 ms fade in */
export interface Attack { name: string; duration: number; markers: ClipMarkers; pose: () => (t: number) => Pose }
export const attack = (name: string, duration: number, windEnd: number, contact: number[], followEnd: number, trail: [number, number] | null, pose: () => (t: number) => Pose): Attack =>
  ({ name, duration, markers: { windEnd, contact, followEnd, ...(trail ? { trail } : {}) }, pose });
/** a self clip: no contact, follow-through ends at the wind-up, no trail */
export const selfClip = (name: string, duration: number, windEnd: number, pose: () => (t: number) => Pose): Attack =>
  attack(name, duration, windEnd, [], windEnd, null, pose);

/** the clip table entries: every pose through the wrist, ground and clearance passes */
export function attackDefs(grip: Grip, list: readonly Attack[]): ClipDef[] {
  return list.map(({ name, duration, markers, pose }) => {
    // the axe keys carry the axe's angle on the hand (attacks-axe.ts keyedA); the shield and sword are free
    const span = { duration, fps: 60 as const, loop: false, keepRigid: true };
    return { name, grip, duration, fps: 60, loop: false, additive: false, fadeInMs: 60, markers, pose: wristed(() => pose(), span)(grip) };
  });
}

// ------------------------------------------------------------------ the stance

const R = READY.shieldSword;
const FR0 = R.footR, FL0 = R.footL;
/** the fighting stance: the sword (right) foot back, the shield foot forward */
const FR_BACK = foot(0.18, 0.16, 0, ANKLE_Y, -0.35), FL_FWD = foot(-0.15, -0.2, 0, ANKLE_Y, 0.12);
/** a lunge: the shield foot a long step in */
const FL_LUNGE = foot(-0.15, -0.36, 0, ANKLE_Y, 0.1);

type Torso = Pick<Pose, 'hipsPos' | 'hips' | 'spine' | 'chest' | 'head'>;
const torso = (hipsPos: Torso['hipsPos'], hips: Torso['hips'], spine: Torso['spine'], chest: Torso['chest'], head: Torso['head']): Torso =>
  ({ hipsPos, hips, spine, chest, head });
/** a pose with this torso and both holds given in model space */
const at = (t: Torso, main: Partial<Hold>, off: Partial<Hold>, o: Partial<Pose> = {}): Pose => PM(P(R, { ...t, ...o }), {}, main, off);

// ------------------------------------------------------------------ slash_h: a level cut across at chest height

function slashH() {
  // the sword back past the right hip, the body coiled −0.7 rad (Task 43: a wider arc), the shield up in front
  const wind = at(torso([0, -0.08, 0.03], [0.02, -0.22, 0], [0.02, -0.2, 0], [0.03, -0.28, 0], [0, 0.62, 0]),
    { p: [0.5, 0.99, 0.16], dir: n3(0.6, 0.08, 0.85), up: n3(0.85, 0, -0.6), pole: n3(0.4, -0.6, 0.7) },
    { p: [-0.14, 1.08, -0.32], dir: n3(0.05, 1, 0.05), up: n3(-0.2, 0, -1), pole: n3(-0.8, -0.5, 0.3) });
  // the cut: the blade flat and level in front, the edge leading left; the shield drawn out of its way
  const cut = at(torso([0, -0.09, -0.06], [-0.03, 0.16, 0], [-0.05, 0.12, 0], [-0.05, 0.14, 0], [0.06, -0.34, 0]),
    { p: [0.14, 1.12, -0.58], dir: n3(-0.32, 0.03, -1), up: n3(-1, 0, 0.32), pole: n3(0.7, -0.6, 0.3) },
    { p: [-0.42, 1.02, -0.1], dir: n3(-0.1, 1, 0), up: n3(-1, 0, -0.4), pole: n3(-0.8, -0.4, 0.4) });
  // through to the left (Task 43: the blade carried on round to point left, the body unwound +0.9 rad, so
  // the arc spans the 90° cone), the tip a little down; the shield drawn back out of the blade's way
  const follow = at(torso([0, -0.11, -0.05], [-0.05, 0.42, 0], [-0.06, 0.26, 0], [-0.05, 0.26, 0], [0.06, -0.7, 0]),
    { p: [-0.36, 1.04, -0.32], dir: n3(-0.97, -0.12, -0.05), up: n3(-0.05, 0, 1), pole: n3(0.4, -0.8, 0.4) },
    { p: [-0.36, 1.12, 0.22], dir: n3(-0.1, 1, 0.15), up: n3(-1, 0, 0.3), pole: n3(-0.8, -0.4, 0.1) });
  const body = keyed([[0, R], [0.16, wind, easeOut], [0.22, cut, easeIn], [0.36, follow, easeOut], [0.5, mix(follow, R, 0.25), smooth], [0.84, R, smooth], [0.9, R]]);
  return onFeet(body,
    steps([[0, FR0], [0.13, FR_BACK], [0.62, FR_BACK], [0.84, FR0]]),
    steps([[0, FL0], [0.1, FL0], [0.24, FL_LUNGE], [0.5, FL_LUNGE], [0.7, FL0]]));
}

// ------------------------------------------------------------------ shield_sweep: a backhand sweep of the shield

function shieldSweep() {
  // coiled right (hips −0.45), the shield drawn in across the chest, the sword back by the right hip
  const coil = at(torso([0, -0.1, 0.03], [0.02, -0.45, 0], [0.02, -0.12, 0], [0.02, -0.15, 0], [0, 0.55, 0]),
    { p: [0.42, 0.9, 0.14], dir: n3(0.25, -0.3, 1), up: n3(0, 1, 0.3), pole: n3(0.6, -0.6, 0.5) },
    { p: [0.08, 1.06, -0.16], dir: n3(0.1, 1, 0.1), up: n3(0.6, 0, -1), pole: n3(-0.3, -0.7, 0.6) });
  // swept out at waist height to the left-front, the face leading
  const sweep = at(torso([0, -0.12, -0.02], [-0.02, 0.4, 0], [-0.02, 0.12, 0], [-0.03, 0.12, 0], [0.04, -0.3, 0]),
    { p: [0.4, 0.92, 0.1], dir: n3(0.2, -0.35, 1), up: n3(0, 1, 0.35), pole: n3(0.6, -0.6, 0.5) },
    { p: [-0.5, 1.0, -0.12], dir: n3(-0.1, 1, 0), up: n3(-0.8, 0, -1), pole: n3(-0.5, -0.6, 0.6) });
  // round to the left: hips +0.9, the shield out at the left side
  const follow = at(torso([0, -0.11, 0], [-0.02, 0.9, 0], [-0.02, 0.12, 0], [-0.02, 0.1, 0], [0.04, -0.55, 0]),
    { p: [0.38, 0.92, 0.12], dir: n3(0.2, -0.35, 1), up: n3(0, 1, 0.35), pole: n3(0.6, -0.6, 0.5) },
    { p: [-0.52, 1.02, 0.05], dir: n3(-0.1, 1, 0.05), up: n3(-1, 0, 0.2), pole: n3(-0.4, -0.7, 0.5) });
  const body = keyed([[0, R], [0.3, coil, easeOut], [0.38, sweep, easeIn], [0.5, follow, easeOut], [0.7, mix(follow, R, 0.2), smooth], [1.1, R, smooth], [1.2, R]]);
  // the feet pivot with the hips (the right heel up as the hips come round), then square up again
  const pivR = { ...FR_BACK, p: [FR_BACK.p[0], ANKLE_Y + 0.02, FR_BACK.p[2]] as Foot['p'], pitch: -0.3, yaw: FR_BACK.yaw + 0.5, knee: 0.4 };
  const wideL = foot(-0.17, -0.12, 0, ANKLE_Y, 0.1);
  return onFeet(body,
    steps([[0, FR0], [0.22, FR_BACK], [0.36, FR_BACK], [0.5, pivR], [0.7, pivR], [0.86, FR_BACK], [1.1, FR0]]),
    steps([[0, FL0], [0.2, FL0], [0.34, wideL], [0.38, wideL], [0.5, { ...wideL, yaw: 0.45 }], [0.7, { ...wideL, yaw: 0.45 }], [0.86, wideL], [1.0, FL0]]));
}

// ------------------------------------------------------------------ wind_blade: high right, cut down-left, the blade flung forward

function windBlade() {
  const wind = at(torso([0, -0.05, 0.04], [0.04, -0.15, 0], [0.04, -0.1, 0], [0.05, -0.15, 0], [-0.02, 0.36, 0]),
    { p: [0.4, 1.56, 0.06], dir: n3(0.3, 0.75, 0.45), up: n3(-0.4, 0.45, -0.8), pole: n3(1, 0.2, 0.2) },
    { p: [-0.18, 1.08, -0.32], dir: n3(0.05, 1, 0.05), up: n3(-0.2, 0, -1), pole: n3(-0.8, -0.5, 0.3) });
  // released forward: the arm long, the blade pointing at the target
  const cut = at(torso([0, -0.09, -0.06], [-0.05, 0.1, 0], [-0.07, 0.08, 0], [-0.06, 0.1, 0], [0.12, -0.2, 0]),
    { p: [0.08, 1.16, -0.5], dir: n3(-0.4, -0.3, -0.87), up: n3(-0.6, -0.75, 0.15), pole: n3(0.8, -0.5, 0.3) },
    { p: [-0.42, 1.02, -0.1], dir: n3(-0.1, 1, 0), up: n3(-1, 0, -0.4), pole: n3(-0.8, -0.4, 0.4) });
  const follow = at(torso([0, -0.1, -0.06], [-0.06, 0.22, 0], [-0.08, 0.14, 0], [-0.06, 0.14, 0], [0.14, -0.36, 0]),
    { p: [-0.16, 0.92, -0.44], dir: n3(-0.75, -0.5, -0.4), up: n3(-0.3, -0.5, 0.8), pole: n3(0.5, -0.8, 0.3) },
    { p: [-0.44, 1.06, 0.08], dir: n3(-0.1, 1, 0.1), up: n3(-1, 0, 0.1), pole: n3(-0.8, -0.4, 0.2) });
  const body = keyed([[0, R], [0.2, wind, easeOut], [0.25, cut, easeIn], [0.36, follow, easeOut], [0.5, mix(follow, R, 0.25), smooth], [0.8, R, smooth], [0.85, R]]);
  return onFeet(body,
    steps([[0, FR0], [0.15, FR_BACK], [0.56, FR_BACK], [0.78, FR0]]),
    steps([[0, FL0], [0.12, FL0], [0.26, FL_LUNGE], [0.46, FL_LUNGE], [0.66, FL0]]));
}

// ------------------------------------------------------------------ ground_split: overhead, straight down into the ground in front

function groundSplit() {
  const raised = at(torso([0, -0.02, 0.03], [0.03, -0.05, 0], [0.04, -0.04, 0], [0.06, -0.05, 0], [-0.05, 0.14, 0]),
    { p: [0.2, 1.74, -0.04], dir: n3(-0.05, 0.5, 0.86), up: n3(0, 0.86, -0.5), pole: n3(1, 0.3, 0.3) },
    { p: [-0.42, 1.02, -0.16], dir: n3(-0.1, 1, 0), up: n3(-0.8, 0, -1), pole: n3(-0.8, -0.4, 0.4) });
  // the tip in the ground in front (minY 0.02, pulled onto it), the body folded over a deep lunge
  const bite = at(torso([0, -0.24, 0.06], [-0.24, 0.04, 0], [-0.24, 0, 0], [-0.14, 0, 0], [0.48, 0, 0]),
    { p: [0.16, 0.62, -0.4], dir: n3(-0.03, -0.9, -0.42), up: n3(0, -0.42, 0.9), pole: n3(0.8, 0.1, 0.5) },
    { p: [-0.42, 0.92, -0.08], dir: n3(-0.1, 1, 0), up: n3(-1, 0, -0.3), pole: n3(-0.8, -0.4, 0.4) },
    { minY: 0.02, snap: 1 });
  const held = { ...P(bite, { hipsPos: [0, -0.25, 0.06] }), minY: 0.02, snap: 1 };
  // pulled out: up and back, the tip still forward-down
  const pull = at(torso([0, -0.12, 0.03], [-0.1, 0.02, 0], [-0.08, 0, 0], [-0.05, 0, 0], [0.2, 0, 0]),
    { p: [0.24, 0.96, -0.34], dir: n3(-0.05, -0.5, -0.86), up: n3(0, -0.86, 0.5), pole: n3(0.8, -0.4, 0.4) },
    { p: [-0.36, 1.0, -0.2], dir: n3(-0.05, 1, 0), up: n3(-0.6, 0, -1), pole: n3(-0.8, -0.4, 0.4) });
  const body = keyed([[0, R], [0.3, raised, easeOut], [0.36, bite, easeIn], [0.42, held, lin], [0.6, pull, smooth], [0.92, R, smooth], [1.0, R]]);
  const FL_DEEP = foot(-0.16, -0.42, 0, ANKLE_Y, 0.1), FR_DEEP = foot(0.18, 0.26, -0.1, ANKLE_Y, -0.35);
  return bitten(onFeet(body,
    steps([[0, FR0], [0.2, FR_BACK], [0.3, FR_BACK], [0.38, FR_DEEP], [0.6, FR_DEEP], [0.86, FR0]]),
    steps([[0, FL0], [0.22, FL0], [0.36, FL_DEEP], [0.62, FL_DEEP], [0.8, FL0]])), 0.36, 0.42);
}

// ------------------------------------------------------------------ blade_raise: the sword upright before the face

function bladeRaise() {
  // the flat toward the face, the edges left and right; the shield lowered to the side
  const raised = at(torso([0, 0.01, 0], [0, 0.04, 0], [0.02, -0.02, 0], [0.04, -0.02, 0], [-0.04, 0, 0]),
    { p: [0.1, 1.3, -0.36], dir: n3(0, 1, 0.06), up: [1, 0, 0], pole: n3(1, -0.6, 0.2) },
    { p: [-0.36, 0.94, -0.14], dir: n3(-0.05, 1, 0.1), up: n3(-0.6, 0, -1), pole: n3(-0.8, -0.5, 0.3) });
  const settled = P(raised, { hipsPos: [0, 0.0, 0], chest: [0.05, -0.02, 0] });
  const body = keyed([[0, R], [0.2, raised, easeOut], [0.45, settled, smooth], [0.7, R, smooth]]);
  const FR_SQ = foot(0.15, 0.04, 0, ANKLE_Y, -0.12), FL_SQ = foot(-0.15, -0.04, 0, ANKLE_Y, 0.12);
  return onFeet(body, steps([[0, FR0], [0.18, FR_SQ], [0.48, FR_SQ], [0.66, FR0]]), steps([[0, FL0], [0.18, FL_SQ], [0.48, FL_SQ], [0.66, FL0]]));
}

// ------------------------------------------------------------------ shield_plant: low stance, the shield planted forward and down

function shieldPlant() {
  const low = at(torso([0, -0.2, 0.05], [-0.16, 0.06, 0], [-0.08, 0, 0], [-0.06, 0, 0], [0.26, -0.04, 0]),
    { p: [0.32, 0.84, -0.22], dir: n3(-0.2, 0.12, -1), up: [0, 1, 0], pole: n3(0.7, -0.6, 0.3) },
    { p: [-0.16, 0.66, -0.46], dir: n3(0.05, 1, -0.22), up: n3(-0.1, 0.2, -1), pole: n3(-0.8, -0.3, 0.3) });
  const braced = P(low, { hipsPos: [0, -0.21, 0.05], chest: [-0.07, 0, 0] });
  const body = keyed([[0, R], [0.4, low, easeOut], [0.7, braced, smooth], [0.95, R, smooth]]);
  const FR_W = foot(0.21, 0.2, 0, ANKLE_Y, -0.45), FL_W = foot(-0.18, -0.2, 0, ANKLE_Y, 0.1);
  return onFeet(body, steps([[0, FR0], [0.2, FR_W], [0.74, FR_W], [0.92, FR0]]), steps([[0, FL0], [0.12, FL0], [0.32, FL_W], [0.72, FL_W], [0.9, FL0]]));
}

// ------------------------------------------------------------------ the clip table

export const SHIELDSWORD_ATTACKS: readonly ClipDef[] = attackDefs('shieldSword', [
  attack('slash_h', 0.9, 0.16, [0.22], 0.36, [0.17, 0.34], slashH),
  attack('shield_sweep', 1.2, 0.3, [0.38], 0.5, [0.3, 0.52], shieldSweep),
  attack('wind_blade', 0.85, 0.2, [0.25], 0.36, [0.2, 0.34], windBlade),
  attack('ground_split', 1.0, 0.3, [0.36], 0.5, [0.3, 0.42], groundSplit),
  selfClip('blade_raise', 0.7, 0.2, bladeRaise),
  selfClip('shield_plant', 0.95, 0.4, shieldPlant),
]);
