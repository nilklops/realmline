// Base attack clips of the two-hand axe (spec 6.8, 両手斧 column): axe_chop (the spike's axePose keys,
// spec 6.15), axe_spin, wind_blade, ground_split, axe_raise, roar.
//
// Model space: faces -Z, right hand at +X. Euler x − leans forward, y + turns left. The axe frame's `up`
// is the blade's edge; offOnMain puts the left hand on the haft (0.21 m below the right hand).
import { ANKLE_Y, easeIn, easeOut, type Foot, foot, type Hold, keyed, lin, mix, n3, P, PM, type Pose, READY, smooth } from '../author';
import type { ClipDef } from '../bake';
import * as THREE from 'three/webgpu';
import { INFANTRY_BONES, type V3 } from '../bones';
import { bodyVols, emptyStats, solvePose, volGap } from '../solve';
import { attack, attackDefs, bitten, onFeet, selfClip, steps } from './attacks-shieldsword';
import { axeGrip, wrist } from './react';
import { fkLocal } from './settle';

const R = READY.axe;
const FR0 = R.footR, FL0 = R.footL;
const TAU = Math.PI * 2;
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** both hands on the haft */
export const TWO = { offOnMain: { at: 0.21, w: 1 } };
/** the left hand off the haft, the arm out for balance */
export const ONE = { offOnMain: { at: 0.21, w: 0 }, upperArmL: [0.2, 0, -1.1] as Pose['upperArmL'], forearmL: [0.35, 0, 0] as Pose['forearmL'] };
const SHOULDER_R = new THREE.Vector3(...INFANTRY_BONES.find((b) => b.name === 'upperArmR')!.at);
/** the smallest gap between any axe hull point (the hilt too) and the head, hips and thigh volumes */
function hullGap(s: ReturnType<typeof solvePose>): number {
  const { pos, rot } = fkLocal(s.q, s.hipsP), vols = bodyVols((b) => pos[b], (b) => rot[b]);
  let g = Infinity;
  for (const w of s.weaponPts) for (const v of vols) g = Math.min(g, volGap(w, v));
  return g;
}
/**
 * The haft swings at most AXE_SWING off its bind direction on the hand (react.ts axeGrip; the roll about
 * the haft is free), so it is aimed mostly by the forearm. This turns a key's elbow pole round the
 * shoulder–hand line, and moves the hand up to 20 cm, to where the axe as it will be held (clamped to the
 * grip) lies closest to the axe as authored: near the authored pole and hand, the elbow kept from flying
 * up, the hand within reach, the whole axe clear of the head, hips and thighs.
 */
function aimed(p: Pose, prev: V3 | null): Pose {
  // what was asked: the axe's hull with the haft exactly as authored
  const want = solvePose({ ...p, main: { ...p.main, rigid: undefined } }, 'axe').weaponPts;
  const a = new THREE.Vector3(...p.main.pole).normalize();
  let best = p, score = Infinity;
  const D = [-0.2, -0.1, 0, 0.1, 0.2];
  for (const dx of D) for (const dy of D) for (const dz of D) {
    const hp = new THREE.Vector3(p.main.p[0] + dx, p.main.p[1] + dy, p.main.p[2] + dz);
    const d = hp.clone().sub(SHOULDER_R).normalize();
    const u = a.clone().addScaledVector(d, -a.dot(d)).normalize(), v = d.clone().cross(u);
    for (let i = 0; i < 16; i++) {
      const th = (i / 16) * TAU, pole = u.clone().multiplyScalar(Math.cos(th)).addScaledVector(v, Math.sin(th));
      const q: Pose = { ...p, main: { ...p.main, p: hp.toArray() as V3, pole: pole.toArray() as V3, rigid: undefined } };
      // the axe as it will be held: its angle on the hand kept within the grip's give
      const g = axeGrip(solvePose(q, 'axe').q.weaponR);
      const st = emptyStats(), sol = solvePose({ ...q, main: { ...q.main, rigid: [g.x, g.y, g.z, g.w] } }, 'axe', st);
      let off = 0;
      sol.weaponPts.forEach((w, k) => (off += w.distanceTo(want[k])));
      const s = off / want.length + 0.3 * Math.hypot(dx, dy, dz) + 0.1 * (1 - Math.cos(th)) + 0.4 * Math.max(0, pole.y - 0.3)
        + 4 * st.mainMiss + 2 * st.offMiss + 8 * Math.max(0, 0.03 - hullGap(sol))
        + (prev ? 0.3 * (1 - pole.dot(new THREE.Vector3(...prev))) + 2 * Math.max(0, 0.2 - pole.dot(new THREE.Vector3(...prev))) : 0);
      if (s < score) { score = s; best = q; }
    }
  }
  return best;
}
/** keyed poses with every key's elbow (and hand) aimed for the axe */
export const keyedA = (keys: [number, Pose, ((x: number) => number)?][]) => {
  // each key's elbow also stays near the key before's, so the blend between them never swaps the elbow over;
  // each key carries the axe's angle on the hand (axeGrip), blended between keys on the same hemisphere,
  // so the axe turns smoothly on the hand instead of being re-clamped (and jumping) between the keys
  let prev: V3 | null = null, prevQ: [number, number, number, number] | null = null;
  return keyed(keys.map(([t, p, e]): [number, Pose, ((x: number) => number)?] => {
    const a = wrist(p === R ? p : aimed(p, prev), 'axe', true), r = a.main.rigid!;
    const q: [number, number, number, number] = prevQ && r[0] * prevQ[0] + r[1] * prevQ[1] + r[2] * prevQ[2] + r[3] * prevQ[3] < 0 ? [-r[0], -r[1], -r[2], -r[3]] : r;
    prev = new THREE.Vector3(...a.main.pole).normalize().toArray() as V3;
    prevQ = q;
    return [t, { ...a, main: { ...a.main, rigid: q } }, e];
  }));
};
/** a hold in the spike's terms: haft = the axe's dir, edge = its up */
export const g = (p: V3, haft: V3, edge: V3, pole?: V3): Partial<Hold> => ({ p, dir: haft, up: edge, ...(pole ? { pole } : {}) });

// ------------------------------------------------------------------ axe_chop: the spike's axePose
// Wind-up: weight back onto the rear (right) foot, chest twisted ~37° away, the axe cocked high behind the
// right shoulder, held 70 ms while the lead (left) foot steps in; the swing runs high right -> through the
// target at chest height (the hips lunge forward 24 cm) -> low left. The follow-through ends with the
// head out at the left hip, its edge back and down; the recovery lifts it up the left side, over the
// right shoulder (behind the body plane, away from the target) and down to the ready carry. The keys are
// the spike's, with these changes: the wind-up hand sits ~14 cm further right (the spike's crossed the
// head volume, which now counts the hilt), one lift key at 0.05 takes the axe out to the right before it
// rises, the follow-through haft points lower (the grip's give would otherwise leave it level), every
// key goes through keyedA (elbow and hand aimed for the grip), and the feet step (lifted) between the
// spike's foot keys instead of sliding.

function axeChop() {
  const stance = (k: number) => ({ footR: foot(0.15, lerp(0.06, 0.2, k), 0, ANKLE_Y, -0.25), footL: foot(-0.14, lerp(-0.06, -0.24, k), 0, ANKLE_Y, 0.1) });
  const WIND = P(R, {
    ...stance(1),
    hipsPos: [0, -0.09, 0.07], hips: [0, -0.33, 0], spine: [0.04, -0.18, 0], chest: [0.08, -0.3, 0.04], head: [-0.1, 0.7, 0],
    main: { ...g([0.38, 1.46, 0.06], n3(0.35, 0.7, 0.62), n3(0.1, 0.7, -0.7), n3(0.9, -0.35, -0.2)) },
  });
  const LIFT = PM(mix(R, WIND, 0.4), {}, g([0.44, 1.36, -0.2], n3(0.3, 0.92, 0.25), n3(0.35, 0.1, -1), n3(0.9, -0.4, 0.1)));
  const WIND_PEAK = P(WIND, { hipsPos: [0, -0.1, 0.05], chest: [0.1, -0.3, 0.05], main: { p: [0.33, 1.49, 0.06], dir: n3(0.25, 0.62, 0.76) } });
  const SWING_MID = P(WIND, {
    hipsPos: [0, -0.13, -0.12], hips: [-0.02, -0.05, 0], spine: [-0.1, -0.02, 0], chest: [-0.08, 0.0, 0], head: [0.1, 0.1, 0],
    main: { ...g([0.3, 1.36, -0.3], n3(0.45, 0.6, -0.65), n3(-0.3, -0.2, -1), n3(0.9, -0.3, 0.1)) },
  });
  // at the hit the arm is near full reach and the blade's front corner bites into the target's chest
  const STRIKE = PM(WIND, { hipsPos: [0, -0.15, -0.24], hips: [-0.05, 0.12, 0], spine: [-0.2, 0.1, 0], chest: [-0.12, 0.15, -0.05], head: [0.32, -0.3, 0] },
    g([0.17, 1.2, -0.475], n3(-0.1, -0.06, -1), n3(-1, -0.45, 0.05), n3(0.8, -0.6, 0.2)));
  const STRIKE_END = PM(STRIKE, { hipsPos: [0, -0.16, -0.25], hips: [-0.06, 0.2, 0], spine: [-0.2, 0.13, 0], chest: [-0.12, 0.24, -0.05], head: [0.3, -0.4, 0] },
    g([0.0, 1.08, -0.5], n3(-0.66, -0.25, -0.7), n3(-0.7, -0.3, 0.6)));
  // Task 43: the follow-through carries on round to the left-side (hips +0.58), so the head's arc spans the cone
  const FOLLOW = PM(STRIKE_END, { hipsPos: [0, -0.17, -0.23], hips: [-0.06, 0.58, 0], spine: [-0.22, 0.28, 0], chest: [-0.12, 0.5, -0.04], head: [0.25, -0.95, 0] },
    g([-0.46, 0.9, -0.36], n3(-0.92, -0.5, 0.35), n3(0.3, -0.5, 0.82), n3(0.6, -0.7, -0.3)));
  const FOLLOW_SETTLE = PM(FOLLOW, { hipsPos: [0, -0.15, -0.21] }, g([-0.45, 0.92, -0.34], n3(-0.92, -0.46, 0.38), n3(0.3, -0.5, 0.82)));
  const RECOV_UP = PM(FOLLOW, { hipsPos: [0, -0.1, -0.12], hips: [-0.03, 0.15, 0], spine: [-0.1, 0.08, 0], chest: [-0.06, 0.12, 0], head: [0.1, -0.3, 0] },
    g([-0.1, 1.28, -0.26], n3(-0.38, 0.6, 0.72), n3(-0.9, 0.1, -0.4), n3(0.7, -0.6, 0.2)));
  const RECOV_CARRY = PM(R, { offOnMain: { at: 0.21, w: 0.15 }, hipsPos: [0, -0.06, -0.02], hips: [0, 0.05, 0] },
    g([0.21, 1.3, -0.2], n3(0.42, 0.5, 1), n3(0.1, 0.85, 0.45), n3(0.7, -0.7, 0.1)));
  const body = keyedA([
    [0, R],
    // (not in the spike) the axe first rises out to the right, so the hilt does not cross the face
    [0.05, LIFT, smooth],
    [0.1, WIND, smooth],
    [0.17, WIND_PEAK, smooth], // the held cock: 70 ms, easing in, the lead foot stepping in
    [0.2, SWING_MID, easeIn],
    [0.22, STRIKE, lin],
    [0.27, STRIKE_END, lin],
    [0.42, FOLLOW, easeOut],
    [0.6, FOLLOW_SETTLE, smooth],
    [0.76, RECOV_UP, smooth],
    [0.9, RECOV_CARRY, smooth],
    [1.06, R, smooth],
    [1.12, R],
  ]);
  // the spike's foot keys: the rear foot back by 0.1, the lead foot in to the lunge by the hit; the lead
  // foot draws back up the recovery (RECOV_UP) and both are home by the carry
  const st = stance(1), FL_LUNGE = foot(-0.14, -0.53, 0, ANKLE_Y, 0.1), FL_UP = foot(-0.15, -0.3, 0, ANKLE_Y, 0.12);
  return onFeet(body,
    steps([[0, FR0], [0.1, st.footR], [0.8, st.footR], [0.98, FR0]]),
    steps([[0, FL0], [0.06, FL0], [0.22, FL_LUNGE], [0.6, FL_LUNGE], [0.76, FL_UP], [0.92, FL0]], 0.08));
}

// ------------------------------------------------------------------ axe_spin: one full turn, the axe out right

/** hips yaw on top of READY: coil −0.3 by windEnd, one full turn left over [0.30, 0.55] (ending at 2π) */
const spinH = (t: number) => (t < 0.3 ? -0.3 * easeOut(t / 0.3) : t < 0.55 ? -0.3 + (TAU + 0.3) * smooth((t - 0.3) / 0.25) : TAU);
/** the feet's yaw: planted through the coil, then the full turn with the hips */
const spinF = (t: number) => (t < 0.3 ? 0 : t < 0.55 ? TAU * smooth((t - 0.3) / 0.25) : TAU);
/** the chest's extra twist: coiled with the hips, leading into the turn, square by the end */
const spinC = (t: number) => (t < 0.3 ? -0.35 * easeOut(t / 0.3) : t < 0.38 ? -0.35 + 0.5 * smooth((t - 0.3) / 0.08) : t < 0.7 ? 0.15 * (1 - smooth((t - 0.38) / 0.32)) : 0);

function axeSpin() {
  // the axe held out to the right at arm's length, the haft level and forward-right (square to the forearm,
  // as the grip holds it), the edge leading as the body turns left
  const outB = P(R, { ...ONE, hipsPos: [0, -0.1, 0.02], spine: [-0.06, -0.04, 0], chest: [-0.04, -0.06, 0], head: [0.1, 0, 0] });
  const out = PM(outB, {}, g([0.58, 1.08, -0.16], n3(0.55, 0.1, -1), n3(-1, 0, -0.6), n3(0.2, -1, 0.3)));
  const lowB = P(R, { ...ONE, hipsPos: [0, -0.12, 0.02], spine: [-0.08, -0.04, 0], chest: [-0.05, -0.06, 0], head: [0.12, 0, 0] });
  const low = PM(lowB, {}, g([0.6, 1.02, -0.14], n3(0.6, 0.02, -1), n3(-1, 0, -0.6), n3(0.2, -1, 0.3)));
  // on the way out the axe tips forward first, so its blade does not brush the face
  const tip = PM(mix(R, outB, 0.3), {}, g([0.36, 1.22, -0.36], n3(0.35, 0.75, -0.55), n3(0.3, -0.5, -0.8), n3(0.7, -0.6, 0.3)));
  const arms = keyedA([[0, R], [0.12, tip, smooth], [0.3, out, smooth], [0.4, low, smooth], [0.55, out, smooth], [0.8, mix(out, R, 0.4), smooth], [1.1, R, smooth], [1.15, R]]);
  // pivot on the left foot: the hips and the right foot orbit it, the right foot lifted through the turn
  const piv = FL0.p;
  const orbit = (x: number, z: number, F: number): [number, number] => {
    const c = Math.cos(F), s = Math.sin(F), dx = x - piv[0], dz = z - piv[2];
    return [piv[0] + dx * c + dz * s, piv[2] - dx * s + dz * c];
  };
  return (t: number): Pose => {
    const a = arms(t), H = spinH(t), F = spinF(t), C = spinC(t);
    const u = Math.min(1, Math.max(0, (t - 0.3) / 0.25)), air = Math.sin(Math.PI * u);
    const [hx, hz] = orbit(a.hipsPos[0], a.hipsPos[2], F);
    const [rx, rz] = orbit(FR0.p[0], FR0.p[2], F);
    const footR: Foot = { p: [rx, FR0.p[1] + 0.08 * air, rz], pitch: -0.2 * air, yaw: FR0.yaw + F, knee: a.hips[1] + F + FR0.yaw * 0.7 };
    // the left foot turns on its ball (the heel a little up)
    const footL: Foot = { p: [piv[0], piv[1] + 0.014 * air, piv[2]], pitch: -0.14 * air, yaw: FL0.yaw + F, knee: a.hips[1] + F + FL0.yaw * 0.7 };
    return {
      ...a,
      hipsPos: [hx, a.hipsPos[1] + 0.03 * air, hz],
      hips: [a.hips[0], a.hips[1] + H, a.hips[2]],
      spine: [a.spine[0], a.spine[1] + C * 0.45, a.spine[2]],
      chest: [a.chest[0], a.chest[1] + C * 0.55, a.chest[2]],
      footR, footL,
    };
  };
}

// ------------------------------------------------------------------ wind_blade: two-handed, high right, cut down-left

function windBlade() {
  const wind = PM(P(R, { ...TWO, hipsPos: [0, -0.06, 0.05], hips: [0.03, -0.15, 0], spine: [0.04, -0.12, 0], chest: [0.06, -0.18, 0], head: [-0.04, 0.4, 0] }), {},
    g([0.26, 1.58, 0.06], n3(0.3, 0.65, 0.7), n3(-0.2, 0.7, -0.7), n3(0.9, -0.2, -0.1)));
  // released forward: the arms long, the haft pointing at the target, the edge leading down-left
  const cut = PM(P(R, { ...TWO, hipsPos: [0, -0.11, -0.1], hips: [-0.04, 0.1, 0], spine: [-0.12, 0.08, 0], chest: [-0.08, 0.12, 0], head: [0.2, -0.22, 0] }), {},
    g([0.14, 1.18, -0.48], n3(-0.3, -0.2, -1), n3(-0.75, -0.65, 0.1), n3(0.8, -0.5, 0.3)));
  const follow = PM(P(R, { ...TWO, hipsPos: [0, -0.13, -0.12], hips: [-0.05, 0.3, 0], spine: [-0.15, 0.15, 0], chest: [-0.1, 0.25, 0], head: [0.22, -0.5, 0] }), {},
    g([-0.22, 0.9, -0.46], n3(-0.85, -0.55, -0.25), n3(-0.2, -0.6, 0.75), n3(0.6, -0.7, -0.2)));
  const body = keyedA([[0, R], [0.22, wind, easeOut], [0.27, cut, easeIn], [0.4, follow, easeOut], [0.56, mix(follow, R, 0.25), smooth], [0.84, R, smooth], [0.9, R]]);
  const FR_B = foot(0.15, 0.18, 0, ANKLE_Y, -0.28), FL_L = foot(-0.15, -0.42, 0, ANKLE_Y, 0.1);
  return onFeet(body,
    steps([[0, FR0], [0.16, FR_B], [0.6, FR_B], [0.82, FR0]]),
    steps([[0, FL0], [0.12, FL0], [0.28, FL_L], [0.5, FL_L], [0.7, FL0]], 0.08));
}

// ------------------------------------------------------------------ ground_split: overhead, into the ground

function groundSplit() {
  // both hands overhead, the head of the axe back over the shoulders
  const raised = PM(P(R, { ...TWO, hipsPos: [0, -0.03, 0.04], hips: [0.04, -0.04, 0], spine: [0.05, -0.03, 0], chest: [0.07, -0.04, 0], head: [-0.06, 0.1, 0] }), {},
    g([0.16, 1.76, -0.02], n3(0.05, 0.5, 0.86), n3(0, 0.86, -0.5), n3(0.9, 0.3, 0.2)));
  // on the way up the axe rises out to the right first, so the hilt does not cross the face
  const lift = PM(mix(R, raised, 0.4), {}, g([0.44, 1.4, -0.2], n3(0.3, 0.92, 0.25), n3(0.35, 0.1, -1), n3(0.9, -0.4, 0.1)));
  // the blade in the ground in front (minY 0.006, pulled onto it: the grip-held axe settles within ~5 mm of the target, so 0 could end a few mm under), the body folded over a deep lunge
  const bite = PM(P(R, { ...TWO, hipsPos: [0, -0.2, 0.02], hips: [-0.18, 0.04, 0], spine: [-0.16, 0, 0], chest: [-0.1, 0, 0], head: [0.36, 0, 0], minY: 0.006, snap: 1 }), {},
    g([0.1, 0.78, -0.42], n3(-0.04, -0.4, -0.92), n3(0, -0.92, 0.4), n3(0.8, -0.3, 0.4)));
  const held = { ...P(bite, { hipsPos: [0, -0.21, 0.02] }), minY: 0.006, snap: 1 };
  // wrenched out: up and back
  const pull = PM(P(R, { ...TWO, hipsPos: [0, -0.12, 0.03], hips: [-0.08, 0.02, 0], spine: [-0.06, 0, 0], chest: [-0.04, 0, 0], head: [0.18, 0, 0] }), {},
    g([0.16, 1.08, -0.36], n3(0, 0.1, -1), n3(0, -0.95, -0.1), n3(0.8, -0.4, 0.4)));
  const body = keyedA([[0, R], [0.12, lift, smooth], [0.3, raised, smooth], [0.36, bite, easeIn], [0.42, held, lin], [0.62, pull, smooth], [0.94, R, smooth], [1.0, R]]);
  const FL_DEEP = foot(-0.16, -0.42, 0, ANKLE_Y, 0.1), FR_DEEP = foot(0.17, 0.24, -0.1, ANKLE_Y, -0.3), FR_B = foot(0.16, 0.14, 0, ANKLE_Y, -0.25);
  return bitten(onFeet(body,
    steps([[0, FR0], [0.2, FR_B], [0.3, FR_B], [0.38, FR_DEEP], [0.62, FR_DEEP], [0.88, FR0]]),
    steps([[0, FL0], [0.22, FL0], [0.36, FL_DEEP], [0.64, FL_DEEP], [0.82, FL0]], 0.08)), 0.36, 0.42);
}

// ------------------------------------------------------------------ axe_raise: the axe upright, two-handed

function axeRaise() {
  const raised = PM(P(R, { ...TWO, hipsPos: [0, 0.01, 0], hips: [0, 0.04, 0], spine: [0.02, -0.02, 0], chest: [0.05, -0.02, 0], head: [-0.05, 0, 0] }), {},
    g([0.12, 1.48, -0.36], n3(0, 1, -0.06), n3(0, 0.06, -1), n3(0.9, -0.5, 0.2)));
  const settled = P(raised, { chest: [0.06, -0.02, 0] });
  const body = keyedA([[0, R], [0.2, raised, easeOut], [0.42, settled, smooth], [0.65, R, smooth]]);
  const FR_SQ = foot(0.15, 0.04, 0, ANKLE_Y, -0.12), FL_SQ = foot(-0.15, -0.04, 0, ANKLE_Y, 0.12);
  return onFeet(body, steps([[0, FR0], [0.16, FR_SQ], [0.44, FR_SQ], [0.62, FR0]]), steps([[0, FL0], [0.16, FL_SQ], [0.44, FL_SQ], [0.62, FL0]]));
}

// ------------------------------------------------------------------ roar: chest out, arms wide, head back

function roar() {
  const wide = (k: number): Pose => PM(P(R, {
    offOnMain: { at: 0.21, w: 0 },
    upperArmL: [0.1 * k, 0, -1.15 * k], forearmL: [0.3, 0, 0],
    hipsPos: [0, -0.07 * k, 0.02 * k], hips: [0, 0.05, 0], spine: [0.03 * k, 0, 0], chest: [0.1 * k, 0, 0], head: [0.3 * k, 0, 0],
  }), {}, g([0.58, 0.98, -0.04], n3(0.35, -0.6, -0.72), n3(0.9, 0, -0.4), n3(0.2, -1, 0.3)));
  const full = wide(1), held = P(wide(1.06), { hipsPos: [0, -0.08, 0.03] });
  const body = keyedA([[0, R], [0.35, full, easeOut], [0.45, held, smooth], [0.72, held, lin], [1.0, R, smooth]]);
  const FR_W = foot(0.21, 0.05, 0, ANKLE_Y, -0.3), FL_W = foot(-0.21, -0.05, 0, ANKLE_Y, 0.3);
  return onFeet(body, steps([[0, FR0], [0.2, FR_W], [0.76, FR_W], [0.96, FR0]]), steps([[0, FL0], [0.12, FL0], [0.3, FL_W], [0.74, FL_W], [0.92, FL0]]));
}

// ------------------------------------------------------------------ the clip table

export const AXE_ATTACKS: readonly ClipDef[] = attackDefs('axe', [
  attack('axe_chop', 1.12, 0.17, [0.22], 0.42, [0.165, 0.3], axeChop),
  attack('axe_spin', 1.15, 0.3, [0.4], 0.55, [0.3, 0.56], axeSpin),
  attack('wind_blade', 0.9, 0.22, [0.27], 0.4, [0.22, 0.38], windBlade),
  attack('ground_split', 1.0, 0.3, [0.36], 0.5, [0.3, 0.42], groundSplit),
  selfClip('axe_raise', 0.65, 0.2, axeRaise),
  selfClip('roar', 1.0, 0.35, roar),
]);
