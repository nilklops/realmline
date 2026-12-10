// Pose solving for the bake script (spec 6.15): Euler torso, two-bone IK legs to ankle targets,
// two-bone IK arms to hand targets, the held items oriented per grip, kept above the ground and out of
// the body. Used only when baking (and by tests); the game loads the baked keys and never solves.
//
// Model space: faces -Z, right hand (main weapon) at +X. Every bone's rest rotation is identity.
// No module-level mutable state: statistics are folded into the caller's `stats`, so solves nest.
import * as THREE from 'three/webgpu';
import type { E, Foot, Hold, Pose } from './author';
import { BONE_NAMES, type BoneName, G, type Grip, INFANTRY_BONES, type V3, weaponFrames } from './bones';
import { PICK_AXES, pickaxeShape } from './pickaxe';
import { type ToolId, toolShape } from './tools';

export interface SolveStats {
  /** worst distance (m) the main hand fell short of its target */
  mainMiss: number;
  /** worst distance (m) the off hand fell short (its own hold, or the haft when fully on it) */
  offMiss: number;
  /** lowest weapon hull point above the ground (m) */
  weaponLow: number;
  /** smallest gap (m) between the weapon hulls (hilt points left out) and the head volume; < 0 inside */
  headGap: number;
  /** smallest gap (m) between the weapon hulls and the hips/thigh volumes; < 0 inside */
  bodyGap: number;
  /** deepest penetration (m) the self-collision had to push out */
  push: number;
}
export const emptyStats = (): SolveStats => ({ mainMiss: 0, offMiss: 0, weaponLow: Infinity, headGap: Infinity, bodyGap: Infinity, push: 0 });

export interface Solved {
  /** bone-local rotations (root, prop and the unused held-item bone are identity) */
  q: Record<BoneName, THREE.Quaternion>;
  /** the hips bone position (model space; its local position, as root is at the origin) */
  hipsP: THREE.Vector3;
  /** model space, the hull points of weaponFrames(grip) in frame order (a `pick` pose: the pickaxe's hull) */
  weaponPts: THREE.Vector3[];
}

/** a body volume the held items must stay out of: a capsule from a to b with radius r */
export interface Vol { a: V3; b: V3; r: number; head: boolean }

const V = (a: ArrayLike<number>) => new THREE.Vector3(a[0], a[1], a[2]);
const REST = Object.fromEntries(INFANTRY_BONES.map((b) => [b.name, V(b.at)])) as Record<BoneName, THREE.Vector3>;
const THIGH = REST.thighR.distanceTo(REST.shinR);
const SHIN = REST.shinR.distanceTo(REST.footR);
const UPPER_ARM = REST.upperArmR.distanceTo(REST.forearmR);
const FOREARM = REST.forearmR.distanceTo(REST.handR);
const UP = new THREE.Vector3(0, 1, 0);

/** bone-local Euler (YXZ) -> quaternion */
export const eq = (e: E): THREE.Quaternion => new THREE.Quaternion().setFromEuler(new THREE.Euler(e[0], e[1], e[2], 'YXZ'));

/** the chest's model-space rotation and position for a pose (FK hips -> spine -> chest) */
export function chestFrame(p: Pose): { hipsQ: THREE.Quaternion; hipsP: THREE.Vector3; chestQ: THREE.Quaternion; chestP: THREE.Vector3 } {
  const hipsQ = eq(p.hips);
  const hipsP = REST.hips.clone().add(V(p.hipsPos));
  const spineQ = hipsQ.clone().multiply(eq(p.spine));
  const spineP = REST.spine.clone().sub(REST.hips).applyQuaternion(hipsQ).add(hipsP);
  const chestQ = spineQ.clone().multiply(eq(p.chest));
  const chestP = REST.chest.clone().sub(REST.spine).applyQuaternion(spineQ).add(spineP);
  return { hipsQ, hipsP, chestQ, chestP };
}

const tmpM = new THREE.Matrix4();
/** model rotation whose -Y is `down` and whose -Z leans toward `fwd` */
function limbQ(down: THREE.Vector3, fwd: THREE.Vector3): THREE.Quaternion {
  const y = down.clone().negate().normalize();
  const f = fwd.clone().sub(down.clone().multiplyScalar(fwd.dot(down) / down.lengthSq())).normalize();
  const z = f.negate();
  const x = new THREE.Vector3().crossVectors(y, z).normalize();
  z.crossVectors(x, y);
  return new THREE.Quaternion().setFromRotationMatrix(tmpM.makeBasis(x, y, z));
}

/** two-bone IK for one leg -> local quaternions of thigh, shin, foot, and the hip and knee points */
function solveLeg(s: 'R' | 'L', hipsP: THREE.Vector3, hipsQ: THREE.Quaternion, foot: Foot) {
  const H = REST[`thigh${s}`].clone().sub(REST.hips).applyQuaternion(hipsQ).add(hipsP);
  const d = V(foot.p).sub(H);
  const len = Math.min(d.length(), THIGH + SHIN - 1e-4);
  const dn = d.normalize();
  // the knee points where the toe points
  const fwd = foot.knee !== undefined
    ? new THREE.Vector3(0, 0, -1).applyAxisAngle(UP, foot.knee)
    : new THREE.Vector3(0, 0, -1).applyAxisAngle(UP, foot.yaw * 0.7).applyQuaternion(hipsQ);
  const f = fwd.clone().sub(dn.clone().multiplyScalar(fwd.dot(dn))).normalize();
  const a1 = Math.acos(THREE.MathUtils.clamp((THIGH * THIGH + len * len - SHIN * SHIN) / (2 * THIGH * len), -1, 1));
  const thighDir = dn.clone().multiplyScalar(Math.cos(a1)).add(f.multiplyScalar(Math.sin(a1)));
  const knee = H.clone().addScaledVector(thighDir, THIGH);
  const ankle = H.clone().addScaledVector(dn, len);
  const tq = limbQ(thighDir, fwd);
  const sq = limbQ(ankle.sub(knee).normalize(), fwd);
  const fq = new THREE.Quaternion().setFromEuler(new THREE.Euler(foot.pitch, foot.yaw, 0, 'YXZ'));
  return { thigh: hipsQ.clone().invert().multiply(tq), shin: tq.clone().invert().multiply(sq), foot: sq.clone().invert().multiply(fq), H, knee };
}

/** two-bone IK for an arm: model rotations of upper arm and forearm, where the hand ends up, the shortfall */
function solveArm(S: THREE.Vector3, T: THREE.Vector3, pole: THREE.Vector3) {
  const d = T.clone().sub(S);
  const len = Math.min(d.length(), UPPER_ARM + FOREARM - 1e-4);
  const dn = d.clone().normalize();
  const bend = pole.clone().sub(dn.clone().multiplyScalar(pole.dot(dn))).normalize();
  const a1 = Math.acos(THREE.MathUtils.clamp((UPPER_ARM ** 2 + len * len - FOREARM ** 2) / (2 * UPPER_ARM * len), -1, 1));
  const upperDir = dn.clone().multiplyScalar(Math.cos(a1)).add(bend.clone().multiplyScalar(Math.sin(a1)));
  const elbow = S.clone().addScaledVector(upperDir, UPPER_ARM);
  const hand = S.clone().addScaledVector(dn, len);
  const flex = bend.negate(); // the forearm folds away from where the elbow points
  return { upper: limbQ(upperDir, flex), fore: limbQ(hand.clone().sub(elbow).normalize(), flex), hand, short: d.length() - len };
}

// ------------------------------------------------------------------ held items

/** an item's unit rest axes in its bone's space (a WeaponFrame's dir/up) */
interface Axes { dir: V3; up: V3 }
/** the ranger's nocked arrow at rest: point forward and down (paintRanger's sweep [0, -0.5, 0.866] through toRig) */
const ARROW_REST: Axes = { dir: [0, -0.5, -Math.sqrt(0.75)], up: [1, 0, 0] };
/** a hand with no item frame (the axe's empty weaponL): the hand's own axes, down the arm and forward */
const HAND_REST: Axes = { dir: [0, -1, 0], up: [0, 0, -1] };

/** the basis (dir, up made square, dir × up) */
function basis(dir: THREE.Vector3, up: THREE.Vector3): THREE.Matrix4 {
  const h = dir.clone().normalize();
  const e = up.clone().addScaledVector(h, -up.dot(h));
  if (e.lengthSq() < 1e-12) {
    // up along dir (an authoring slip): any square axis keeps the basis valid
    e.set(h.y, -h.x, 0);
    if (e.lengthSq() < 1e-12) e.set(0, h.z, -h.y);
  }
  e.normalize();
  return new THREE.Matrix4().makeBasis(h, e, new THREE.Vector3().crossVectors(h, e));
}

/** one hand's slot: the bone that carries its item, the inverse rest basis, the hull (bone space) */
interface Slot { bone: 'weaponR' | 'arrowNock' | 'weaponL'; inv: THREE.Matrix4; hull: THREE.Vector3[]; headHull: THREE.Vector3[] }
function slot(bone: Slot['bone'], axes: Axes, hull: V3[]): Slot {
  const pts = hull.map(V), dir = V(axes.dir);
  // the hilt (the handle side of the grip, or within 8 grains of the hand) may come near the face
  const headHull = pts.filter((h) => h.dot(dir) > 0 && h.length() >= 8 * G);
  return { bone, inv: basis(V(axes.dir), V(axes.up)).invert(), hull: pts, headHull };
}
const SLOTS = new Map<Grip, { main: Slot; off: Slot }>();
function slotsOf(grip: Grip): { main: Slot; off: Slot } {
  let s = SLOTS.get(grip);
  if (!s) {
    const frames = weaponFrames(grip), r = frames.find((f) => f.bone === 'weaponR'), l = frames.find((f) => f.bone === 'weaponL');
    s = {
      main: grip === 'bow' ? slot('arrowNock', ARROW_REST, []) : slot('weaponR', r ?? HAND_REST, r?.hull ?? []),
      off: slot('weaponL', l ?? HAND_REST, l?.hull ?? []),
    };
    SLOTS.set(grip, s);
  }
  return s;
}

let PICK_SLOTS: { main: Slot; off: Slot } | null = null;
/** the mining pickaxe in the main hand (weaponR, also for the bow); the off hand holds the haft, no item */
function pickSlots(): { main: Slot; off: Slot } {
  return (PICK_SLOTS ??= { main: slot('weaponR', PICK_AXES, pickaxeShape().hull), off: slot('weaponL', HAND_REST, []) });
}

const TOOL_SLOTS = new Map<ToolId, { main: Slot; off: Slot }>();
/** a gathering tool (tools.ts) in the main hand, held like the pickaxe */
function toolSlots(id: ToolId): { main: Slot; off: Slot } {
  let s = TOOL_SLOTS.get(id);
  if (!s) TOOL_SLOTS.set(id, (s = { main: slot('weaponR', PICK_AXES, toolShape(id).hull), off: slot('weaponL', HAND_REST, []) }));
  return s;
}

let STOW_SLOTS: { main: Slot; off: Slot } | null = null;
/** both hands empty (a `stow` pose): no item, no hull */
function stowSlots(): { main: Slot; off: Slot } {
  return (STOW_SLOTS ??= { main: slot('weaponR', HAND_REST, []), off: slot('weaponL', HAND_REST, []) });
}

/** the model rotation taking the slot's rest axes to (dir, up) */
const itemQ = (dir: THREE.Vector3, up: THREE.Vector3, s: Slot) => new THREE.Quaternion().setFromRotationMatrix(basis(dir, up).multiply(s.inv));

/** distance from p to segment ab; `near` gets the closest point */
function segDist(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, near: THREE.Vector3): number {
  const ab = b.clone().sub(a);
  const k = THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / Math.max(1e-9, ab.lengthSq()), 0, 1);
  near.copy(a).addScaledVector(ab, k);
  return p.distanceTo(near);
}

/** distance from p to the capsule's surface; < 0 inside */
export function volGap(p: THREE.Vector3, v: Vol): number {
  return segDist(p, V(v.a), V(v.b), new THREE.Vector3()) - v.r;
}

/**
 * The volumes held items must stay out of, from bone model positions and rotations: the head (a
 * sphere-ish capsule with a 4 cm margin), pelvis and skirt, and each thigh (hip to knee).
 */
export function bodyVols(pos: (b: BoneName) => THREE.Vector3, rot: (b: BoneName) => THREE.Quaternion): Vol[] {
  const hq = rot('head'), hu = UP.clone().applyQuaternion(hq);
  const c = pos('head').clone().add(new THREE.Vector3(0, 0.2, 0.01).applyQuaternion(hq));
  const pu = UP.clone().applyQuaternion(rot('hips')), hp = pos('hips');
  const arr = (v: THREE.Vector3) => v.toArray() as V3;
  return [
    { a: arr(c.clone().addScaledVector(hu, -0.04)), b: arr(c.clone().addScaledVector(hu, 0.06)), r: 0.25 + 0.04, head: true },
    { a: arr(hp.clone().addScaledVector(pu, -0.17)), b: arr(hp.clone().addScaledVector(pu, 0.24)), r: 0.18, head: false },
    { a: arr(pos('thighR')), b: arr(pos('shinR')), r: 0.13, head: false },
    { a: arr(pos('thighL')), b: arr(pos('shinL')), r: 0.13, head: false },
  ];
}

interface VolV { a: THREE.Vector3; b: THREE.Vector3; r: number; head: boolean }

/** the gaps of an item placed at `hand` with rotation `wq`, and the push out of its deepest point */
function contact(s: Slot, wq: THREE.Quaternion, hand: THREE.Vector3, vols: VolV[]) {
  const w = new THREE.Vector3(), near = new THREE.Vector3(), push = new THREE.Vector3();
  let deep = 0, headGap = Infinity, bodyGap = Infinity, low = Infinity;
  for (const h of s.hull) low = Math.min(low, w.copy(h).applyQuaternion(wq).add(hand).y);
  for (const v of vols)
    for (const h of v.head ? s.headHull : s.hull) {
      w.copy(h).applyQuaternion(wq).add(hand);
      const d = segDist(w, v.a, v.b, near) - v.r;
      if (v.head) headGap = Math.min(headGap, d);
      else bodyGap = Math.min(bodyGap, d);
      if (-d > deep) {
        deep = -d;
        push.copy(w).sub(near).normalize().multiplyScalar(deep + 0.005);
      }
    }
  return { deep, push, headGap, bodyGap, low };
}

/**
 * Places one hand: arm IK to the target, then up to 8 corrections that lift the item's lowest hull
 * point to minY (or pull it down onto minY by `snap`, main hand only) and push its deepest point out
 * of the body volumes. With `rigid` the item rides the forearm at that local rotation (re-aimed after
 * each correction); `wq` comes back as the item's final model rotation.
 */
function place(s: Slot, shoulder: THREE.Vector3, target: THREE.Vector3, pole: THREE.Vector3, wq: THREE.Quaternion, vols: VolV[], ground: { minY: number; snap: number } | null, rigid?: THREE.Quaternion) {
  let arm = solveArm(shoulder, target, pole), pushed = 0;
  if (rigid) wq.copy(arm.fore).multiply(rigid);
  for (let it = 0; it < 8 && s.hull.length; it++) {
    const c = contact(s, wq, arm.hand, vols);
    const dy = !ground ? 0 : c.low < ground.minY ? ground.minY - c.low : ground.snap * (ground.minY - c.low);
    if (it === 0) pushed = c.deep;
    if (Math.abs(dy) < 1e-3 && c.deep < 1e-3) break;
    target.y += dy;
    target.add(c.push);
    arm = solveArm(shoulder, target, pole);
    if (rigid) wq.copy(arm.fore).multiply(rigid);
  }
  return { arm, pushed, final: contact(s, wq, arm.hand, vols) };
}

// ------------------------------------------------------------------ the solve

/**
 * Solves one pose for a grip to bone-local quaternions, the hips position and the weapon hull points.
 * `main` drives weaponR (the bow: arrowNock, weaponR stays identity); `off` drives weaponL by IK, or,
 * when null, the left arm takes the Euler angles, blended by offOnMain.w toward an IK grip on the main
 * haft at `at` metres down from the main hand (elbow pole: the main pole mirrored in x).
 */
export function solvePose(p: Pose, grip: Grip, stats?: SolveStats): Solved {
  const q = Object.fromEntries(BONE_NAMES.map((b) => [b, new THREE.Quaternion()])) as Record<BoneName, THREE.Quaternion>;
  for (const b of ['hips', 'spine', 'chest', 'head'] as const) q[b] = eq(p[b]);
  const { hipsQ, hipsP, chestQ, chestP } = chestFrame(p);
  const legs = { R: solveLeg('R', hipsP, hipsQ, p.footR), L: solveLeg('L', hipsP, hipsQ, p.footL) };

  const fromChest = (v: V3 | THREE.Vector3) => V(v instanceof THREE.Vector3 ? v.toArray() : v).sub(REST.chest).applyQuaternion(chestQ).add(chestP);
  const dirChest = (d: V3) => V(d).normalize().applyQuaternion(chestQ);
  const headQ = chestQ.clone().multiply(q.head);
  const at: Partial<Record<BoneName, THREE.Vector3>> = {
    hips: hipsP, head: REST.head.clone().sub(REST.chest).applyQuaternion(chestQ).add(chestP),
    thighR: legs.R.H, shinR: legs.R.knee, thighL: legs.L.H, shinL: legs.L.knee,
  };
  const rot: Partial<Record<BoneName, THREE.Quaternion>> = { hips: hipsQ, head: headQ };
  const vols: VolV[] = bodyVols((b) => at[b]!, (b) => rot[b]!).map((v) => ({ a: V(v.a), b: V(v.b), r: v.r, head: v.head }));

  const slots = p.tool ? toolSlots(p.tool) : p.pick ? pickSlots() : p.stow ? stowSlots() : slotsOf(grip);
  // the main hand: IK to the hold, the item oriented, kept above the ground and out of the body
  const mainQ = itemQ(dirChest(p.main.dir), dirChest(p.main.up), slots.main);
  const mainPole = dirChest(p.main.pole);
  const rigidQ = (h: Hold) => (h.rigid ? new THREE.Quaternion(...h.rigid).normalize() : undefined);
  const main = place(slots.main, fromChest(REST.upperArmR), fromChest(p.main.p), mainPole, mainQ, vols, { minY: p.minY, snap: p.snap }, rigidQ(p.main));
  q.upperArmR = chestQ.clone().invert().multiply(main.arm.upper);
  q.forearmR = main.arm.upper.clone().invert().multiply(main.arm.fore);
  q[slots.main.bone] = main.arm.fore.clone().invert().multiply(mainQ);

  // the off hand
  const shoulderL = fromChest(REST.upperArmL);
  let offQ: THREE.Quaternion, offHand: THREE.Vector3, offPushed = 0, offMiss = 0;
  const fin = [main.final];
  if (p.off) {
    offQ = itemQ(dirChest(p.off.dir), dirChest(p.off.up), slots.off);
    const off = place(slots.off, shoulderL, fromChest(p.off.p), dirChest(p.off.pole), offQ, vols, null, rigidQ(p.off));
    fin.push(off.final);
    q.upperArmL = chestQ.clone().invert().multiply(off.arm.upper);
    q.forearmL = off.arm.upper.clone().invert().multiply(off.arm.fore);
    q.weaponL = off.arm.fore.clone().invert().multiply(offQ);
    offHand = off.arm.hand;
    offPushed = off.pushed;
    offMiss = off.arm.short;
  } else {
    q.upperArmL = eq(p.upperArmL);
    q.forearmL = eq(p.forearmL);
    q.handL = eq(p.handL);
    const om = p.offOnMain;
    if (om && om.w > 0.001) {
      const haft = dirChest(p.main.dir);
      const pole = V(p.main.pole).multiply(new THREE.Vector3(-1, 1, 1)).normalize().applyQuaternion(chestQ);
      const l = solveArm(shoulderL, main.arm.hand.clone().addScaledVector(haft, -om.at), pole);
      const w = Math.min(1, om.w);
      q.upperArmL.slerp(chestQ.clone().invert().multiply(l.upper), w);
      q.forearmL.slerp(l.upper.clone().invert().multiply(l.fore), w);
      q.handL.slerp(new THREE.Quaternion(), w);
      if (w > 0.99) offMiss = l.short;
    }
    // FK down the left arm: an item on weaponL rides the hand as posed
    const upperW = chestQ.clone().multiply(q.upperArmL);
    const elbow = REST.forearmL.clone().sub(REST.upperArmL).applyQuaternion(upperW).add(shoulderL);
    const foreW = upperW.clone().multiply(q.forearmL);
    offHand = REST.handL.clone().sub(REST.forearmL).applyQuaternion(foreW).add(elbow);
    offQ = foreW.multiply(q.handL);
    if (slots.off.hull.length) fin.push(contact(slots.off, offQ, offHand, vols));
  }

  // stowed items (an emote): the item bones keep their rest turn on the hands, so the (hidden) items
  // keep their seams with the hands; the bare hands follow the forearms as always
  if (p.stow) {
    q[slots.main.bone] = new THREE.Quaternion();
    q.weaponL = new THREE.Quaternion();
  }

  // legs and skirts: the side panels follow part of the thigh swing; the front panel follows the
  // forward-most thigh, the back panel the back-most (theta: the thigh's local X swing, + = forward)
  const swing = (t: THREE.Quaternion) => {
    const d = new THREE.Vector3(0, -1, 0).applyQuaternion(t);
    return Math.atan2(-d.z, -d.y);
  };
  for (const s of ['R', 'L'] as const) {
    const l = legs[s];
    q[`thigh${s}`] = l.thigh;
    q[`shin${s}`] = l.shin;
    q[`foot${s}`] = l.foot;
    q[`skirt${s}`] = new THREE.Quaternion().slerp(l.thigh, p.skirt);
  }
  const tR = swing(legs.R.thigh), tL = swing(legs.L.thigh);
  // flare: every panel swung at least this far, the front forward, the back back and each side panel the
  // way its thigh swings, all about the hips' X only (so the side panels' seams with the hips stay shut; a
  // flared side panel drops its thigh's twist and roll, which would tip its outer edge into the ground)
  const fl = p.flare ?? 0, X = new THREE.Vector3(1, 0, 0);
  q.skirtF = new THREE.Quaternion().setFromAxisAngle(X, Math.max(Math.max(tR, tL, 0) * p.skirt, fl));
  q.skirtB = new THREE.Quaternion().setFromAxisAngle(X, Math.min(Math.min(tR, tL, 0) * p.skirt, -fl));
  if (fl)
    for (const [s, th] of [['R', tR], ['L', tL]] as const)
      q[`skirt${s}`] = new THREE.Quaternion().setFromAxisAngle(X, (th < 0 ? -1 : 1) * Math.max(Math.abs(th * p.skirt), fl));

  // the weapon hull points, in weaponFrames order
  const weaponPts: THREE.Vector3[] = [];
  if (p.pick || p.tool) for (const h of slots.main.hull) weaponPts.push(h.clone().applyQuaternion(mainQ).add(main.arm.hand));
  else if (!p.stow) for (const f of weaponFrames(grip)) {
    const [wq, hand] = f.bone === 'weaponR' ? [mainQ, main.arm.hand] : [offQ, offHand];
    for (const h of f.hull) weaponPts.push(V(h).applyQuaternion(wq).add(hand));
  }

  if (stats) {
    stats.mainMiss = Math.max(stats.mainMiss, main.arm.short);
    stats.offMiss = Math.max(stats.offMiss, offMiss);
    for (const c of fin) {
      stats.weaponLow = Math.min(stats.weaponLow, c.low);
      stats.headGap = Math.min(stats.headGap, c.headGap);
      stats.bodyGap = Math.min(stats.bodyGap, c.bodyGap);
    }
    stats.push = Math.max(stats.push, main.pushed, offPushed);
  }
  return { q, hipsP, weaponPts };
}
