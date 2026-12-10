// Locomotion clips (spec 6.6): idle, the walk family (walk, walk_back, strafe_L/R), crouch and
// crouch_walk, the air (jump_up, fall, land_light, land_heavy) and the side step (step_ready, step_L/R).
// The legs are shared by every grip; the arms ride on the grip's READY carry (the holds are in the
// chest frame, so they follow the torso's twist and lean).
//
// The walk family is played by distance (spec 6.5): clip time = ((walked m / WALK_CYCLE_M) mod 1) × WALK_T.
// A planted foot therefore moves back at exactly WALK_CYCLE_M / WALK_T in clip time and stays put on
// the ground at any speed. "Planted" is what the foot-slide check sees: an ankle within 1 cm of its flat
// height. A foot enters and leaves that band slowly (a heel-to-toe roll at ≤ SLOPE m/s), so the touch-down
// and the toe-off never read as a slide, and the toe or heel rests on the ground while it rolls.
import { ANKLE_Y, type E, easeIn, easeOut, type Foot, foot, type Hold, keyed, lin, mix, P, type Pose, READY, smooth } from '../author';
import type { ClipDef } from '../bake';
import { GRIPS, type Grip, type V3 } from '../bones';
import { STEP_MOVE_T, STEP_READY_T, STEP_RECOVERY_T, WALK_CYCLE_M, WALK_T } from '../timing';

export { WALK_CYCLE_M, WALK_T };
/** how fast a planted foot moves back in clip time (m/s) */
const V = WALK_CYCLE_M / WALK_T;

// ------------------------------------------------------------------ helpers

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const TAU = Math.PI * 2;

/** a pose's holds moved by offsets (chest-frame metres); null keeps a hold as is */
export function shift(p: Pose, main: V3 | null, off: V3 | null = null): Pose {
  const add = (h: Hold, d: V3): Hold => ({ ...h, p: [h.p[0] + d[0], h.p[1] + d[1], h.p[2] + d[2]] });
  return { ...p, main: main ? add(p.main, main) : p.main, off: p.off && off ? add(p.off, off) : p.off };
}

export type TorsoKey = 'hipsPos' | 'hips' | 'spine' | 'chest' | 'head' | 'upperArmL' | 'forearmL';
/** a pose with offsets added to the torso (and the free left arm) */
export function bend(p: Pose, o: Partial<Record<TorsoKey, E>>): Pose {
  const out = { ...p };
  for (const k of Object.keys(o) as TorsoKey[]) {
    const a = p[k], b = o[k]!;
    out[k] = [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  }
  return out;
}

// ------------------------------------------------------------------ the foot on the ground

/** the ankle height (above ANKLE_Y) the stance roll starts and ends at; the check's band is 0.01 */
const EDGE = 0.0115;
/**
 * the fastest an ankle in the band moves (clip time, m/s). Well under the 0.15 m/s slide limit: between
 * the 120 fps keys the per-bone interpolation sags the ankle by up to ~1 mm, which adds to it.
 */
const SLOPE = 0.08;
/** the foot around its ankle (m): the toe edge ahead, the heel edge behind, the sole below */
const TOE = 0.121, HEEL = 0.099, SOLE = ANKLE_Y;

/** the largest roll (rad) that keeps the toe (toe-down) or heel (toe-up) at or above the ground */
function maxRoll(ankleY: number, toeDown: boolean): number {
  const L = toeDown ? TOE : HEEL;
  let lo = 0, hi = 1.4;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (ankleY - SOLE * Math.cos(m) - L * Math.sin(m) >= 0) lo = m;
    else hi = m;
  }
  return lo;
}
/** a pitch limited so the foot stays out of the ground (+ = toe up) */
export const groundPitch = (ankleY: number, pitch: number) =>
  pitch < 0 ? -Math.min(-pitch, maxRoll(ankleY, true)) : Math.min(pitch, maxRoll(ankleY, false));

export interface Gait {
  /** body travel direction (model x, z) */
  dir: [number, number];
  /** share of the cycle a foot is in the stance roll */
  duty: number;
  /** swing apex above the band edge (m) and where in the swing it comes (0..1) */
  lift: number; apex: number;
  /** the stance centre of each foot (model x, z) */
  centreR: [number, number]; centreL: [number, number];
  /** phase of the right and the left foot's touch-down in the cycle */
  phaseR: number; phaseL: number;
  /** stance roll: +1 heel to toe (forward), −1 toe to heel (backward), 0 on the ball of the foot */
  roll: 1 | -1 | 0;
  /** toe-out of the right foot (the left mirrored), rad */
  yaw: number;
  /** foot pitch through the swing: just after toe-off, and reaching for the ground */
  swingPitch: [number, number];
  /** smooth share of the swing's travel (see across); default 0.5 */
  ease?: number;
}

/**
 * ease of the swing across the ground: part linear, part smooth (share `ease`), so the foot leaves and
 * meets the ground still moving. With ease ≤ duty the swing never overshoots the stance range.
 */
const across = (u: number, ease: number) => (1 - ease) * u + ease * smooth(u);
/** the swing's height profile, 0 at both ends, 1 at `apex` */
function arc(u: number, apex: number): number {
  const w = u <= apex ? (u / apex) * 0.5 : 0.5 + ((u - apex) / (1 - apex)) * 0.5;
  return Math.sin(Math.PI * w) ** 2;
}

/** one foot of a gait at cycle phase `ph` (0..1) */
export function gaitFoot(g: Gait, ph: number, side: 'R' | 'L'): Foot {
  const T = WALK_T, Dt = g.duty * T, s = V * Dt;
  const local = (((ph - (side === 'R' ? g.phaseR : g.phaseL)) % 1) + 1) % 1;
  const tau = local * T;
  const [cx, cz] = side === 'R' ? g.centreR : g.centreL;
  const yaw = side === 'R' ? -g.yaw : g.yaw;
  let w: number, y: number, pitch: number;
  if (tau < Dt) {
    // the stance: still on the ground; the ankle dips into the band and rises out of it at ≤ SLOPE
    const r = 0.012, x = tau - Dt / 2;
    const m = Math.sqrt((Dt / 2) ** 2 + r * r) - Math.sqrt(x * x + r * r);
    w = 0;
    y = ANKLE_Y + EDGE - SLOPE * m;
    const k = tau / Dt; // 0 at touch-down, 1 at toe-off
    // the heel (or toe) rests on the ground, then the foot rolls over onto the other end
    const heel = maxRoll(y, false), toe = -maxRoll(y, true);
    pitch = g.roll === 1 ? lerp(heel, toe, smooth((k - 0.3) / 0.2)) : g.roll === -1 ? lerp(toe, heel, smooth((k - 0.5) / 0.2)) : toe;
  } else {
    const u = (tau - Dt) / (T - Dt);
    w = V * T * across(u, g.ease ?? 0.5);
    y = ANKLE_Y + EDGE + g.lift * arc(u, g.apex);
    const [p0, p1] = g.swingPitch;
    pitch = u < 0.3 ? lerp(p0 * 0.6, p0, smooth(u / 0.3)) : lerp(p0, p1, smooth((u - 0.3) / 0.7));
  }
  const a = s / 2 + w - V * tau; // along the travel, from the stance centre
  return { p: [cx + a * g.dir[0], y, cz + a * g.dir[1]], pitch: groundPitch(y, pitch), yaw };
}

// ------------------------------------------------------------------ idle

/** breathing and a small sway of the held item, on the grip's own ready stance (2.4 s loop) */
export function idlePose(grip: Grip, t: number): Pose {
  const ready = READY[grip];
  const w = (t / 2.4) * TAU;
  const b = Math.sin(w), s = Math.sin(w - 0.9);
  const p = structuredClone(ready);
  p.hipsPos[1] += -0.006 + b * 0.006;
  p.chest[0] += -b * 0.03;
  p.head[0] += b * 0.025;
  p.main.p[1] += s * 0.012;
  const h = ready.main.dir;
  p.main.dir = [h[0] + s * 0.04, h[1], h[2] + Math.sin(w * 2) * 0.04];
  return p;
}

// ------------------------------------------------------------------ the walk family

/** a brisk walk-run: a long stride, a short contact, a flight between the steps */
export const WALK_GAIT: Gait = {
  dir: [0, -1], duty: 0.22, lift: 0.11, apex: 0.28,
  centreR: [0.085, 0.01], centreL: [-0.085, 0.01],
  phaseR: 0, phaseL: 0.5, roll: 1, yaw: 0.06, swingPitch: [-1.0, 0.3],
};
const BACK_GAIT: Gait = {
  dir: [0, 1], duty: 0.22, lift: 0.1, apex: 0.5,
  centreR: [0.1, 0.0], centreL: [-0.1, 0.0],
  phaseR: 0, phaseL: 0.5, roll: -1, yaw: 0.1, swingPitch: [0.1, -0.35],
};
/** side steps: short contacts, the feet a hip-width apart; the swing never overshoots, so they never cross */
const strafeGait = (dirX: 1 | -1): Gait => ({
  dir: [dirX, 0], duty: 0.14, lift: 0.1, apex: 0.45,
  centreR: [0.21, 0.02], centreL: [-0.21, -0.02],
  phaseR: dirX > 0 ? 0 : 0.5, phaseL: dirX > 0 ? 0.5 : 0, roll: 0, yaw: 0.12, swingPitch: [-0.5, -0.25], ease: 0.14,
});
const STRAFE_L = strafeGait(-1), STRAFE_R = strafeGait(1);

/**
 * The arms of a grip while moving: the carry rides the torso, bobs with it and swings a little against
 * the legs (c = +1 when the right foot is ahead). The free left arm (staff) swings fully.
 */
function carry(grip: Grip, base: Pose, c: number, bob: number, k = 1): Pose {
  const p = shift(base, [0, bob * 0.012, 0.03 * c * k], [0, bob * 0.012, -0.03 * c * k]);
  return grip === 'staff' ? { ...p, upperArmL: [0.1 + 0.55 * c * k, 0, -0.16], forearmL: [0.75 + 0.3 * Math.max(0, c) * k, 0, 0] } : p;
}

interface Torso { hipsY: number; hipsZ: number; bob: number; lean: number; yaw: number; roll?: number; dirRoll?: number }

/** a gait pose: the feet from the gait, the torso bobbing (lowest at each mid-stance) and twisting */
function gaitPose(grip: Grip, g: Gait, base: Pose, tor: Torso, t: number): Pose {
  const ph = (t / WALK_T) % 1;
  const c = Math.cos(TAU * ph);
  const bob = -Math.cos(2 * TAU * (ph - g.duty / 2));
  const sway = Math.sin(TAU * ph);
  const roll = tor.roll ?? 0.04, dr = tor.dirRoll ?? 0;
  const p = P(base, {
    hipsPos: [dr * 0.25, tor.hipsY + bob * tor.bob, tor.hipsZ],
    hips: [-0.06 + tor.lean * 0.3, tor.yaw * c, roll * sway + dr],
    spine: [tor.lean * 0.6, -tor.yaw * 0.55 * c, -dr * 0.6],
    chest: [tor.lean * 0.4, -tor.yaw * 0.6 * c, -roll * 0.6 * sway - dr * 0.4],
    head: [-tor.lean * 1.1 + 0.06 - bob * 0.015, tor.yaw * 0.55 * c, 0],
    footR: gaitFoot(g, ph, 'R'),
    footL: gaitFoot(g, ph, 'L'),
  });
  return carry(grip, p, c, bob);
}

export const walkPose = (grip: Grip, t: number): Pose =>
  gaitPose(grip, WALK_GAIT, READY[grip], { hipsY: -0.095, hipsZ: 0.0, bob: 0.018, lean: -0.16, yaw: 0.14 }, t);
const walkBackPose = (grip: Grip, t: number): Pose =>
  gaitPose(grip, BACK_GAIT, READY[grip], { hipsY: -0.1, hipsZ: 0.02, bob: 0.012, lean: 0.0, yaw: 0.06 }, t);
const strafePose = (grip: Grip, g: Gait, t: number): Pose =>
  gaitPose(grip, g, READY[grip], { hipsY: -0.1, hipsZ: 0.0, bob: 0.015, lean: -0.05, yaw: 0, roll: 0.02, dirRoll: g.dir[0] * 0.08 }, t);

// ------------------------------------------------------------------ crouch

/** knees bent, the hips 0.2 m down, the back straight (the torso tips forward from the hips as one) */
const crouchOf = (grip: Grip): Pose =>
  P(READY[grip], {
    hipsPos: [0, -0.235, 0.06],
    hips: [-0.32, 0.1, 0],
    spine: [0.06, -0.04, 0],
    chest: [0.04, -0.06, 0],
    head: [0.28, 0, 0],
    footR: foot(0.17, 0.04, 0, ANKLE_Y, -0.3),
    footL: foot(-0.17, -0.08, 0, ANKLE_Y, 0.3),
    upperArmL: [0.3, 0, -0.15],
    forearmL: [0.6, 0, 0],
  });
const crouchPose = (grip: Grip) => keyed([[0, READY[grip]], [0.12, crouchOf(grip), easeOut]]);

const CROUCH_GAIT: Gait = {
  dir: [0, -1], duty: 0.33, lift: 0.035, apex: 0.5,
  centreR: [0.15, 0.03], centreL: [-0.15, 0.03],
  phaseR: 0, phaseL: 0.5, roll: 1, yaw: 0.2, swingPitch: [-0.4, 0.15],
};
const crouchWalkPose = (grip: Grip, t: number): Pose =>
  gaitPose(grip, CROUCH_GAIT, crouchOf(grip), { hipsY: -0.165, hipsZ: 0.05, bob: 0.01, lean: 0, yaw: 0.06, roll: 0.02 }, t);

// ------------------------------------------------------------------ the air

/** arms out for balance (IK holds pushed out and up; the staff's free left arm lifted) */
function armsOut(grip: Grip, p: Pose, k: number): Pose {
  const q = shift(p, [0.04 * k, 0.06 * k, 0.02 * k], [-0.03 * k, 0.05 * k, 0.02 * k]);
  return grip === 'staff' ? mix(q, { ...q, upperArmL: [0.2, 0, -0.75], forearmL: [0.5, 0, 0] }, k) : q;
}

const jumpPose = (grip: Grip) => {
  const r = READY[grip];
  // the push: down onto the balls of the feet, then the legs extend and the toes point
  const push = P(bend(r, { hips: [-0.15, 0, 0], spine: [-0.05, 0, 0], head: [0.15, 0, 0] }), {
    hipsPos: [0, -0.1, 0.03],
    footR: foot(0.13, 0.04, 0, ANKLE_Y, -0.1), footL: foot(-0.13, -0.04, 0, ANKLE_Y, 0.1),
  });
  const ext = P(bend(r, { hips: [-0.05, 0, 0], spine: [0.04, 0, 0], head: [0.02, 0, 0] }), {
    hipsPos: [0, 0.04, 0],
    footR: foot(0.11, 0.06, -0.8, ANKLE_Y + 0.07, -0.05), footL: foot(-0.11, -0.02, -0.8, ANKLE_Y + 0.07, 0.05),
  });
  const tuck = armsOut(grip, P(bend(r, { hips: [-0.1, 0, 0], spine: [-0.03, 0, 0], head: [0.1, 0, 0] }), {
    hipsPos: [0, 0.03, 0],
    footR: foot(0.11, 0.02, -0.4, ANKLE_Y + 0.17, -0.05), footL: foot(-0.11, -0.1, -0.5, ANKLE_Y + 0.12, 0.05),
  }), 0.4);
  return keyed([[0, push], [0.06, ext, easeOut], [0.15, tuck, smooth]]);
};

/** knees up a little, arms out, a slow paddle of the legs and arms (0.6 s loop) */
function fallPose(grip: Grip, t: number): Pose {
  const w = (t / 0.6) * TAU, a = Math.sin(w), b = Math.cos(w);
  const p = P(bend(READY[grip], { hips: [-0.12, 0.04 * a, 0], spine: [-0.03, 0, 0.02 * b], head: [0.15, 0, 0] }), {
    hipsPos: [0, 0.03 + 0.008 * b, 0],
    footR: foot(0.12, -0.02 + 0.04 * a, -0.45, ANKLE_Y + 0.17 + 0.02 * b, -0.08),
    footL: foot(-0.12, 0.02 - 0.04 * a, -0.5, ANKLE_Y + 0.13 - 0.02 * b, 0.08),
  });
  const q = armsOut(grip, p, grip === 'bow' || grip === 'daggers' ? 0.5 : 1);
  return grip === 'staff' ? { ...q, upperArmL: [0.2 + 0.1 * a, 0, -0.75 + 0.06 * b], forearmL: [0.5, 0, 0] } : shift(q, [0, 0.01 * a, 0], null);
}

/** a landing: the feet arrive a little apart, the knees take it, the body comes back up */
function landPose(grip: Grip, depth: number, lean: number, dur: number) {
  const r = READY[grip];
  const feet = { footR: r.footR, footL: r.footL };
  const touch = armsOut(grip, P(bend(r, { hips: [-0.06, 0, 0], head: [0.05, 0, 0] }), { ...feet, hipsPos: [0, -0.02, 0] }), 0.5);
  const low = armsOut(grip, P(bend(r, { hips: [-0.22 * lean - 0.12, 0, 0], spine: [-0.1 * lean, 0, 0], chest: [-0.06 * lean, 0, 0], head: [0.25 + 0.3 * lean, 0, 0] }), {
    ...feet, hipsPos: [0, -depth, 0.03 + 0.05 * lean],
  }), 0.3 * (1 - lean));
  return keyed([[0, touch], [dur * 0.35, low, easeOut], [dur, r, smooth]]);
}

// ------------------------------------------------------------------ the side step

/**
 * A quick, shallow, centred dip: either leg can push. It lasts only the tuned startup (60 ms, Task 38),
 * so it is a flick of the knees, not a wind-up pose.
 */
const stepReadyOf = (grip: Grip): Pose =>
  P(bend(READY[grip], { hips: [-0.1, -0.06, 0], head: [0.1, 0.06, 0] }), {
    hipsPos: [0, -0.06, 0.02],
    footR: foot(0.19, 0.03, 0, ANKLE_Y, -0.2),
    footL: foot(-0.19, -0.03, 0, ANKLE_Y, 0.2),
  });
const stepReadyPose = (grip: Grip) => keyed([[0, READY[grip]], [STEP_READY_T, stepReadyOf(grip), easeOut]]);

/**
 * A sideways hop over the sim's move window (STEP_MOVE_T, 0.45 s: pushed off the far foot, both feet
 * tucked, the body leaning into the hop), then the recovery (STEP_RECOVERY_T, 0.2 s: the near foot
 * first, the knees soak it, back to ready). s = −1 for step_L (to −X), +1 for step_R.
 */
function stepPose(grip: Grip, s: 1 | -1) {
  const r = READY[grip], start = stepReadyOf(grip);
  const lean = s * 0.3; // roll toward the step
  const near = s > 0 ? 'footR' : 'footL', far = s > 0 ? 'footL' : 'footR';
  const fx = (side: 'footR' | 'footL') => (side === 'footR' ? 1 : -1);
  const toe = (side: 'footR' | 'footL', k: number) => (side === 'footR' ? -k : k);
  const push = P(bend(start, { hips: [0, 0, -lean * 0.5], chest: [0, 0, lean * 0.2] }), {
    hipsPos: [s * 0.06, -0.08, 0.03],
    [near]: foot(fx(near) * 0.2, 0.02, -0.2, ANKLE_Y + 0.04, toe(near, 0.2)),
    [far]: foot(fx(far) * 0.15, -0.02, -0.5, ANKLE_Y + 0.02, toe(far, 0.2)),
  });
  const air = armsOut(grip, P(bend(r, { hips: [-0.12, 0, -lean], spine: [0, 0, lean * 0.3], chest: [0, 0, lean * 0.3], head: [0.12, 0, lean * 0.4] }), {
    hipsPos: [s * 0.03, 0.1, 0.02],
    [near]: foot(fx(near) * 0.2, 0.0, -0.3, ANKLE_Y + 0.17, toe(near, 0.2)),
    [far]: foot(fx(far) * 0.06, 0.0, -0.45, ANKLE_Y + 0.24, toe(far, 0.2)),
  }), 0.5);
  const reach = armsOut(grip, P(bend(r, { hips: [-0.08, 0, -lean * 0.7], spine: [0, 0, lean * 0.2], chest: [0, 0, lean * 0.2], head: [0.08, 0, lean * 0.3] }), {
    hipsPos: [s * 0.02, 0.0, 0.02],
    [near]: foot(fx(near) * 0.2, 0.02, -0.25, ANKLE_Y + 0.04, toe(near, 0.2)),
    [far]: foot(fx(far) * 0.1, -0.02, -0.4, ANKLE_Y + 0.1, toe(far, 0.2)),
  }), 0.4);
  const land = P(bend(r, { hips: [-0.2, 0, -lean * 0.3], head: [0.18, 0, 0] }), {
    hipsPos: [s * 0.04, -0.13, 0.04],
    [near]: foot(fx(near) * 0.2, 0.02, 0, ANKLE_Y, toe(near, 0.25)),
    [far]: foot(fx(far) * 0.14, -0.02, 0, ANKLE_Y, toe(far, 0.2)),
  });
  const settle = P(land, { hipsPos: [s * 0.02, -0.06, 0.02], hips: r.hips });
  const ready = P(r, { [near]: land[near], [far]: land[far] });
  const M = STEP_MOVE_T, R = STEP_RECOVERY_T; // key times authored for M 0.45 s, recovery 0.25 s, then scaled
  const m = (t: number) => (t / 0.45) * M, rc = (t: number) => M + (t / 0.25) * R;
  return keyed([
    [0, start], [m(0.06), push, easeIn], [m(0.22), air, easeOut], [m(0.42), reach, smooth], [M, P(reach, { [near]: land[near] }), lin],
    [rc(0.08), land, easeOut], [rc(0.17), settle, smooth], [M + R, ready, smooth],
  ]);
}

// ------------------------------------------------------------------ the clip table

type Def = Omit<ClipDef, 'grip' | 'pose'> & { pose: (grip: Grip) => (t: number) => Pose };
const DEFS: Def[] = [
  { name: 'idle', duration: 2.4, fps: 30, loop: true, additive: false, fadeInMs: 150, pose: (g) => (t) => idlePose(g, t) },
  { name: 'walk', duration: WALK_T, fps: 120, loop: true, additive: false, fadeInMs: 120, pose: (g) => (t) => walkPose(g, t) },
  { name: 'walk_back', duration: WALK_T, fps: 120, loop: true, additive: false, fadeInMs: 120, pose: (g) => (t) => walkBackPose(g, t) },
  { name: 'strafe_L', duration: WALK_T, fps: 120, loop: true, additive: false, fadeInMs: 120, pose: (g) => (t) => strafePose(g, STRAFE_L, t) },
  { name: 'strafe_R', duration: WALK_T, fps: 120, loop: true, additive: false, fadeInMs: 120, pose: (g) => (t) => strafePose(g, STRAFE_R, t) },
  { name: 'crouch', duration: 0.12, fps: 60, loop: false, additive: false, fadeInMs: 80, pose: crouchPose },
  { name: 'crouch_walk', duration: WALK_T, fps: 120, loop: true, additive: false, fadeInMs: 120, pose: (g) => (t) => crouchWalkPose(g, t) },
  { name: 'jump_up', duration: 0.15, fps: 60, loop: false, additive: false, fadeInMs: 50, pose: jumpPose },
  { name: 'fall', duration: 0.6, fps: 30, loop: true, additive: false, fadeInMs: 100, pose: (g) => (t) => fallPose(g, t) },
  { name: 'land_light', duration: 0.18, fps: 60, loop: false, additive: false, fadeInMs: 40, pose: (g) => landPose(g, 0.07, 0, 0.18) },
  { name: 'land_heavy', duration: 0.3, fps: 60, loop: false, additive: false, fadeInMs: 40, pose: (g) => landPose(g, 0.2, 1, 0.3) },
  { name: 'step_ready', duration: STEP_READY_T, fps: 60, loop: false, additive: false, fadeInMs: 60, pose: stepReadyPose },
  { name: 'step_L', duration: STEP_MOVE_T + STEP_RECOVERY_T, fps: 60, loop: false, additive: false, fadeInMs: 60, pose: (g) => stepPose(g, -1) },
  { name: 'step_R', duration: STEP_MOVE_T + STEP_RECOVERY_T, fps: 60, loop: false, additive: false, fadeInMs: 60, pose: (g) => stepPose(g, 1) },
];

export const LOCOMOTION_DEFS: readonly ClipDef[] = GRIPS.flatMap((grip) => DEFS.map(({ pose, ...d }) => ({ ...d, grip, pose: pose(grip) })));
