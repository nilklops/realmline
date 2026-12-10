// Reaction clips (spec 6.5 layer 3, 6.10): the additive flinches hit_F/B/L/R, stun, the falls down_F/B
// with lie_F/B and getup_F/B, and death_F/B; and the practice dummy's idle, hits, death and swing.
//
// Sides name where the attacker is (plan: `_F` = in front of the body). hit_F recoils backward and
// down_F/death_F fall backward, away from the attacker; the B clips go forward, onto the front.
// Model space: faces -Z, right hand at +X. Euler x − leans forward, y + turns left, z + rolls to −X.
import * as THREE from 'three/webgpu';
import { ANKLE_Y, type E, easeIn, easeOut, type Foot, foot, type Hold, keyed, lin, mix, n3, P, PM, type Pose, READY, smooth } from '../author';
import type { ClipDef, ClipMarkers } from '../bake';
import { type DummyBoneName, GRIPS, type Grip, type V3, weaponFrames } from '../bones';
import { bodyVols, chestFrame, solvePose, volGap } from '../solve';
import { bend, shift } from './locomotion';
import { applyLift, fk, fixKeys, groundLift, type Lift, sampleAt, settleGround, smoothSamples, type Span } from './settle';

const TAU = Math.PI * 2;
/** an ankle target by position, then pitch (+ toe up) and yaw (+ toe left) */
const ft = (x: number, y: number, z: number, pitch = 0, yaw = 0): Foot => foot(x, z, pitch, y, yaw);

// ------------------------------------------------------------------ the wrist

const readyWrist = new Map<Grip, ReturnType<typeof solvePose>['q']>();
const quat = (q: THREE.Quaternion): [number, number, number, number] => [q.x, q.y, q.z, q.w];
/**
 * The axe, the daggers and the bow have almost no give where the item meets the hand (D2 seam: even
 * 0.1 rad off the READY angle can open it). This fixes each of their IK-held items on the forearm at its
 * READY angle (Hold.rigid), so the item is aimed by where the hand and elbow go; the axe may turn a
 * little on the hand. The shield and the staff are free; the bow's arrow hand has no item frame.
 * freeTwist (the attack clips): the axe rolls freely about its haft and swings up to AXE_SWING (axeGrip)
 * instead of turning at most AXE_GIVE in all.
 */
export function wrist(p: Pose, grip: Grip, freeTwist = false): Pose {
  if (grip === 'shieldSword' || grip === 'staff') return p;
  // a rigid angle set on a key would ride through mix() unchanged: always aim from dir/up afresh
  p = { ...p, main: { ...p.main, rigid: undefined }, off: p.off ? { ...p.off, rigid: undefined } : null };
  let ready = readyWrist.get(grip);
  if (!ready) readyWrist.set(grip, (ready = solvePose(READY[grip], grip).q));
  if (grip === 'axe') {
    // the axe's hand seam has more give around its bind angle (≥ 0.9 rad each way): aim it as asked,
    // within AXE_GIVE of the bind
    const s = solvePose(p, grip), local = s.q.weaponR, ang = local.angleTo(new THREE.Quaternion());
    const q = freeTwist ? axeGrip(local) : ang <= AXE_GIVE ? local : new THREE.Quaternion().slerp(local, AXE_GIVE / ang);
    return { ...p, main: { ...p.main, rigid: quat(q) } };
  }
  const main = grip === 'bow' ? p.main : { ...p.main, rigid: quat(ready.weaponR) };
  const off = p.off && (grip === 'bow' || grip === 'daggers') ? { ...p.off, rigid: quat(ready.weaponL) } : p.off;
  return { ...p, main, off };
}
/** how far (rad) the axe may turn on the hand from its bind angle */
const AXE_GIVE = 0.75;

/**
 * The line through the fist along which the haft's seam grains sit (weaponR bone space, through the
 * bone origin; measured on the vanguard's grains: the clusters at (1, −1.5, −3.5) and (−1, 2, 4) grains).
 * A turn of the axe about it (rolling the edge round the haft) keeps the seam closed at any angle.
 */
const AXE_TWIST_AXIS = new THREE.Vector3(1, -1.75, -3.75).normalize();
/** how far (rad) the haft may swing off its bind direction, whatever the roll (the D2 seam stays ≤ 2 grains) */
const AXE_SWING = 0.7;
/** the swing and the roll (about AXE_TWIST_AXIS) of a weaponR local rotation: local = swing · twist */
export function axeSwingTwist(local: THREE.Quaternion): { swing: THREE.Quaternion; twist: THREE.Quaternion } {
  const a = AXE_TWIST_AXIS, d = local.x * a.x + local.y * a.y + local.z * a.z;
  const twist = new THREE.Quaternion(a.x * d, a.y * d, a.z * d, local.w);
  if (twist.lengthSq() < 1e-12) twist.identity();
  else twist.normalize();
  return { swing: local.clone().multiply(twist.clone().invert()), twist };
}
/** the axe on the hand: any roll about the haft line, the haft's swing kept within AXE_SWING */
export function axeGrip(local: THREE.Quaternion): THREE.Quaternion {
  const { swing, twist } = axeSwingTwist(local), ang = swing.angleTo(new THREE.Quaternion());
  return ang <= AXE_SWING ? local.clone() : new THREE.Quaternion().slerp(swing, AXE_SWING / ang).multiply(twist);
}

// ------------------------------------------------------------------ hit (additive, 0.30 s)

type Side = 'F' | 'B' | 'L' | 'R';
type Bend = Partial<Record<'hipsPos' | 'hips' | 'spine' | 'chest' | 'head', E>>;
const mirror = (e: E): E => [e[0], -e[1], -e[2]];
const HIT_R: Bend = { hipsPos: [-0.025, -0.01, 0.01], hips: [0.02, 0.07, 0.05], spine: [0.03, 0.11, 0.07], chest: [0.04, 0.16, 0.1], head: [0.05, 0.22, 0.14] };
const HIT: Record<Side, Bend> = {
  // the blow lands on the chest: chest and head snap back, the hips give a little
  F: { hipsPos: [0, -0.015, 0.035], hips: [0.06, 0, 0], spine: [0.1, 0, 0], chest: [0.14, 0, 0], head: [0.24, 0, 0] },
  // from behind: the hips are shoved forward and the upper body folds over them
  B: { hipsPos: [0, -0.015, -0.035], hips: [-0.04, 0, 0], spine: [-0.1, 0, 0], chest: [-0.12, 0, 0], head: [-0.16, 0, 0] },
  // from the right: twist and lean away to the left; L mirrored
  R: HIT_R,
  L: { hipsPos: [0.025, -0.01, 0.01], hips: mirror(HIT_R.hips!), spine: mirror(HIT_R.spine!), chest: mirror(HIT_R.chest!), head: mirror(HIT_R.head!) },
};

function hitPose(grip: Grip, side: Side) {
  const r = READY[grip], d = HIT[side];
  const hp = d.hipsPos!;
  const peak = shift(P(bend(r, { hips: d.hips, spine: d.spine, chest: d.chest, head: d.head }), {
    hipsPos: [r.hipsPos[0] + hp[0], r.hipsPos[1] + hp[1], r.hipsPos[2] + hp[2]],
  }), [0, 0.025, 0.015], [0, 0.025, 0.015]);
  // a fast snap out (50 ms), a short hang, then a damped return to ready
  return keyed([[0, r], [0.05, peak, easeOut], [0.1, mix(r, peak, 0.85), smooth], [0.2, mix(r, peak, 0.2), smooth], [0.3, r, smooth]]);
}

// ------------------------------------------------------------------ stun (0.56 s loop)

/** dazed: head hung low and lolling, knees soft, the arms hanging; the body sways in a slow ellipse */
function stunPose(grip: Grip, t: number): Pose {
  const r = READY[grip];
  const w = (t / 0.56) * TAU, a = Math.sin(w), b = Math.cos(w), l = Math.sin(w - 0.9), lc = Math.cos(w - 0.9);
  const p = P(bend(r, {
    hips: [-0.08, 0.04 * b, 0.06 * a],
    spine: [-0.08, 0, -0.04 * a],
    chest: [-0.12, 0.05 * b, -0.05 * a],
    head: [-0.42 + 0.06 * lc, 0.12 * l, 0.16 * l],
  }), {
    hipsPos: [0.035 * a, -0.075 + 0.01 * Math.abs(b), 0.03 + 0.015 * b],
    footR: ft(0.18, ANKLE_Y, 0.05, 0, -0.3),
    footL: ft(-0.18, ANKLE_Y, -0.07, 0, 0.3),
  });
  // the hands drop and trail the sway
  const q = shift(p, [0.02 - 0.01 * l, -0.1, 0.05 + 0.02 * lc], [-0.02 - 0.01 * l, -0.1, 0.05 - 0.02 * lc]);
  // the axe sags off the shoulder, out in front of the face
  const loose = grip === 'axe' ? shift(q, [0.05, -0.06, -0.08]) : q;
  return wrist(grip === 'staff' ? { ...loose, upperArmL: [0.05 + 0.08 * l, 0, -0.08], forearmL: [0.2, 0, 0] } : loose, grip);
}

// ------------------------------------------------------------------ lying

/** hips height of a body flat on its back or front (the pelvis is ~0.21 m deep) */
const LIE_Y = 0.235;
/** where the hips come to rest: 0.5 m behind the feet (on the back) or in front (on the front) */
const LIE_Z = 0.5;
const HIPS_REST_Y = 0.704;
/** the skirt panels follow less of the thigh when the legs fold far forward (sitting, falling), or they tear off the hips */
export const SIT_SKIRT = 0.1;

/** the free hand's Euler arm flung out on the ground */
const FLUNG = { upperArmL: [0.05, 0, -1.05] as E, forearmL: [0.35, 0, 0] as E, handL: [0, 0, 0] as E };

/** each grip's hands and items on the ground: main, off (model metres; z is from the hips' z) */
const LIE_HOLDS: Record<Grip, Record<'back' | 'front', { main: Hold; off: Hold | null }>> = {
  shieldSword: {
    back: {
      main: { p: [0.44, 0.1, 0.02], dir: n3(0.5, 0, -1), up: n3(1, 0, 0.5), pole: n3(0.5, -0.8, 0.3) },
      off: { p: [-0.44, 0.13, -0.02], dir: n3(-0.15, 0, 1), up: [0, 1, 0], pole: n3(-0.5, -0.8, 0.3) },
    },
    front: {
      main: { p: [0.46, 0.1, -0.38], dir: n3(0.35, 0, -1), up: n3(1, 0, 0.35), pole: n3(0.5, 0.8, 0.3) },
      off: { p: [-0.46, 0.13, -0.3], dir: n3(-0.1, 0, -1), up: [0, 1, 0], pole: n3(-0.5, 0.8, 0.3) },
    },
  },
  // the axe, bow and daggers ride the forearm at their READY angle (see wrist): these hands and elbows
  // were searched for the lowest item that stays above the ground and clear of the hips
  axe: {
    back: { main: { p: [0.45, 0.08, 0.3], dir: [0, 1, 0], up: [1, 0, 0], pole: n3(-0.82, -0.41, 0.41) }, off: null },
    front: { main: { p: [0.55, 0.08, -0.5], dir: [0, 1, 0], up: [1, 0, 0], pole: n3(0.67, 0.33, 0.67) }, off: null },
  },
  staff: {
    back: { main: { p: [0.44, 0.1, 0.02], dir: n3(0.2, 0, -1), up: n3(0, 1, 0), pole: n3(0.5, -0.8, 0.3) }, off: null },
    front: { main: { p: [0.46, 0.1, -0.38], dir: n3(0.2, 0, -1), up: n3(0, 1, 0), pole: n3(0.5, 0.8, 0.3) }, off: null },
  },
  bow: {
    back: {
      main: { p: [0.6, 0.18, 0.05], dir: n3(0.6, 0, -1), up: n3(1, 0, 0.6), pole: [0, 1, 0] },
      off: { p: [-0.25, 0.14, 0.3], dir: [0, 1, 0], up: [1, 0, 0], pole: n3(0, -0.45, -0.89) },
    },
    front: {
      main: { p: [0.44, 0.1, -0.38], dir: n3(0.6, 0, -1), up: n3(1, 0, 0.6), pole: n3(0.5, 0.8, 0.3) },
      off: { p: [-0.45, 0.08, -0.3], dir: [0, 1, 0], up: [1, 0, 0], pole: n3(-0.67, 0.67, -0.33) },
    },
  },
  daggers: {
    back: {
      main: { p: [0.5, 0.2, -0.3], dir: [0, 1, 0], up: [1, 0, 0], pole: n3(0.33, 0.67, -0.67) },
      off: { p: [-0.25, 0.08, 0.3], dir: [0, 1, 0], up: [1, 0, 0], pole: n3(0, 0.71, -0.71) },
    },
    front: {
      main: { p: [0.55, 0.08, -0.3], dir: [0, 1, 0], up: [1, 0, 0], pole: n3(0.45, 0, 0.89) },
      off: { p: [-0.25, 0.08, -0.1], dir: [0, 1, 0], up: [1, 0, 0], pole: n3(-0.89, 0.45, 0) },
    },
  },
};

/** on the back, the ranger (quiver) and the infiltrator (back pouch) lie rolled a little onto the right side */
const SIDE_ROLL: Record<Grip, number> = { shieldSword: 0, axe: 0, staff: 0, bow: -0.5, daggers: -0.6 };
/** hips Euler (YXZ) of a body tipped by `tilt` about X, then rolled by `roll` about its own long axis */
function rolled(tilt: number, roll: number): E {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tilt).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), roll));
  const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
  return [e.x, e.y, e.z];
}

const at = (h: Hold, z: number): Hold => ({ ...h, p: [h.p[0], h.p[1], h.p[2] + z] });

/**
 * Flat on the back (back = true, the hips 0.5 m behind the feet) or the front (0.5 m ahead). `breath`
 * (−1..1) lifts the chest a little; `limp` turns the head to the side and lets the limbs splay (death).
 */
export function lying(grip: Grip, back: boolean, breath = 0, limp = 0): Pose {
  const r = READY[grip], s = back ? 1 : -1, z = s * LIE_Z;
  // the torso rises a little toward the big head; the ranger on its back is propped up on the quiver
  const tilt = back && grip === 'bow' ? 1.3 : 1.45;
  const legs = back
    ? {
      footR: ft(0.15 + 0.05 * limp, ANKLE_Y + 0.03, z - 0.6, 1.2, -0.35 - 0.2 * limp),
      footL: ft(-0.13 - 0.04 * limp, ANKLE_Y + 0.03, z - 0.52, 1.1, 0.3 + 0.2 * limp),
    }
    : {
      footR: ft(0.15 + 0.05 * limp, ANKLE_Y + 0.01, z + 0.62, -2.3, -0.2 - 0.2 * limp),
      footL: ft(-0.13 - 0.04 * limp, ANKLE_Y + 0.01, z + 0.6, -2.2, 0.2 + 0.2 * limp),
    };
  const base = P(r, {
    hipsPos: [0, LIE_Y - HIPS_REST_Y, z],
    hips: rolled(s * tilt, back ? SIDE_ROLL[grip] : 0),
    spine: [s * (0.03 + 0.015 * breath), back ? SIDE_ROLL[grip] * 0.5 : 0, 0],
    chest: [s * (0.02 + 0.015 * breath), back ? SIDE_ROLL[grip] * 0.4 : 0, 0],
    head: back ? [-0.12, 0.2 + 0.45 * limp, 0] : [0.15, 1.05, 0],
    ...legs,
    ...(r.offOnMain ? { offOnMain: { at: r.offOnMain.at, w: 0 } } : {}),
    ...(r.off ? {} : FLUNG),
    minY: 0.01,
    skirt: SIT_SKIRT,
  });
  const h = LIE_HOLDS[grip][back ? 'back' : 'front'];
  const p = wrist(h.off ? PM(base, {}, at(h.main, z), at(h.off, z)) : PM(base, {}, at(h.main, z)), grip);
  // lifted until no grain of any style of the grip is below the ground (the ranger's quiver and bow on
  // the back, the long robes), worked out on the pose with the chest at rest so the breath rides on it
  if (breath === LIFT_AT) return p;
  const key = `${grip}:${back}:${limp}`;
  let lift = LIE_LIFT.get(key);
  if (!lift) LIE_LIFT.set(key, (lift = groundLift(lying(grip, back, LIFT_AT, limp), grip)));
  return applyLift(p, lift);
}
const LIE_LIFT = new Map<string, Lift>();
/** the breath the lying lift is worked out at (no chest lift: an exhale) */
const LIFT_AT = -0.99999;

// ------------------------------------------------------------------ the falls
// The guardian's shin guards open the knee seam past ~95° of flexion, so no key (and no blend between
// two keys) brings a hip joint nearer than ~0.4 m to its ankle: the falls go down with long legs, the
// feet sliding out in front (back) or stepping behind (front), and the getups rise with the feet far.

/**
 * Falling backward the arms fly forward: the main hand goes out in front (chest frame) and a long item
 * (the staff's upright, the axe on the shoulder) tips forward with it, so it never sweeps back through the
 * head as the torso goes over.
 */
function fling(grip: Grip, p: Pose, k = 1): Pose {
  const m = p.main;
  const main: Hold = { ...m, p: [m.p[0] + 0.03 * k, m.p[1] + 0.04 * k, m.p[2] - 0.2 * k] };
  if (grip === 'staff') return { ...p, main: { ...main, dir: n3(0.15, 0.35, -1), up: [0, 1, 0] } };
  if (grip === 'axe') return { ...p, main: { ...main, pole: n3(1, -0.4, -0.2) } };
  // the off hand (bow, dagger) flies forward and out, its item clear of the hips
  if ((grip === 'bow' || grip === 'daggers') && p.off) return { ...p, main, off: { ...p.off, p: [p.off.p[0] - 0.12 * k, p.off.p[1] + 0.08 * k, p.off.p[2] - 0.2 * k] } };
  return { ...p, main };
}

/** knocked onto the back (from the front) or the front (from behind), 0.35 s; held on the last key */
function downPose(grip: Grip, back: boolean) {
  const r = READY[grip], L = lying(grip, back);
  if (back) {
    // the chest takes it, the body tips back stiffly with the feet sliding out, the back slaps the ground,
    // the legs flick up and drop
    const knock = shift(P(bend(r, { hips: [0.2, 0, 0], spine: [0.12, 0, 0], chest: [0.16, 0, 0], head: [-0.05, 0, 0] }), {
      hipsPos: [0, -0.05, 0.1],
    }), [0, 0.08, -0.06], [0, 0.08, -0.06]);
    const tilt = fling(grip, P(mix(r, L, 0.45), {
      hipsPos: [0, 0.42 - HIPS_REST_Y, 0.32], hips: [0.65, 0, 0], spine: [0.08, 0, 0], chest: [0.08, 0, 0], head: [-0.3, 0, 0],
      footR: ft(0.15, ANKLE_Y + 0.02, -0.16, 0.9, -0.3), footL: ft(-0.14, ANKLE_Y + 0.12, -0.2, 0.7, 0.3), skirt: SIT_SKIRT,
    }));
    const slap = P(L, {
      hipsPos: [0, LIE_Y + 0.02 - HIPS_REST_Y, LIE_Z], head: [-0.4, 0.1, 0],
      footR: ft(0.15, ANKLE_Y + 0.26, LIE_Z - 0.5, 0.7, -0.3), footL: ft(-0.13, ANKLE_Y + 0.17, LIE_Z - 0.46, 0.8, 0.3),
    });
    return keyed([[0, r], [0.06, fling(grip, knock, 0.6), easeOut], [0.17, tilt, easeIn], [0.27, slap, easeIn], [0.35, L, smooth]]);
  }
  // shoved from behind: the hips go first, a long stumbling step, the hands reach for the ground, flat
  const shove = shift(P(bend(r, { hips: [0.08, 0, 0], spine: [-0.06, 0, 0], chest: [-0.08, 0, 0], head: [0.2, 0, 0] }), {
    hipsPos: [0, -0.04, -0.1],
  }), [0, 0.04, -0.04], [0, 0.04, -0.04]);
  // (the body pivots over the planted foot before it drops, so the knee never folds deep)
  const stumble = P(mix(r, L, 0.3), {
    hipsPos: [0, -0.15, -0.3], hips: [-0.6, 0, 0], spine: [-0.06, 0, 0], chest: [-0.06, 0, 0], head: [0.4, 0, 0],
    footR: ft(0.15, ANKLE_Y, -0.32, 0, -0.2), footL: ft(-0.14, ANKLE_Y + 0.2, 0.2, -1.1, 0.2), skirt: SIT_SKIRT,
  });
  const pivot = P(mix(r, L, 0.6), {
    hipsPos: [0, 0.45 - HIPS_REST_Y, -0.62], hips: [-1.05, 0, 0], spine: [-0.04, 0, 0], chest: [-0.04, 0, 0], head: [0.45, 0.2, 0],
    footR: ft(0.15, ANKLE_Y + 0.01, -0.32, -0.5, -0.2), footL: ft(-0.14, ANKLE_Y + 0.22, 0.12, -1.4, 0.2), skirt: SIT_SKIRT,
  });
  const catchIt = P(L, {
    hipsPos: [0, LIE_Y + 0.06 - HIPS_REST_Y, -0.55], hips: [-1.3, 0, 0], head: [0.45, 0.5, 0],
    footR: ft(0.15, ANKLE_Y + 0.04, -0.12, -1.6, -0.2),
  });
  return keyed([[0, r], [0.07, shove, easeOut], [0.17, stumble, easeIn], [0.24, pivot, lin], [0.3, catchIt, easeIn], [0.35, L, smooth]]);
}

/** lying, a slow breath (1 s loop) */
const liePose = (grip: Grip, back: boolean) => (t: number) => lying(grip, back, Math.sin((t / 1.0) * TAU));

/** from lying to ready, 0.45 s */
function getupPose(grip: Grip, back: boolean) {
  const r = READY[grip], L = lying(grip, back);
  if (back) {
    // sit up with the legs out long, then rock forward and up over the feet as they come back under
    const sitUp = P(mix(L, r, 0.4), {
      hipsPos: [0, 0.27 - HIPS_REST_Y, 0.42], hips: [0.55, 0, 0], spine: [-0.15, 0, 0], chest: [-0.15, 0, 0], head: [0.2, 0, 0],
      footR: ft(0.16, ANKLE_Y, -0.14, 0, -0.25), footL: ft(-0.16, ANKLE_Y, -0.18, 0, 0.25), skirt: SIT_SKIRT,
    });
    const rise = P(mix(L, r, 0.8), {
      hipsPos: [0, -0.14, 0.12], hips: [-0.5, 0.05, 0], spine: [0.02, -0.04, 0], chest: [0.02, -0.06, 0], head: [0.42, 0, 0],
      footR: r.footR, footL: r.footL,
    });
    return keyed([[0, L], [0.14, fling(grip, sitUp), easeOut], [0.3, fling(grip, rise, 0.5), smooth], [0.45, r, smooth]]);
  }
  // push up on the arms, a foot comes through, step up and stand
  const push = P(mix(L, r, 0.3), {
    hipsPos: [0, 0.34 - HIPS_REST_Y, -0.34], hips: [-1.05, 0, 0], spine: [0.15, 0, 0], chest: [0.15, 0, 0], head: [0.45, 0.3, 0],
    footR: ft(0.15, ANKLE_Y + 0.02, 0.24, -1.9, -0.2), footL: ft(-0.13, ANKLE_Y + 0.02, 0.2, -1.9, 0.2), skirt: SIT_SKIRT,
  });
  const stepUp = P(mix(L, r, 0.75), {
    hipsPos: [0, -0.15, -0.1], hips: [-0.55, 0, 0], spine: [0.05, 0, 0], chest: [0.05, 0, 0], head: [0.45, 0, 0],
    footR: ft(0.16, ANKLE_Y, -0.22, 0, -0.2), footL: ft(-0.15, ANKLE_Y + 0.06, 0.26, -0.7, 0.2), skirt: SIT_SKIRT,
  });
  return keyed([[0, L], [0.13, push, easeOut], [0.3, stepUp, smooth], [0.45, r, smooth]]);
}

/** a slower, heavier fall (0.7 s) that ends lying limp: held on the last key */
function deathPose(grip: Grip, back: boolean) {
  const r = READY[grip], D = lying(grip, back, 0, 1);
  if (back) {
    // the blow rocks the body back, the knees give, it sits down hard and tips over onto the back
    const recoil = shift(P(bend(r, { hips: [0.12, 0, 0], spine: [0.15, 0, 0], chest: [0.2, 0, 0], head: [0.35, 0, 0] }), {
      hipsPos: [0, -0.03, 0.06],
    }), [0.02, 0.08, 0.04], [-0.02, 0.08, 0.04]);
    const buckle = shift(P(bend(r, { hips: [-0.12, 0.1, 0.05], spine: [-0.05, 0, 0], chest: [-0.08, 0, 0], head: [-0.4, 0.1, 0] }), {
      hipsPos: [0, -0.13, 0.06],
    }), [0.02, -0.1, 0.05], [-0.02, -0.1, 0.05]);
    const sit = P(mix(r, D, 0.5), {
      hipsPos: [0, 0.32 - HIPS_REST_Y, 0.28], hips: [0.6, 0.05, 0], spine: [0.05, 0, 0], chest: [0.05, 0, 0], head: [-0.35, 0.2, 0],
      footR: ft(0.16, ANKLE_Y, -0.2, 0.6, -0.35), footL: ft(-0.15, ANKLE_Y + 0.02, -0.24, 0.6, 0.35), skirt: SIT_SKIRT,
    });
    const slap = P(D, { hipsPos: [0, LIE_Y + 0.025 - HIPS_REST_Y, LIE_Z], head: [-0.3, 0.4, 0] });
    return keyed([[0, r], [0.12, recoil, easeOut], [0.3, fling(grip, buckle, 0.6), smooth], [0.47, fling(grip, sit), easeIn], [0.6, slap, easeIn], [0.7, D, smooth]]);
  }
  // struck from behind: the back arches, the knees sag, the body topples forward onto its front
  const recoil = shift(P(bend(r, { hips: [0.1, 0, 0], spine: [0.08, 0, 0], chest: [0.1, 0, 0], head: [0.3, 0, 0] }), {
    hipsPos: [0, -0.03, -0.08],
  }), [0.02, 0.06, 0.06], [-0.02, 0.06, 0.06]);
  const sag = shift(P(bend(r, { hips: [-0.2, 0, 0], spine: [-0.08, 0, 0], chest: [-0.12, 0, 0], head: [-0.25, 0, 0] }), {
    hipsPos: [0, -0.16, 0.02],
    footR: ft(0.16, ANKLE_Y + 0.05, 0.2, -0.4, -0.2), footL: ft(-0.15, ANKLE_Y + 0.07, 0.24, -0.6, 0.2), skirt: SIT_SKIRT,
  }), [0.02, -0.12, 0.02], [-0.02, -0.12, 0.02]);
  const topple = P(mix(r, D, 0.55), {
    hipsPos: [0, -0.34, -0.22], hips: [-0.95, 0, 0], spine: [-0.05, 0, 0], chest: [-0.05, 0, 0], head: [0.3, 0.3, 0],
    footR: ft(0.16, ANKLE_Y + 0.08, 0.2, -1.2, -0.25), footL: ft(-0.15, ANKLE_Y + 0.1, 0.24, -1.3, 0.25), skirt: SIT_SKIRT,
  });
  const slap = P(D, { hipsPos: [0, LIE_Y + 0.025 - HIPS_REST_Y, -LIE_Z], head: [0.3, 0.8, 0] });
  return keyed([[0, r], [0.12, recoil, easeOut], [0.32, sag, smooth], [0.5, topple, easeIn], [0.62, slap, easeIn], [0.7, D, smooth]]);
}

// ------------------------------------------------------------------ the dummy

type DummyPose = Record<DummyBoneName, E>;
const still = (): DummyPose => ({ root: [0, 0, 0], post: [0, 0, 0], head: [0, 0, 0], armR: [0, 0, 0], armL: [0, 0, 0] });

/** a faint sway of the post, the head and straw arms trailing it (2.4 s loop) */
function dummyIdle(t: number): DummyPose {
  const w = (t / 2.4) * TAU, a = Math.sin(w), b = Math.cos(w), l = Math.sin(w - 0.7);
  return { ...still(), post: [0.012 * a, 0, 0.008 * b], head: [0.015 * l, 0, -0.01 * l], armR: [0.03 * l, 0, 0.02 * b], armL: [0.03 * l, 0, -0.02 * b] };
}

/** the spike's damped-spring rock (hitReactClip(1)), away from the attacker's side; identity at both ends */
function dummyHit(side: Side) {
  const spring = (t: number, a: number, w: number, l: number) => (t <= 0 ? 0 : a * Math.exp(-l * t) * Math.sin(w * t));
  // the post's tip direction: x + rocks back, z + rocks toward −X
  const [sx, sz] = side === 'F' ? [1, 0.25] : side === 'B' ? [-1, -0.25] : side === 'L' ? [0.2, -1] : [0.2, 1];
  return (t: number): DummyPose => {
    const k = t >= 0.9 - 1e-9 ? 0 : 1;
    const post = spring(t, 0.42, 15, 5.5) * k, head = spring(t - 0.04, 0.5, 13, 4.5) * k, flap = spring(t - 0.02, 0.6, 18, 5) * k;
    return {
      ...still(),
      post: [post * sx, 0, post * sz],
      head: [head * 0.8 * sx, 0, head * (0.8 * sz - 0.5 * sx)],
      armR: [flap * 0.4, 0, flap],
      armL: [flap * 0.4, 0, -flap],
    };
  };
}

/** the post tips backward to lie flat (pivoting at its foot), a small bounce, the arms flop */
function dummyDeath(t: number): DummyPose {
  const x = keyedN([[0, 0], [0.1, -0.06, easeOut], [0.5, 1.5, easeIn], [0.58, 1.36, easeOut], [0.7, 1.45, smooth]], t);
  const flop = keyedN([[0, 0], [0.5, 0.2, easeIn], [0.56, -0.5, easeOut], [0.7, -0.35, smooth]], t);
  return { ...still(), post: [x, 0, 0.04 * Math.min(1, t / 0.5)], head: [flop * 0.4, 0.1 * Math.min(1, t / 0.6), 0], armR: [flop, 0, 0.5 * Math.min(1, t / 0.6)], armL: [flop, 0, -0.4 * Math.min(1, t / 0.6)] };
}

/** the practice swing: armR winds back, swings forward through the target with a turn of the post */
function dummySwing(t: number): DummyPose {
  const arm = keyedN([[0, 0], [0.3, -0.7, easeOut], [0.4, 1.35, lin], [0.6, 1.0, easeOut], [1.0, 0, smooth]], t);
  const yaw = keyedN([[0, 0], [0.3, -0.12, easeOut], [0.4, 0.18, lin], [0.6, 0.12, easeOut], [1.0, 0, smooth]], t);
  const out = keyedN([[0, 0], [0.3, 0.25, easeOut], [0.4, 0.4, lin], [0.6, 0.3, easeOut], [1.0, 0, smooth]], t);
  return { ...still(), post: [0, yaw, 0], head: [0, -yaw * 0.5, 0], armR: [arm, 0, out], armL: [-arm * 0.15, 0, -0.05 * Math.abs(arm)] };
}

/** keyed numbers (a key's easing shapes the segment that ends at it) */
function keyedN(keys: [number, number, ((x: number) => number)?][], t: number): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1, e] = keys[i], [t0, v0] = keys[i - 1];
    if (t <= t1) return v0 + (v1 - v0) * (e ?? smooth)((t - t0) / (t1 - t0));
  }
  return keys[keys.length - 1][1];
}

// ------------------------------------------------------------------ the clip table

/** the practice dummy's swing (it keeps basic_melee animated) and the provisional attacks share these */
export const SWING_MARKERS: ClipMarkers = { windEnd: 0.3, contact: [0.4], followEnd: 0.6 };

type Def = Omit<ClipDef, 'grip' | 'pose'> & { pose: (grip: Grip) => (t: number) => Pose };
/**
 * Keeps every held item (its whole hull, hilt and butt included) out of the head, hips and thigh volumes:
 * the solver's own check spares the hilt near the face. The hold is pushed out along the deepest
 * point's escape direction until it clears by ~1-2 cm (margin for the blend between baked keys).
 */
export function clear(p: Pose, grip: Grip): Pose {
  let out = p;
  for (let it = 0; it < 16; it++) {
    const { pos, rot } = fk(out, grip);
    const vols = bodyVols((b) => pos[b], (b) => rot[b]);
    let deep = 0.012, push: THREE.Vector3 | null = null, side: 'main' | 'off' = 'main';
    for (const f of weaponFrames(grip))
      for (const h of f.hull) {
        const w = new THREE.Vector3(...h).applyQuaternion(rot[f.bone]).add(pos[f.bone]);
        for (const v of vols) {
          const g = volGap(w, v);
          if (g < deep) {
            const a = new THREE.Vector3(...v.a), ab = new THREE.Vector3(...v.b).sub(a);
            const k = THREE.MathUtils.clamp(w.clone().sub(a).dot(ab) / ab.lengthSq(), 0, 1);
            deep = g;
            push = w.clone().sub(a.addScaledVector(ab, k)).normalize().multiplyScalar(-g + 0.02);
            side = f.bone === 'weaponR' ? 'main' : 'off';
          }
        }
      }
    if (!push) break;
    const { chestQ } = chestFrame(out);
    const d = push.applyQuaternion(chestQ.clone().invert());
    const h = side === 'main' || !out.off ? out.main : out.off;
    const moved: Hold = { ...h, p: [h.p[0] + d.x, h.p[1] + d.y, h.p[2] + d.z] };
    out = side === 'main' || !out.off ? { ...out, main: moved } : { ...out, off: moved };
  }
  return out;
}

/** the hold offsets (chest frame) the clearance pass adds, sampled every 1/240 s and smoothed over time */
function smoothClearance(base: (t: number) => Pose, grip: Grip, span: Span) {
  const n = Math.ceil(span.duration * 240) + 1;
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const raw = Array.from({ length: n }, (_, i) => {
    const p = base(Math.min(span.duration, i / 240)), c = clear(p, grip);
    return { main: sub(c.main.p, p.main.p), off: p.off && c.off ? sub(c.off.p, p.off.p) : ([0, 0, 0] as V3) };
  });
  const m = smoothSamples(raw.map((r) => r.main), span.loop), o = smoothSamples(raw.map((r) => r.off), span.loop);
  return { main: (t: number) => sampleAt(m, t), off: (t: number) => sampleAt(o, t) };
}

/**
 * Every sample through the wrist, the ground pass and the clearance pass (the keys alone are not
 * enough: the blend between two can overshoot). The ground lifts and clearance pushes are smoothed over
 * time so nothing pops; a last clear() takes what is left, and fixKeys cleans the blend between the
 * baked keys.
 */
export const wristed = (pose: (grip: Grip) => (t: number) => Pose, span: Span & { additive?: boolean; keepRigid?: boolean }) => (grip: Grip) => {
  // keepRigid: the clip's keys already carry each item's angle on the hand (Hold.rigid, blended between keys;
  // the axe's on the main hold, the bow's on the off hold)
  const f = pose(grip), base = (t: number) => {
    const p = f(t);
    return span.keepRigid && (p.main.rigid || p.off?.rigid) ? p : wrist(p, grip);
  };
  let done: ((t: number) => Pose) | null = null;
  return (t: number) => {
    if (!done) {
      // an additive hit plays on top of whatever pose is under it: the ground and the blend are that clip's
      const grounded = span.additive ? base : settleGround(base, grip, span), off = smoothClearance(grounded, grip, span);
      const add = (h: Hold, d: V3): Hold => ({ ...h, p: [h.p[0] + d[0], h.p[1] + d[1], h.p[2] + d[2]] });
      const cleared = (u: number) => {
        const p = grounded(u);
        return clear({ ...p, main: add(p.main, off.main(u)), off: p.off ? add(p.off, off.off(u)) : null }, grip);
      };
      done = span.additive ? cleared : fixKeys(cleared, grip, span);
    }
    return done(t);
  };
};

const DEFS: Def[] = [
  ...(['F', 'B', 'L', 'R'] as const).map((s): Def => ({ name: `hit_${s}`, duration: 0.3, fps: 60, loop: false, additive: true, fadeInMs: 0, pose: (g) => hitPose(g, s) })),
  { name: 'stun', duration: 0.56, fps: 30, loop: true, additive: false, fadeInMs: 120, pose: (g) => (t) => stunPose(g, t) },
  { name: 'down_F', duration: 0.35, fps: 60, loop: false, additive: false, fadeInMs: 60, pose: (g) => downPose(g, true) },
  { name: 'down_B', duration: 0.35, fps: 60, loop: false, additive: false, fadeInMs: 60, pose: (g) => downPose(g, false) },
  { name: 'lie_F', duration: 1.0, fps: 30, loop: true, additive: false, fadeInMs: 0, pose: (g) => liePose(g, true) },
  { name: 'lie_B', duration: 1.0, fps: 30, loop: true, additive: false, fadeInMs: 0, pose: (g) => liePose(g, false) },
  { name: 'getup_F', duration: 0.45, fps: 60, loop: false, additive: false, fadeInMs: 0, pose: (g) => getupPose(g, true) },
  { name: 'getup_B', duration: 0.45, fps: 60, loop: false, additive: false, fadeInMs: 0, pose: (g) => getupPose(g, false) },
  { name: 'death_F', duration: 0.7, fps: 60, loop: false, additive: false, fadeInMs: 60, pose: (g) => deathPose(g, true) },
  { name: 'death_B', duration: 0.7, fps: 60, loop: false, additive: false, fadeInMs: 60, pose: (g) => deathPose(g, false) },
];

const DUMMY_DEFS: ClipDef[] = [
  { name: 'idle', grip: 'dummy', duration: 2.4, fps: 30, loop: true, additive: false, fadeInMs: 150, pose: dummyIdle },
  ...(['F', 'B', 'L', 'R'] as const).map((s): ClipDef => ({ name: `hit_${s}`, grip: 'dummy', duration: 0.9, fps: 60, loop: false, additive: true, fadeInMs: 0, pose: dummyHit(s) })),
  { name: 'death', grip: 'dummy', duration: 0.7, fps: 60, loop: false, additive: false, fadeInMs: 60, pose: dummyDeath },
  { name: 'swing', grip: 'dummy', duration: 1.0, fps: 60, loop: false, additive: false, fadeInMs: 60, pose: dummySwing, markers: SWING_MARKERS },
];

export const REACT_DEFS: readonly ClipDef[] = [
  ...GRIPS.flatMap((grip) => DEFS.map(({ pose, ...d }) => ({ ...d, grip, pose: wristed(pose, d)(grip) }))),
  ...DUMMY_DEFS,
];
