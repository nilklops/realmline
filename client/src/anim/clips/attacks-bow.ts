// Base attack clips of the bow (spec 6.8, 弓 column): bow_shot, bow_long, bow_high, bow_back. Each draws
// to the cheek, looses (the nocked arrow hidden: arrowNock scale 0, spec 6.1), and reaches back over the
// right shoulder to the quiver for the next arrow, which shows again (scale 1) as the hand pulls it out.
//
// Model space: faces -Z, right hand at +X. Euler x − leans forward, y + turns left. `main` is the arrow
// hand (arrowNock: `dir` is where the arrow points); `off` is the bow hand (weaponL: `dir` up the bow
// from the grip, `up` from the grip toward the string). The bow rides the forearm at a fixed angle
// (react.ts wrist); here each key carries its own angle (off.rigid), searched within what the grip's seam
// allows (bowGrip, bowAimed) and blended between keys, so the drawn bow stands upright in front.
import { ANKLE_Y, easeOut, type E, type Foot, foot, type Hold, keyed, lin, mix, n3, P, PM, type Pose, READY, smooth } from '../author';
import type { ClipDef } from '../bake';
import * as THREE from 'three/webgpu';
import { Bone, type BoneName, G, INFANTRY_BONES, type V3 } from '../bones';
import { boneGrains } from '../skin';
import { chestFrame, emptyStats, eq, solvePose } from '../solve';
import { fkLocal } from './settle';
import { attack, attackDefs, onFeet, steps } from './attacks-shieldsword';
import { wrist } from './react';

type Q = [number, number, number, number];
const R0 = READY.bow;
/** READY with the bow's carry angle on the forearm */
export const R: Pose = wrist(R0, 'bow');
const FR0 = R.footR, FL0 = R.footL;

/**
 * The bow on the hand (D2): the bow touches the fist at one spot only, its grip 4 grains below the pivot
 * (BOW_SEAM, weaponL space), against the fist's bottom face (FIST_SEAM, handL space). Any angle that keeps
 * the first pointing within BOW_LEAN of the second keeps that seam under 1.5 grains (checked over random
 * angles: ≤ 1.3); the turn about it is free. So the bow runs roughly along the hand, and it is aimed
 * mostly by the forearm: each drawn key searches the bow hand's place and elbow (bowAimed) for the forearm
 * that stands the bow upright (either way up: the bow is symmetric about its grip), string toward the archer.
 */
const BOW_SEAM = new THREE.Vector3(0, -4, -0.5).normalize(), FIST_SEAM = new THREE.Vector3(0, -3, -1).normalize();
const BOW_LEAN = 0.7;
/** a weaponL local rotation turned (the least) to keep the bow's grip within BOW_LEAN of the fist's bottom */
export function bowGrip(local: THREE.Quaternion): THREE.Quaternion {
  const v = BOW_SEAM.clone().applyQuaternion(local), ang = v.angleTo(FIST_SEAM);
  if (ang <= BOW_LEAN) return local.clone();
  return new THREE.Quaternion().slerp(new THREE.Quaternion().setFromUnitVectors(v, FIST_SEAM), 1 - BOW_LEAN / ang).multiply(local);
}
/**
 * The shoulder seam (chest–upperArmL) of the ranger, as library.test's D2 check finds it: the grains of
 * each side that touch the other. A raised bow arm can open it, so bowAimed scores the gap.
 */
let shoulderSeam: { kid: THREE.Vector3[]; par: THREE.Vector3[] } | null = null;
function shoulderGap(pos: Record<string, THREE.Vector3>, rot: Record<string, THREE.Quaternion>): number {
  if (!shoulderSeam) {
    const gr = boneGrains('ranger', 0, false), key = (p: V3) => p.map((v) => Math.round(v / G)).join(',');
    const N: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const touching = (a: number, b: number) => {
      const other = new Set(gr.filter((g) => g.bone === b).map((g) => key(g.p)));
      return gr.filter((g) => g.bone === a && N.some(([x, y, z]) => other.has(key([g.p[0] + x * G, g.p[1] + y * G, g.p[2] + z * G])))).map((g) => V(g.p));
    };
    shoulderSeam = { kid: touching(Bone.upperArmL, Bone.chest), par: touching(Bone.chest, Bone.upperArmL) };
  }
  const at = (n: BoneName, p: THREE.Vector3) => p.clone().sub(REST[n]).applyQuaternion(rot[n]).add(pos[n]);
  const a = shoulderSeam.kid.map((p) => at('upperArmL', p)), b = shoulderSeam.par.map((p) => at('chest', p));
  let best = Infinity;
  for (const x of a) for (const y of b) best = Math.min(best, x.distanceTo(y));
  return best;
}
const REST = Object.fromEntries(INFANTRY_BONES.map((b) => [b.name, new THREE.Vector3(...b.at)])) as Record<BoneName, THREE.Vector3>;
const TAU = Math.PI * 2;
const V = (v: V3) => new THREE.Vector3(...v);
/**
 * The bow hand moved up to 12 cm and its elbow turned round the shoulder–hand line to where the bow, as
 * the grip lets it sit, best matches the bow as authored: its axis (either way up) and string side, the
 * hand near where it was asked, within reach, the bow clear of the head and body, the elbow near the key
 * before's. Returns the pose with the bow's angle on the forearm (off.rigid).
 */
function bowAimed(p: Pose, prev: V3 | null): Pose {
  const { chestQ } = chestFrame(p);
  const want = V(p.off!.dir).applyQuaternion(chestQ).normalize(), side = V(p.off!.up).applyQuaternion(chestQ).normalize();
  const shoulder = V(INFANTRY_BONES.find((b) => b.name === 'upperArmL')!.at);
  const a0 = V(p.off!.pole).normalize();
  let best = p, score = Infinity;
  const D = [-0.12, -0.06, 0, 0.06, 0.12];
  for (const dx of D) for (const dy of D) for (const dz of D) {
    const hp = V(p.off!.p).add(new THREE.Vector3(dx, dy, dz));
    const d = hp.clone().sub(shoulder).normalize();
    const u = a0.clone().addScaledVector(d, -a0.dot(d)).normalize(), w = d.clone().cross(u);
    for (let i = 0; i < 16; i++) {
      const th = (i / 16) * TAU, pole = u.clone().multiplyScalar(Math.cos(th)).addScaledVector(w, Math.sin(th));
      // the elbow stays out on the bow side (one swung in across the chest opens the shoulder seam on the way)
      if (Math.cos(th) < -0.01) continue;
      const q: Pose = { ...p, off: { ...p.off!, p: hp.toArray() as V3, pole: pole.toArray() as V3, rigid: undefined } };
      const g = bowGrip(solvePose(q, 'bow').q.weaponL);
      const r: Q = [g.x, g.y, g.z, g.w];
      const st = emptyStats(), sol = solvePose({ ...q, off: { ...q.off!, rigid: r } }, 'bow', st);
      const { pos, rot } = fkLocal(sol.q, sol.hipsP), W = rot.weaponL;
      const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(W), str = new THREE.Vector3(-1, 0, 0).applyQuaternion(W);
      const sc = 3 * (1 - Math.abs(axis.dot(want))) + 2 * (1 - str.dot(side)) + 0.8 * Math.hypot(dx, dy, dz) + 0.1 * (1 - Math.cos(th))
        + 4 * st.offMiss + 8 * Math.max(0, 0.02 - Math.min(st.headGap, st.bodyGap)) + 6 * Math.max(0, shoulderGap(pos, rot) / G - 1.5)
        + (prev ? 0.3 * (1 - pole.dot(V(prev))) : 0);
      if (sc < score) { score = sc; best = { ...q, off: { ...q.off!, rigid: r } }; }
    }
  }
  return best;
}
/**
 * Keyed poses, each key's bow hand aimed (bowAimed) and its angle on the forearm blended between keys on
 * one hemisphere. A key marked `hold` is not re-solved: it keeps the bow hand of the key before it (place,
 * elbow, angle on the forearm, all in the chest frame), so through the release only the string hand moves
 * and the bow cannot jump to another grip/elbow optimum between keys (two optima blended spin the bow).
 */
export type BKey = [number, Pose, ((x: number) => number)?, 'hold'?];
export function keyedB(keys: BKey[]): (t: number) => Pose {
  let prev: Q | null = null, prevPole: V3 | null = null, prevOff: Hold | null = null;
  return keyed(keys.map(([t, p, e, hold]): [number, Pose, ((x: number) => number)?] => {
    const a = p === R ? R : hold && prevOff ? { ...p, off: prevOff } : bowAimed(p, prevPole);
    let r = a.off!.rigid as Q;
    if (prev && r[0] * prev[0] + r[1] * prev[1] + r[2] * prev[2] + r[3] * prev[3] < 0) r = [-r[0], -r[1], -r[2], -r[3]];
    prev = r;
    prevPole = V(a.off!.pole).normalize().toArray() as V3;
    prevOff = { ...a.off!, rigid: r };
    return [t, { ...a, main: { ...a.main, rigid: undefined }, off: prevOff }, e];
  }));
}
/**
 * The pose with everything above the spine joint (chest, head, both arms and the holds riding the chest)
 * leaned back by `th` about model X; the pelvis and legs stay as they are, the hips eased forward by `fwd`.
 */
export function tiltedBack(p: Pose, th: number, fwd = 0): Pose {
  const h = eq(p.hips), tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), th);
  const q = h.clone().invert().multiply(tilt).multiply(h).multiply(eq(p.spine));
  const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
  return { ...p, spine: [e.x, e.y, e.z], hipsPos: [p.hipsPos[0], p.hipsPos[1], p.hipsPos[2] - fwd] };
}

/** the nocked arrow hidden from the sample at or before `from` (T16b: on the 60 fps grid) until the one at or before `to` */
const grid = (x: number) => Math.floor(x * 60 + 1e-9) / 60 - 1e-6;
/** the clip with the arrow hidden over [from, to) (set after every pass, so no blend ever halves it) */
export function nocked(d: ClipDef, from: number, to: number): ClipDef {
  const f = d.pose as (t: number) => Pose, a = grid(from), b = grid(to);
  return { ...d, pose: (t: number): Pose => ({ ...f(t), nock: t >= a && t < b ? 0 : 1 }) };
}

type Torso = Pick<Pose, 'hipsPos' | 'hips' | 'spine' | 'chest' | 'head'>;
const torso = (hipsPos: Torso['hipsPos'], hips: E, spine: E, chest: E, head: E): Torso => ({ hipsPos, hips, spine, chest, head });
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (v: V3): V3 => n3(v[0], v[1], v[2]);

/**
 * A pose with the bow hand at `bow` and the arrow hand at `hand` (model space): the arrow along the line
 * from the hand to the bow, the bow square to it (tilted with it, `cant` rolling its top toward -X),
 * its string toward the archer.
 */
export function drawn(t: Torso, bow: V3, hand: V3, cant = 0.1, o: Partial<Pose> = {}): Pose {
  const a = unit(sub(bow, hand));
  // the bow's axis: world up made square to the arrow, then rolled by the cant about the arrow
  const k = a[1], u0 = unit([-k * a[0], 1 - k * a[1], -k * a[2]]);
  const side = unit([a[1] * u0[2] - a[2] * u0[1], a[2] * u0[0] - a[0] * u0[2], a[0] * u0[1] - a[1] * u0[0]]);
  const s = side[0] > 0 ? -1 : 1; // the cant leans the top to the archer's left (-X)
  const up: V3 = unit([u0[0] + s * side[0] * cant, u0[1] + s * side[1] * cant, u0[2] + s * side[2] * cant]);
  const main: Hold = { p: hand, dir: a, up: up, pole: n3(0.6, 0.15, 0.8) };
  // (bowAimed then finds the bow hand's place and elbow that stand the bow so, as near as the grip allows)
  const off: Hold = { p: bow, dir: up, up: [-a[0], -a[1], -a[2]], pole: n3(-0.8, -0.5, 0.25) };
  return PM(P(R, { ...t, ...o }), {}, main, off);
}
/** a pose with both holds given in model space */
const held = (t: Torso, main: Hold, off: Hold, o: Partial<Pose> = {}): Pose => PM(P(R, { ...t, ...o }), {}, main, off);

/** the side-on draw: hips and chest turned right ~0.8 rad, the head turned back to the target */
export const SIDE = (lean = 0, drop = 0): Torso =>
  torso([0, -0.06 - drop, 0.02], [0.0, -0.45, 0], [lean * 0.5, -0.15, 0], [lean * 0.5, -0.2, 0], [-lean * 0.6, 0.78, 0]);
/** the archer's stance: the right foot back and turned out, the left foot toward the target */
const FR_D = foot(0.2, 0.16, 0, ANKLE_Y, -0.65), FL_D = foot(-0.12, -0.16, 0, ANKLE_Y, -0.2);

/**
 * The reach back: the hand over the right shoulder at the quiver's mouth (the arrow, when it shows,
 * pointing down into the quiver), the bow lowered in front.
 */
export function quiver(lift: number, t: Torso): Pose {
  return held(t,
    { p: [0.2, 1.62 + lift, 0.14], dir: n3(-0.1, -0.75, 0.65), up: [1, 0, 0], pole: n3(0.9, 0.2, -0.3) },
    { p: [-0.3, 1.04, -0.3], dir: n3(-0.04, 1, -0.2), up: n3(-1, 0, -0.15), pole: n3(-0.7, -0.6, 0.35) });
}
export const FRONT = torso([0, -0.05, 0.01], [0, 0.0, 0], [0.02, -0.06, 0], [0.03, -0.1, 0], [0.04, 0.12, 0]);

// ------------------------------------------------------------------ bow_shot: draw to the cheek, loose, reach back to the quiver

/** bow_shot's draw: nocking (the bow raised in front, the arrow hand on the string by the bow), full, loosed, follow */
function shotDraw() {
  const nock = drawn(torso([0, -0.05, 0.02], [0, -0.3, 0], [0, -0.1, 0], [0, -0.12, 0], [0.02, 0.5, 0]), [-0.12, 1.24, -0.52], [0.06, 1.24, -0.3]);
  const bow: V3 = [-0.06, 1.38, -0.6];
  const full = drawn(SIDE(), bow, [0.05, 1.43, -0.16]);
  // loosed: the string hand springs back past the cheek, the bow arm still (held: see keyedB)
  const loose = drawn(SIDE(), bow, [0.14, 1.46, -0.04]);
  const follow = drawn(SIDE(), bow, [0.15, 1.45, -0.03]);
  return { nock, full, loose, follow };
}

function bowShot() {
  const { nock, full, loose, follow } = shotDraw();
  const body = keyedB([[0, R], [0.12, nock, easeOut], [0.25, full, smooth], [0.27, loose, easeOut, 'hold'], [0.32, follow, lin, 'hold'],
    [0.5, quiver(0, FRONT), smooth], [0.6, quiver(0.06, FRONT), easeOut], [0.7, R, smooth]]);
  return onFeet(body,
    steps([[0, FR0], [0.14, FR_D], [0.4, FR_D], [0.66, FR0]]),
    steps([[0, FL0], [0.16, FL_D], [0.42, FL_D], [0.66, FL0]]));
}

// ------------------------------------------------------------------ bow_long: a slow long draw, the back foot braced

function bowLong() {
  const nock = drawn(torso([0, -0.07, 0.02], [0, -0.35, 0], [0, -0.1, 0], [0, -0.14, 0], [0.02, 0.6, 0]), [-0.12, 1.26, -0.54], [0.06, 1.26, -0.3]);
  // braced: lower, the weight on the back foot, the draw deeper (the hand past the cheek)
  const half = drawn(SIDE(0.04, 0.05), [-0.06, 1.36, -0.6], [0.02, 1.38, -0.26]);
  const full = drawn(SIDE(0.05, 0.07), [-0.05, 1.36, -0.61], [0.08, 1.42, -0.1]);
  const loose = drawn(SIDE(0.06, 0.07), [-0.05, 1.35, -0.62], [0.18, 1.46, 0.02]);
  const follow = drawn(SIDE(0.04, 0.07), [-0.06, 1.34, -0.61], [0.19, 1.45, 0.03]);
  const body = keyedB([[0, R], [0.2, nock, easeOut], [0.36, half, smooth], [0.5, full, easeOut], [0.52, loose, easeOut, 'hold'], [0.57, follow, lin, 'hold'],
    [0.78, mix(follow, quiver(0, FRONT), 0.15), smooth], [1.02, quiver(0, FRONT), smooth], [1.15, quiver(0.06, FRONT), easeOut], [1.3, R, smooth]]);
  const FR_BR = foot(0.24, 0.26, 0, ANKLE_Y, -0.75), FL_BR = foot(-0.12, -0.2, 0, ANKLE_Y, -0.2);
  return onFeet(body,
    steps([[0, FR0], [0.2, FR_BR], [0.8, FR_BR], [1.22, FR0]]),
    steps([[0, FL0], [0.22, FL_BR], [0.82, FL_BR], [1.22, FL0]]));
}

// ------------------------------------------------------------------ bow_high: the draw tilted up ~40°

function bowHigh() {
  // bow_shot's draw, the whole of it (the body above the spine joint, both arms, the bow on the forearm) leaned back
  // from the waist: the arms keep bow_shot's place on the chest, so the bow keeps its grip and stands at one
  // angle, tilted back with the body, from full draw through the release (the loose and follow keys hold it)
  const { nock, full, loose, follow } = shotDraw();
  const L = HIGH_LEAN, lean = (p: Pose, k: number) => tiltedBack({ ...p, head: [p.head[0] - 0.25 * k, p.head[1], p.head[2]] }, L * k, 0.04 * k);
  const body = keyedB([[0, R], [0.1, nock, easeOut], [0.22, lean(full, 1), smooth], [0.24, lean(loose, 1.04), easeOut, 'hold'], [0.29, lean(follow, 1), lin, 'hold'],
    [0.48, quiver(0, FRONT), smooth], [0.58, quiver(0.06, FRONT), easeOut], [0.7, R, smooth]]);
  return onFeet(body,
    steps([[0, FR0], [0.12, FR_D], [0.4, FR_D], [0.66, FR0]]),
    steps([[0, FL0], [0.14, FL_D], [0.42, FL_D], [0.66, FL0]]));
}
/** bow_high's lean back from the waist (rad): bow_shot's arrow (~6° down at full draw) then rises ~31° */
const HIGH_LEAN = 0.7;

// ------------------------------------------------------------------ bow_back: leaning back, feet tucked, loosed in the air

function bowBack() {
  // the hop itself (back and up) is the dash arc on the motion node (Task 20); here the body leans back
  // and the knees tuck up under it, then it lands into a crouch
  const lean = (k: number, drop: number): Torso =>
    torso([0, -0.05 - drop, 0.04 * k], [0.08 * k, -0.4, 0], [0.08 * k, -0.15, 0], [0.06 * k, -0.2, 0], [-0.16 * k, 0.78, 0]);
  const nock = drawn(lean(0.6, 0.03), [-0.1, 1.28, -0.54], [0.06, 1.28, -0.3]);
  const full = drawn(lean(1, 0.02), [-0.06, 1.4, -0.58], [0.05, 1.45, -0.15]);
  const loose = drawn(lean(1.1, 0.02), [-0.06, 1.39, -0.59], [0.15, 1.48, -0.03]);
  const follow = drawn(lean(1, 0.02), [-0.07, 1.38, -0.58], [0.16, 1.47, -0.02]);
  // landed: a short crouch that takes the hop
  const land = drawn(lean(0.2, 0.12), [-0.1, 1.24, -0.52], [0.14, 1.34, -0.04]);
  const body = keyedB([[0, R], [0.12, nock, easeOut], [0.25, full, smooth], [0.27, loose, easeOut, 'hold'], [0.32, follow, lin, 'hold'], [0.48, land, smooth],
    [0.68, quiver(0, FRONT), smooth], [0.8, quiver(0.06, FRONT), easeOut], [0.95, R, smooth]]);
  const tuck = (f: Foot, y: number, z: number): Foot => ({ ...f, p: [f.p[0], ANKLE_Y + y, f.p[2] + z], pitch: -0.35 });
  const FR_T = tuck(foot(0.17, 0.08, 0, ANKLE_Y, -0.4), 0.2, 0), FL_T = tuck(foot(-0.14, -0.06, 0, ANKLE_Y, -0.1), 0.14, 0);
  const FR_L = foot(0.19, 0.14, 0, ANKLE_Y, -0.5), FL_L = foot(-0.13, -0.12, 0, ANKLE_Y, -0.15);
  return onFeet(body,
    steps([[0, FR0], [0.06, FR0], [0.16, FR_T], [0.38, FR_T], [0.46, FR_L], [0.7, FR_L], [0.9, FR0]]),
    steps([[0, FL0], [0.08, FL0], [0.18, FL_T], [0.38, FL_T], [0.45, FL_L], [0.7, FL_L], [0.9, FL0]]));
}

// ------------------------------------------------------------------ the clip table

/** [clip, hidden from (the release, contact[0]), shown again from (the pull from the quiver)] */
const NOCK: Record<string, [number, number]> = { bow_shot: [0.27, 0.6], bow_long: [0.52, 1.15], bow_high: [0.24, 0.58], bow_back: [0.27, 0.8] };
export const BOW_ATTACKS: readonly ClipDef[] = attackDefs('bow', [
  attack('bow_shot', 0.7, 0.25, [0.27], 0.32, null, bowShot),
  attack('bow_long', 1.3, 0.5, [0.52], 0.57, null, bowLong),
  attack('bow_high', 0.7, 0.22, [0.24], 0.29, null, bowHigh),
  attack('bow_back', 0.95, 0.25, [0.27], 0.32, null, bowBack),
]).map((d) => nocked(d, ...NOCK[d.name]));
