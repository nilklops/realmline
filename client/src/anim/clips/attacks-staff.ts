// Base attack clips of the staff (spec 6.8, 杖 column), shared by the three casters: staff_plant,
// staff_shoot, staff_charge, staff_thrust, staff_call, staff_gather.
//
// Model space: faces -Z, right hand at +X. Euler x − leans forward, y + turns left. The staff frame's
// `dir` runs up the shaft from the hand (the head with its glow ~1.6 m above the hand, the butt 0.83 m
// below it). offOnMain puts the left hand on the shaft: `at` metres from the right hand toward the butt
// (negative: toward the head). The left arm's Euler: x + swings it forward, z − out to the side.
import { ANKLE_Y, easeIn, easeOut, type E, foot, type Hold, keyed, lin, mix, n3, P, PM, type Pose, READY, smooth } from '../author';
import type { ClipDef } from '../bake';
import { attack, attackDefs, bitten, onFeet, selfClip, steps } from './attacks-shieldsword';

/** the carry stance with the left hand off the shaft (w 0), so keys blend into a two-hand grip smoothly */
export const R: Pose = P(READY.staff, { offOnMain: { at: 0.3, w: 0 } });
const FR0 = R.footR, FL0 = R.footL;

type Torso = Pick<Pose, 'hipsPos' | 'hips' | 'spine' | 'chest' | 'head'>;
const torso = (hipsPos: Torso['hipsPos'], hips: E, spine: E, chest: E, head: E): Torso => ({ hipsPos, hips, spine, chest, head });
/** both hands on the shaft, the left `at` metres from the right (toward the butt when positive) */
export const two = (at: number): Partial<Pose> => ({ offOnMain: { at, w: 1 } });
/** the left hand free, its arm at these Euler angles */
export const free = (upperArmL: E, forearmL: E = [0.35, 0, 0]): Partial<Pose> => ({ offOnMain: { at: 0.3, w: 0 }, upperArmL, forearmL });
/** a pose with this torso and the staff hand given in model space */
export const at = (t: Torso, main: Partial<Hold>, o: Partial<Pose> = {}): Pose => PM(P(R, { ...t, ...o }), {}, main);
/** the staff held upright (its head a little forward), the elbow out and down */
export const upright = (p: Hold['p'], lean = 0, pole = n3(0.7, -0.6, 0.35)): Partial<Hold> => ({ p, dir: n3(0, 1, -lean), up: n3(0, lean, -1), pole });

// ------------------------------------------------------------------ staff_shoot: drawn back, the head pushed at the target

function staffShoot() {
  // drawn back and up: the hand by the right shoulder, the staff upright and leaning back, the orb high
  const draw = at(torso([0, -0.06, 0.04], [0.02, -0.12, 0], [0.05, -0.1, 0], [0.05, -0.14, 0], [-0.06, 0.26, 0]),
    upright([0.38, 1.3, 0.06], -0.16, n3(0.8, -0.5, 0.2)), free([0.35, 0, -0.35]));
  // the push: the hand forward at shoulder height, the head of the staff tipped at the target, the
  // off hand thrown forward beside it
  const shot = at(torso([0, -0.09, -0.07], [-0.04, 0.08, 0], [-0.08, 0.06, 0], [-0.06, 0.08, 0], [0.16, -0.14, 0]),
    { p: [0.26, 1.27, -0.44], dir: n3(-0.04, 0.72, -0.7), up: n3(0, 0.7, 0.72), pole: n3(0.8, -0.55, 0.2) }, free([1.0, 0, -0.3], [0.25, 0, 0]));
  // the recoil: back a hand's width, the staff rocking upright again
  const recoil = at(torso([0, -0.08, -0.03], [-0.02, 0.05, 0], [-0.04, 0.04, 0], [-0.03, 0.05, 0], [0.12, -0.08, 0]),
    { p: [0.3, 1.2, -0.3], dir: n3(-0.02, 0.86, -0.5), up: n3(0, 0.5, 0.86), pole: n3(0.8, -0.55, 0.25) }, free([0.7, 0, -0.3], [0.3, 0, 0]));
  const body = keyed([[0, R], [0.3, draw, easeOut], [0.33, shot, easeIn], [0.4, recoil, easeOut], [0.52, mix(recoil, R, 0.35), smooth], [0.76, R, smooth], [0.8, R]]);
  const FL_IN = foot(-0.15, -0.22, 0, ANKLE_Y, 0.12), FR_B = foot(0.17, 0.12, 0, ANKLE_Y, -0.3);
  return onFeet(body,
    steps([[0, FR0], [0.16, FR_B], [0.5, FR_B], [0.72, FR0]]),
    steps([[0, FL0], [0.18, FL0], [0.32, FL_IN], [0.5, FL_IN], [0.7, FL0]]));
}

// ------------------------------------------------------------------ staff_plant: lifted two-handed, the butt struck into the ground

function staffPlant() {
  // lifted: both hands on the shaft before the face, the chest turned right so the left hand reaches
  const lift = at(torso([0, -0.02, 0.03], [0.02, -0.18, 0], [0.04, -0.12, 0], [0.05, -0.12, 0], [-0.08, 0.4, 0]),
    upright([0.16, 1.22, -0.32], 0.02), two(-0.2));
  // struck: the right foot steps in and the butt strikes the ground just outside it, the knees deep, the
  // left hand letting go and swinging out (the shaft passes the face too close for two hands at that depth)
  const strike = at(torso([0, -0.2, -0.02], [-0.06, 0.16, 0], [-0.07, 0.08, 0], [-0.04, 0.06, 0], [0.18, -0.26, 0]),
    upright([0.3, 0.84, -0.34], 0.02, n3(0.8, -0.5, 0.3)), { ...free([-0.2, 0, -0.75], [0.4, 0, 0]), offOnMain: { at: -0.22, w: 0 }, minY: 0.004, snap: 1 });
  const held = { ...P(strike, { hipsPos: [0, -0.21, -0.02] }), minY: 0.004, snap: 1 };
  const body = keyed([[0, R], [0.3, lift, easeOut], [0.4, lift, lin], [0.45, strike, easeIn], [0.55, held, lin], [0.72, mix(held, R, 0.3), smooth], [1.1, R, smooth], [1.2, R]]);
  const FR_F = foot(0.17, -0.2, 0, ANKLE_Y, -0.1), FL_B = foot(-0.17, 0.12, 0, ANKLE_Y, 0.3);
  return bitten(onFeet(body,
    steps([[0, FR0], [0.32, FR0], [0.44, FR_F], [0.8, FR_F], [1.05, FR0]]),
    steps([[0, FL0], [0.2, FL_B], [0.82, FL_B], [1.0, FL0]])), 0.45, 0.55);
}

// ------------------------------------------------------------------ staff_charge: gathered low at the hip, then a long two-hand push

function staffCharge() {
  // gathered: crouched and coiled right, the staff low by the right hip, its head forward and up
  // (the left hand open over the shaft, gathering; it takes the shaft for the push)
  const gather = at(torso([0, -0.13, 0.06], [0.0, -0.32, 0], [0.02, -0.2, 0], [0.02, -0.2, 0], [-0.04, 0.6, 0]),
    { p: [0.26, 0.96, 0.08], dir: n3(-0.1, 0.78, -0.62), up: n3(0, 0.62, 0.78), pole: n3(0.7, -0.6, 0.3) }, { ...free([0.75, 0, -0.1], [0.9, 0, 0]), offOnMain: { at: 0.26, w: 0 } });
  // the push: a long lunge, the staff driven forward with both hands, the chest leaning in
  const push = at(torso([0, -0.15, -0.14], [-0.1, 0.06, 0], [-0.14, 0.04, 0], [-0.08, 0.02, 0], [0.32, -0.08, 0]),
    { p: [0.14, 1.2, -0.52], dir: n3(-0.04, 0.55, -0.83), up: n3(0, 0.83, 0.55), pole: n3(0.8, -0.55, 0.2) }, two(0.26));
  const follow = at(torso([0, -0.15, -0.15], [-0.11, 0.08, 0], [-0.14, 0.05, 0], [-0.08, 0.03, 0], [0.33, -0.1, 0]),
    { p: [0.15, 1.18, -0.55], dir: n3(-0.04, 0.62, -0.78), up: n3(0, 0.78, 0.62), pole: n3(0.8, -0.55, 0.2) }, two(0.26));
  const body = keyed([[0, R], [0.38, gather, easeOut], [0.43, gather, lin], [0.46, push, easeIn], [0.52, follow, easeOut], [0.7, mix(follow, R, 0.3), smooth], [1.04, R, smooth], [1.1, R]]);
  const FR_B = foot(0.19, 0.2, 0, ANKLE_Y, -0.35), FL_B = foot(-0.15, 0.0, 0, ANKLE_Y, 0.2), FL_L = foot(-0.15, -0.42, 0, ANKLE_Y, 0.08);
  return onFeet(body,
    steps([[0, FR0], [0.24, FR_B], [0.8, FR_B], [1.02, FR0]]),
    steps([[0, FL0], [0.26, FL_B], [0.42, FL_B], [0.52, FL_L], [0.74, FL_L], [0.96, FL0]], 0.08));
}

// ------------------------------------------------------------------ staff_thrust: level, thrust straight forward like a spear

function staffThrust() {
  // side-on (chest turned right ~1 rad), the staff level along the target line beside the right side,
  // the right hand back, the left hand forward on the shaft
  const level = (x: number, y: number, z: number): Partial<Hold> => ({ p: [x, y, z], dir: n3(0, 0.04, -1), up: [0, 1, 0], pole: n3(0.5, -0.8, 0.35) });
  const back = at(torso([0, -0.1, 0.06], [0.02, -0.55, 0], [0.03, -0.25, 0], [0.03, -0.2, 0], [-0.04, 0.95, 0]),
    level(0.3, 1.14, 0.04), two(-0.3));
  const thrust = at(torso([0, -0.13, -0.14], [-0.08, -0.45, 0], [-0.08, -0.25, 0], [-0.05, -0.2, 0], [0.18, 0.86, 0]),
    level(0.28, 1.16, -0.32), two(-0.3));
  const follow = at(torso([0, -0.13, -0.15], [-0.08, -0.45, 0], [-0.09, -0.25, 0], [-0.05, -0.2, 0], [0.18, 0.86, 0]),
    level(0.28, 1.15, -0.34), two(-0.3));
  // between the carry and the level hold the staff tips forward on the way (its head clear of the face)
  const tip = at(torso([0, -0.06, 0.03], [0.01, -0.3, 0], [0.02, -0.14, 0], [0.02, -0.1, 0], [0, 0.5, 0]),
    { p: [0.36, 1.06, -0.1], dir: n3(0, 0.6, -0.8), up: n3(0, 0.8, 0.6), pole: n3(0.6, -0.7, 0.35) }, { ...free([0.5, 0, -0.2]), offOnMain: { at: -0.3, w: 0 } });
  const body = keyed([[0, R], [0.18, tip, easeOut], [0.4, back, smooth], [0.45, thrust, easeIn], [0.55, follow, lin], [0.72, mix(follow, tip, 0.5), smooth], [1.0, R, smooth], [1.05, R]]);
  const FR_S = foot(0.2, 0.18, 0, ANKLE_Y, -0.7), FL_S = foot(-0.14, -0.18, 0, ANKLE_Y, -0.25), FL_L = foot(-0.13, -0.36, 0, ANKLE_Y, -0.2);
  return onFeet(body,
    steps([[0, FR0], [0.2, FR_S], [0.78, FR_S], [0.98, FR0]]),
    steps([[0, FL0], [0.24, FL_S], [0.4, FL_S], [0.5, FL_L], [0.74, FL_L], [0.94, FL0]], 0.07));
}

// ------------------------------------------------------------------ staff_call: raised high overhead, then brought down to point

function staffCall() {
  // raised: the staff high overhead in the right hand (its butt leaning out, clear of the hat), the face
  // turned up, the left arm open
  const raised = at(torso([0, 0.01, 0.02], [0.0, 0, 0], [0.04, -0.04, 0], [0.05, -0.04, 0], [0.3, 0.04, 0]),
    { p: [0.4, 1.74, -0.08], dir: n3(-0.22, 1, -0.04), up: n3(0, 0.04, -1), pole: n3(0.9, -0.3, 0.2) }, free([0.6, 0, -0.9], [0.3, 0, 0]));
  // the call: swung forward and down to point over the target area, the body leaning after it
  const point = at(torso([0, -0.1, -0.08], [-0.06, 0.04, 0], [-0.1, 0.02, 0], [-0.06, 0.02, 0], [0.22, -0.04, 0]),
    { p: [0.3, 1.3, -0.46], dir: n3(-0.05, 0.05, -1), up: [0, 1, 0], pole: n3(0.8, -0.5, 0.25) }, free([0.1, 0, -0.6], [0.3, 0, 0]));
  const hold = at(torso([0, -0.1, -0.08], [-0.06, 0.04, 0], [-0.1, 0.02, 0], [-0.06, 0.02, 0], [0.2, -0.04, 0]),
    { p: [0.3, 1.28, -0.45], dir: n3(-0.05, 0.12, -1), up: [0, 1, 0], pole: n3(0.8, -0.5, 0.25) }, free([0.1, 0, -0.55], [0.3, 0, 0]));
  // on the way up the staff passes out at the right side, clear of the face
  const rise = at(torso([0, -0.02, 0.02], [0.01, -0.04, 0], [0.03, -0.04, 0], [0.04, -0.04, 0], [0.16, 0.04, 0]),
    upright([0.4, 1.36, -0.06], -0.02, n3(0.9, -0.4, 0.2)), free([0.4, 0, -0.6], [0.3, 0, 0]));
  const body = keyed([[0, R], [0.22, rise, easeOut], [0.5, raised, smooth], [0.55, point, easeIn], [0.65, hold, easeOut], [0.92, hold, lin], [1.34, R, smooth], [1.4, R]]);
  const FL_F = foot(-0.15, -0.24, 0, ANKLE_Y, 0.12), FR_B = foot(0.17, 0.12, 0, ANKLE_Y, -0.3);
  return onFeet(body,
    steps([[0, FR0], [0.2, FR_B], [1.0, FR_B], [1.3, FR0]]),
    steps([[0, FL0], [0.44, FL0], [0.56, FL_F], [1.0, FL_F], [1.26, FL0]]));
}

// ------------------------------------------------------------------ staff_gather: upright before the chest, the off hand cupped above

function staffGather() {
  const held = at(torso([0, -0.05, 0.02], [0.01, -0.04, 0], [0.0, -0.02, 0], [0.0, -0.02, 0], [-0.04, 0.08, 0]),
    upright([0.04, 1.1, -0.33], 0, n3(0.8, -0.6, 0.1)), two(-0.16));
  const settled = P(held, { hipsPos: [0, -0.07, 0.02], chest: [-0.02, -0.02, 0], head: [-0.08, 0.08, 0] });
  const body = keyed([[0, R], [0.3, held, easeOut], [0.5, settled, smooth], [0.68, settled, lin], [0.96, R, smooth], [1.0, R]]);
  const FR_S = foot(0.16, 0.08, 0, ANKLE_Y, -0.25), FL_S = foot(-0.16, -0.08, 0, ANKLE_Y, 0.25);
  return onFeet(body, steps([[0, FR0], [0.2, FR_S], [0.72, FR_S], [0.92, FR0]]), steps([[0, FL0], [0.2, FL_S], [0.72, FL_S], [0.92, FL0]]));
}

// ------------------------------------------------------------------ the clip table

export const STAFF_ATTACKS: readonly ClipDef[] = attackDefs('staff', [
  attack('staff_plant', 1.2, 0.4, [0.45], 0.55, null, staffPlant),
  attack('staff_shoot', 0.8, 0.3, [0.33], 0.4, null, staffShoot),
  attack('staff_charge', 1.1, 0.43, [0.46], 0.52, null, staffCharge),
  attack('staff_thrust', 1.05, 0.4, [0.45], 0.55, null, staffThrust),
  attack('staff_call', 1.4, 0.5, [0.55], 0.65, null, staffCall),
  selfClip('staff_gather', 1.0, 0.5, staffGather),
]);
