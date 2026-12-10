// Base attack clips of the twin daggers (spec 6.8, 双短剣 column): daggers_cut_low / _mid / _high (one
// key set, daggerCut(aimY): the height the right hand cuts through), smoke_ball, vial_throw, low_leap.
//
// Model space: faces -Z, right hand at +X. Euler x − leans forward, y + turns left. Both daggers ride
// their forearms at the READY angle (react.ts wrist: the D2 seam has no give), so a blade is aimed by
// where its hand goes and which way its elbow points: `aimedD` searches each key's hand place and
// elbow for the forearm that lays each blade closest to the key's `dir`. The right blade sticks out of
// the thumb side of the fist; the left is held reversed, its blade down along the little finger.
import * as THREE from 'three/webgpu';
import { ANKLE_Y, easeIn, easeOut, type Foot, foot, type Hold, keyed, lin, mix, n3, PM, P, type Pose, READY, smooth } from '../author';
import type { ClipDef } from '../bake';
import { INFANTRY_BONES, type V3, weaponFrames } from '../bones';
import { bodyVols, chestFrame, emptyStats, solvePose, type Vol, volGap } from '../solve';
import { attack, attackDefs, onFeet, steps } from './attacks-shieldsword';
import { wrist } from './react';
import { fkLocal } from './settle';

export const R = READY.daggers;
const FR0 = R.footR, FL0 = R.footL;
const TAU = Math.PI * 2;
const SHOULDER = {
  main: new THREE.Vector3(...INFANTRY_BONES.find((b) => b.name === 'upperArmR')!.at),
  off: new THREE.Vector3(...INFANTRY_BONES.find((b) => b.name === 'upperArmL')!.at),
};
/** the right dagger's hull points come first in weaponPts, then the left's */
const NR = weaponFrames('daggers')[0].hull.length, NL = weaponFrames('daggers')[1].hull.length;

// ------------------------------------------------------------------ aiming a blade fixed on the forearm

/** the chest (the body volumes stop at the belly): a blade laid across it reads as through the body */
function chestVol(p: THREE.Vector3, q: THREE.Quaternion): Vol {
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  return { a: p.toArray() as V3, b: p.clone().addScaledVector(up, 0.22).toArray() as V3, r: 0.15, head: false };
}
/** a dagger's blade direction (pommel -> tip, hull points 0 and 1) and its hull's gap to the head, chest, hips and thighs */
function blade(s: ReturnType<typeof solvePose>, side: 'main' | 'off') {
  const at = side === 'main' ? 0 : NR, n = side === 'main' ? NR : NL;
  const { pos, rot } = fkLocal(s.q, s.hipsP), vols = [...bodyVols((b) => pos[b], (b) => rot[b]), chestVol(pos.chest, rot.chest)];
  let gap = Infinity;
  for (let k = at; k < at + n; k++) for (const v of vols) gap = Math.min(gap, volGap(s.weaponPts[k], v));
  return { dir: s.weaponPts[at + 1].clone().sub(s.weaponPts[at]).normalize(), gap };
}

/** arm reach (shoulder to hand) */
const REACH = 0.484;
/**
 * A hand folded onto its shoulder or the arm locked straight leaves the forearm's direction to chance:
 * the smallest step of the hand between two keys then flicks the blade round. Keep the reach in between.
 */
const reachCost = (d: number) => 6 * Math.max(0, 0.55 * REACH - d) + 6 * Math.max(0, d - 0.9 * REACH);
/**
 * Each hand's elbow turned round the shoulder–hand line, and the hand moved up to 12 cm across and 5 cm up or down, to where the
 * dagger (fixed on the forearm) lies closest to the hold's `dir`; near the authored hand and pole, the
 * elbow kept from flying up and near the previous key's, the arm neither folded nor locked straight, the blade clear of the
 * head, hips and thighs.
 */
function aimedD(p: Pose, prev: { main: V3; off: V3 } | null): Pose {
  let out = wrist(p, 'daggers');
  const { chestQ } = chestFrame(p);
  for (const side of ['main', 'off'] as const) {
    const h = out[side]!;
    const want = new THREE.Vector3(...h.dir).normalize().applyQuaternion(chestQ);
    const a = new THREE.Vector3(...h.pole).normalize();
    let best = out, score = Infinity;
    const D = [-0.12, -0.06, 0, 0.06, 0.12];
    for (const dx of D) for (const dy of [-0.05, 0, 0.05]) for (const dz of D) {
      const hp = new THREE.Vector3(h.p[0] + dx, h.p[1] + dy, h.p[2] + dz);
      const d = hp.clone().sub(SHOULDER[side]).normalize();
      const u = a.clone().addScaledVector(d, -a.dot(d)).normalize(), v = d.clone().cross(u);
      for (let i = 0; i < 24; i++) {
        const th = (i / 24) * TAU, pole = u.clone().multiplyScalar(Math.cos(th)).addScaledVector(v, Math.sin(th));
        const q: Pose = { ...out, [side]: { ...h, p: hp.toArray() as V3, pole: pole.toArray() as V3 } };
        const st = emptyStats(), s = solvePose(q, 'daggers', st), b = blade(s, side);
        const pw = pole.clone().applyQuaternion(chestQ), pr = prev ? new THREE.Vector3(...prev[side]) : null;
        const sc = (1 - b.dir.dot(want)) * 2 + 0.3 * Math.hypot(dx, dy, dz) + 0.1 * (1 - Math.cos(th)) + 0.4 * Math.max(0, pw.y - 0.6)
          + 4 * (side === 'main' ? st.mainMiss : st.offMiss) + 8 * Math.max(0, 0.03 - b.gap) + reachCost(hp.distanceTo(SHOULDER[side]))
          + (pr ? 0.3 * (1 - pole.dot(pr)) + 2 * Math.max(0, 0.2 - pole.dot(pr)) : 0);
        if (sc < score) { score = sc; best = q; }
      }
    }
    out = best;
  }
  return out;
}
/** keyed poses with every key's hands and elbows aimed for the daggers (READY keys stay as they are) */
export const keyedD = (keys: [number, Pose, ((x: number) => number)?][]) => {
  let prev: { main: V3; off: V3 } | null = null;
  return keyed(keys.map(([t, p, e]): [number, Pose, ((x: number) => number)?] => {
    const a = p === R ? p : aimedD(p, prev);
    prev = { main: n3(...a.main.pole), off: n3(...a.off!.pole) };
    return [t, a, e];
  }));
};

type Torso = Pick<Pose, 'hipsPos' | 'hips' | 'spine' | 'chest' | 'head'>;
const torso = (hipsPos: V3, hips: V3, spine: V3, chest: V3, head: V3): Torso => ({ hipsPos, hips, spine, chest, head });
/** a hold in model space: the hand, the blade's direction, the elbow's */
export const h = (p: V3, dir: V3, pole: V3): Partial<Hold> => ({ p, dir, pole });
/** a pose with this torso and both holds given in model space */
export const at = (t: Torso, main: Partial<Hold>, off: Partial<Hold>, o: Partial<Pose> = {}): Pose => PM(P(R, { ...t, ...o }), {}, main, off);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

// ------------------------------------------------------------------ daggerCut: right forehand slash, the left reversed one after

/** the two feet of the cuts: the right foot back, the left lunging in */
const FR_BACK = foot(0.18, 0.16, 0, ANKLE_Y, -0.35), FL_LUNGE = foot(-0.15, -0.34, 0, ANKLE_Y, 0.1);

/**
 * One key set for the three cuts. `aimY` is the right hand's model-space height at contact: it sets the
 * contact key's hand height, and how far the body drops (a low cut) or reaches (the high cut, a thrust
 * of the right arm at head height). Wind-up and recovery keys are shared.
 */
export function daggerCut(aimY: number): (t: number) => Pose {
  // 0 at the mid cut, 1 at the low cut: how far the hips sink and the body folds at contact
  const low = clamp((1.15 - aimY) / 0.4, 0, 1), high = clamp((aimY - 1.15) / 0.3, 0, 1);
  // wound: the chest coiled right, the right blade cocked back level beside the right shoulder, the left blade up in guard
  // (Task 43 fix round 1: coiled further, like slash_h, so the cut can span the 95° cone)
  const wind = at(torso([0, -0.08, 0.03], [0.02, -0.3, 0], [0.02, -0.18, 0], [0.03, -0.26, 0], [0, 0.62, 0]),
    h([0.5, 1.08, 0.08], n3(0.4, 0.15, 0.9), n3(0.8, -0.5, 0.3)),
    h([-0.2, 1.04, -0.32], n3(-0.1, -0.6, -0.8), n3(-0.8, -0.5, 0.2)));
  // the cut: the chest unwinding left through the target; the right blade level and leading left (the
  // high cut: the arm long, the point forward), the left blade cocked back at the left hip
  const cutHand: V3 = [0.24 - 0.04 * high, aimY, -0.3 - 0.12 * high];
  const cutDir = high > 0.5 ? n3(-0.1, 0.12, -1) : n3(-0.7, -0.12 - 0.1 * low, -0.7);
  const cut = at(torso([0, -0.1 - 0.16 * low, -0.06 - 0.04 * low], [-0.04 - 0.22 * low, 0.16 - 0.06 * high, 0], [-0.08 - 0.12 * low, 0.12, 0],
    [-0.06 - 0.06 * low + 0.04 * high, 0.15, 0], [0.12 + 0.3 * low - 0.08 * high, -0.25, 0]),
  h(cutHand, cutDir, n3(0.8, -0.5, 0.3)),
  h([-0.42, 0.98, 0.02], n3(-0.3, -0.6, 0.75), n3(-0.8, -0.5, 0.2)));
  // through (Task 43 fix round 1): the right blade carried on round to the left past the cone's left edge,
  // the body unwound further (hips +0.5); the left blade still cocked back at the left hip, out of its way
  const through = at(torso([0, -0.1 - 0.14 * low, -0.06 - 0.03 * low], [-0.05 - 0.2 * low, 0.5, 0], [-0.08 - 0.1 * low, 0.3, 0],
    [-0.06 - 0.05 * low, 0.3, 0], [0.12 + 0.26 * low, -0.72, 0]),
  h([-0.32, Math.min(aimY, 1.2) - 0.04, -0.3], n3(-0.95, -0.12 - 0.1 * low, 0.25), n3(0.6, -0.7, 0.3)),
  h([-0.44, 0.98, 0.08], n3(-0.3, -0.6, 0.75), n3(-0.8, -0.5, 0.2)));
  // the left cut: the chest swinging back right, the reversed blade slashing across in front; the right
  // hand snapped back to the right side out of its way
  const left = at(torso([0, -0.1 - 0.1 * low, -0.06], [-0.04 - 0.12 * low, -0.08, 0], [-0.07 - 0.06 * low, -0.1, 0], [-0.05, -0.14, 0], [0.12 + 0.15 * low, 0.18, 0]),
    h([0.36, 1.02, -0.14], n3(0.1, 0.2, -1), n3(0.9, -0.4, 0.2)),
    h([-0.02, 1.08 - 0.18 * low, -0.44], n3(0.55, -0.55, -0.6), n3(-0.8, -0.4, 0.4)));
  const follow = at(torso([0, -0.1 - 0.06 * low, -0.05], [-0.04 - 0.06 * low, -0.24, 0], [-0.06, -0.16, 0], [-0.05, -0.2, 0], [0.1 + 0.1 * low, 0.36, 0]),
    h([0.34, 0.98, -0.12], n3(0.1, 0.2, -1), n3(0.9, -0.4, 0.2)),
    h([0.28, 0.98 - 0.12 * low, -0.3], n3(0.85, -0.45, -0.25), n3(-0.6, -0.6, 0.5)));
  // on the way: the blade comes round level past the right side and points at the target just before the
  // cut, so the swing stays flat and clear of the head (between keys the hand would draw in and flick the blade up)
  const swing = PM(mix(wind, cut, 0.55), {}, h([0.46, (1.08 + aimY) / 2, -0.28], n3(0.45, 0, -0.9), n3(0.8, -0.5, 0.3)));
  const arc = PM(mix(wind, cut, 0.8), {}, h([0.36, (1.08 + aimY * 3) / 4, -0.34 - 0.06 * high], n3(0, 0.05, -1), n3(0.8, -0.5, 0.3)));
  const body = keyedD([[0, R], [0.16, wind, easeOut], [0.2, swing, easeIn], [0.21, arc, lin], [0.22, cut, lin], [0.255, through, easeOut], [0.29, left, smooth], [0.34, follow, easeOut],
    [0.5, mix(follow, R, 0.5), smooth], [0.72, R, smooth], [0.8, R]]);
  return onFeet(body,
    steps([[0, FR0], [0.12, FR_BACK], [0.5, FR_BACK], [0.7, FR0]]),
    steps([[0, FL0], [0.1, FL0], [0.23, FL_LUNGE], [0.46, FL_LUNGE], [0.66, FL0]]));
}

// ------------------------------------------------------------------ smoke_ball: crouch, the ball dashed down at the feet

function smokeBall() {
  // the right hand up by the shoulder with the ball (the blade up), the left blade in guard
  const gather = at(torso([0, -0.05, 0.02], [0.02, -0.1, 0], [0.02, -0.06, 0], [0.02, -0.1, 0], [0, 0.18, 0]),
    h([0.38, 1.32, -0.02], n3(0.1, 1, 0.3), n3(0.9, -0.4, 0.2)),
    h([-0.16, 1.04, -0.3], n3(0.3, -0.9, -0.1), n3(-0.8, -0.5, 0.2)));
  // dashed down: a deep crouch, the right fist down before the feet; the left forearm up across the face
  const down = at(torso([0, -0.3, 0.08], [-0.34, 0.06, 0], [-0.16, 0.04, 0], [-0.1, 0.04, 0], [0.4, -0.06, 0]),
    h([0.2, 0.36, -0.36], n3(0.1, -0.5, -1), n3(0.8, 0.1, 0.5)),
    h([-0.26, 1.02, -0.42], n3(0.2, -0.7, -0.6), n3(-0.8, -0.3, 0.3)));
  // hunkered in the cloud, both blades ready low
  const hunker = at(torso([0, -0.27, 0.06], [-0.28, 0.0, 0], [-0.12, 0, 0], [-0.08, 0, 0], [0.3, 0, 0]),
    h([0.3, 0.6, -0.32], n3(0.1, -0.1, -1), n3(0.8, -0.4, 0.4)),
    h([-0.28, 0.66, -0.3], n3(-0.2, -1, -0.2), n3(-0.8, -0.5, 0.3)));
  const body = keyedD([[0, R], [0.2, gather, easeOut], [0.35, down, easeIn], [0.45, mix(down, hunker, 0.4), easeOut], [0.7, hunker, smooth],
    [1.0, R, smooth], [1.1, R]]);
  const FR_W = foot(0.22, 0.14, 0, ANKLE_Y, -0.35), FL_W = foot(-0.2, -0.14, 0, ANKLE_Y, 0.25);
  return onFeet(body,
    steps([[0, FR0], [0.14, FR0], [0.3, FR_W], [0.82, FR_W], [1.0, FR0]]),
    steps([[0, FL0], [0.2, FL0], [0.34, FL_W], [0.86, FL_W], [1.04, FL0]]));
}

// ------------------------------------------------------------------ vial_throw: an underarm lob with the left hand

function vialThrow() {
  // the left shoulder drawn back (hips turned left), the left hand swung down behind the hip
  const back = at(torso([0, -0.1, 0.06], [0.04, 0.3, 0], [0.04, 0.12, 0], [0.04, 0.14, 0], [0.02, -0.4, 0]),
    h([0.22, 1.04, -0.3], n3(0.1, 0.25, -1), n3(0.9, -0.4, 0.2)),
    h([-0.34, 0.7, 0.26], n3(-0.2, -0.4, 1), n3(-0.6, -0.2, 0.7)));
  // released: the arm long and up in front at chest height, the hips turned through to the right
  const release = at(torso([0, -0.08, -0.08], [-0.05, -0.18, 0], [-0.05, -0.1, 0], [-0.04, -0.12, 0], [0.04, 0.24, 0]),
    h([0.34, 0.96, -0.06], n3(0.1, 0.2, -1), n3(0.9, -0.4, 0.2)),
    h([-0.1, 1.16, -0.46], n3(0.2, -0.5, -1), n3(-0.6, -0.7, 0.3)));
  const follow = at(torso([0, -0.07, -0.08], [-0.04, -0.24, 0], [-0.04, -0.12, 0], [-0.02, -0.14, 0], [-0.02, 0.28, 0]),
    h([0.34, 0.96, -0.06], n3(0.1, 0.2, -1), n3(0.9, -0.4, 0.2)),
    h([-0.06, 1.32, -0.4], n3(0.2, -0.3, -1), n3(-0.6, -0.7, 0.2)));
  const body = keyedD([[0, R], [0.14, mix(R, back, 0.6), easeOut], [0.26, back, smooth], [0.35, release, easeIn], [0.45, follow, easeOut],
    [0.6, mix(follow, R, 0.4), smooth], [0.85, R, smooth], [0.95, R]]);
  // the right foot steps in under the throw
  const FR_IN = foot(0.15, -0.2, 0, ANKLE_Y, -0.15);
  return onFeet(body,
    steps([[0, FR0], [0.2, FR0], [0.34, FR_IN], [0.6, FR_IN], [0.82, FR0]]),
    steps([[0, FL0], [0.95, FL0]]));
}

// ------------------------------------------------------------------ low_leap: a low dive, the body flat, both blades forward

function lowLeap() {
  // sunk low, both blades drawn back by the hips
  const crouch = at(torso([0, -0.24, 0.06], [-0.4, 0, 0], [-0.14, 0, 0], [-0.1, 0, 0], [0.5, 0, 0]),
    h([0.34, 0.62, 0.06], n3(0.1, -0.3, -1), n3(0.8, -0.2, 0.5)),
    h([-0.34, 0.62, 0.06], n3(-0.1, -1, 0.2), n3(-0.8, -0.2, 0.5)));
  // off the ground: the body pitched flat forward, the blades cocked back at the shoulders
  const fly = at(torso([0, -0.16, -0.14], [-0.95, 0, 0], [-0.16, 0, 0], [-0.1, 0, 0], [0.95, 0, 0]),
    h([0.3, 0.66, -0.52], n3(0.1, 0.1, -1), n3(0.8, 0.3, 0.5)),
    h([-0.3, 0.66, -0.52], n3(-0.1, -0.6, -0.8), n3(-0.8, 0.3, 0.5)));
  // the strike: both arms long in front, the blades forward
  const strike = at(torso([0, -0.17, -0.16], [-1.0, 0, 0], [-0.16, 0, 0], [-0.08, 0, 0], [0.95, 0, 0]),
    h([0.16, 0.64, -0.98], n3(0, -0.1, -1), n3(0.8, 0.4, 0.4)),
    h([-0.16, 0.64, -0.98], n3(0.2, -0.4, -1), n3(-0.8, 0.4, 0.4)));
  // cut through: the blades swept out to the sides
  const through = at(torso([0, -0.18, -0.14], [-0.85, 0, 0], [-0.14, 0, 0], [-0.08, 0, 0], [0.85, 0, 0]),
    h([0.5, 0.68, -0.66], n3(0.8, 0, -0.6), n3(0.6, 0.6, 0.4)),
    h([-0.5, 0.68, -0.66], n3(-0.7, -0.4, -0.6), n3(-0.6, 0.6, 0.4)));
  // landed: low and wide, the blades out low
  const land = at(torso([0, -0.26, -0.04], [-0.45, 0, 0], [-0.14, 0, 0], [-0.08, 0, 0], [0.55, 0, 0]),
    h([0.4, 0.6, -0.36], n3(0.3, -0.2, -1), n3(0.8, -0.3, 0.4)),
    h([-0.4, 0.6, -0.36], n3(-0.3, -1, -0.2), n3(-0.8, -0.3, 0.4)));
  const body = keyedD([[0, R], [0.1, crouch, easeOut], [0.25, fly, smooth], [0.3, strike, easeIn], [0.4, through, easeOut], [0.52, land, smooth],
    [0.75, mix(land, R, 0.5), smooth], [0.94, R, smooth], [1.0, R]]);
  // the feet: wide in the crouch, the back (right) leg trailing long and the left tucked through the flight
  const FR_C = foot(0.18, 0.18, 0, ANKLE_Y, -0.3), FL_C = foot(-0.16, -0.14, 0, ANKLE_Y, 0.15);
  const FR_PUSH: Foot = { p: [0.18, ANKLE_Y + 0.04, 0.26], pitch: -0.6, yaw: -0.3 };
  const FR_AIR: Foot = { p: [0.16, 0.42, 0.4], pitch: -1.0, yaw: -0.2 }, FL_AIR: Foot = { p: [-0.15, 0.34, -0.1], pitch: -0.5, yaw: 0.1 };
  const FR_L = foot(0.2, 0.12, 0, ANKLE_Y, -0.3), FL_L = foot(-0.17, -0.28, 0, ANKLE_Y, 0.15);
  return onFeet(body,
    steps([[0, FR0], [0.08, FR_C], [0.17, FR_PUSH], [0.27, FR_AIR], [0.42, FR_AIR], [0.5, FR_L], [0.76, FR_L], [0.94, FR0]]),
    steps([[0, FL0], [0.1, FL_C], [0.16, FL_C], [0.26, FL_AIR], [0.42, FL_AIR], [0.5, FL_L], [0.78, FL_L], [0.96, FL0]]));
}

// ------------------------------------------------------------------ the clip table

export const DAGGER_ATTACKS: readonly ClipDef[] = attackDefs('daggers', [
  attack('daggers_cut_low', 0.8, 0.18, [0.22], 0.34, [0.18, 0.34], () => daggerCut(0.75)),
  attack('daggers_cut_mid', 0.8, 0.18, [0.22], 0.34, [0.18, 0.34], () => daggerCut(1.15)),
  attack('daggers_cut_high', 0.8, 0.18, [0.22], 0.34, [0.18, 0.34], () => daggerCut(1.45)),
  attack('smoke_ball', 1.1, 0.33, [0.35], 0.45, null, smokeBall),
  attack('vial_throw', 0.95, 0.33, [0.35], 0.45, null, vialThrow),
  attack('low_leap', 1.0, 0.25, [0.3], 0.4, [0.25, 0.45], lowLeap),
]);
