// Ground and between-key passes for the authored reaction and attack clips (bake time only).
//
// settleGround: no grain of any style that plays the grip (body, skirt or robe, held item) goes below the
// ground. Each sample is solved and its lowest grains found; the hips, a foot target or a hold are raised
// by what sinks, and the raises are smoothed over time like the clearance pushes, so nothing pops.
//
// fixKeys: the baked clip is a slerp per bone between keys (60 fps), not the solved pose, and a fast
// fall can swing an item through the hips or a limb through the ground between two keys that are each
// clean. This plays the keys the way the baked clip will, 240 times a second, and nudges the two keys
// around any contact (the hold out along the escape direction, the hips / foot / hold up from the ground)
// until the in-between is clean too.
import * as THREE from 'three/webgpu';
import type { Hold, Pose } from '../author';
import { keyCount } from '../bake';
import { type BoneName, G, GRIP_OF_STYLE, type Grip, INFANTRY_BONES, type V3, weaponFrames } from '../bones';
import { boneGrains } from '../skin';
import { bodyVols, chestFrame, solvePose, volGap } from '../solve';

const REST_AT = Object.fromEntries(INFANTRY_BONES.map((b) => [b.name, new THREE.Vector3(...b.at)])) as Record<BoneName, THREE.Vector3>;
const PARENT = Object.fromEntries(INFANTRY_BONES.map((b) => [b.name, b.parent])) as Record<BoneName, BoneName | null>;

/** model positions and rotations of every bone from bone-local rotations and the hips position (FK from the root) */
export function fkLocal(q: Record<BoneName, THREE.Quaternion>, hipsP: THREE.Vector3) {
  const pos = {} as Record<BoneName, THREE.Vector3>, rot = {} as Record<BoneName, THREE.Quaternion>;
  for (const b of INFANTRY_BONES) {
    const n = b.name as BoneName, pn = PARENT[n];
    if (!pn) { pos[n] = new THREE.Vector3(); rot[n] = q[n].clone(); continue; }
    rot[n] = rot[pn].clone().multiply(q[n]);
    pos[n] = n === 'hips' ? hipsP.clone() : REST_AT[n].clone().sub(REST_AT[pn]).applyQuaternion(rot[pn]).add(pos[pn]);
  }
  return { pos, rot };
}

/** model positions and rotations of every bone of a solved pose */
export function fk(p: Pose, grip: Grip) {
  const s = solvePose(p, grip);
  return fkLocal(s.q, s.hipsP);
}

// ------------------------------------------------------------------ the grains that can touch the ground

/** golden-spiral directions: a grain that is lowest under some rotation is extreme along one of these (near enough) */
const DIRS = Array.from({ length: 160 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 160, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5));
  return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
});
const gripGrainCache = new Map<Grip, [BoneName, THREE.Vector3[]][]>();
/** per bone, the bone-space grain centres of every style of the grip that can be a lowest grain (the extremes) */
export function gripGrains(grip: Grip): [BoneName, THREE.Vector3[]][] {
  let out = gripGrainCache.get(grip);
  if (out) return out;
  const by = new Map<BoneName, THREE.Vector3[]>();
  for (const [style, g] of Object.entries(GRIP_OF_STYLE)) {
    if (g !== grip) continue;
    for (const gr of boneGrains(style, 0, false)) {
      const n = INFANTRY_BONES[gr.bone].name as BoneName;
      (by.get(n) ?? by.set(n, []).get(n)!).push(new THREE.Vector3(...gr.p).sub(REST_AT[n]));
    }
  }
  out = [...by].map(([n, pts]) => {
    const keep = new Set<THREE.Vector3>();
    for (const d of DIRS) {
      let best = pts[0], bd = -Infinity;
      for (const p of pts) { const v = p.dot(d); if (v > bd) { bd = v; best = p; } }
      keep.add(best);
    }
    return [n, [...keep]];
  });
  gripGrainCache.set(grip, out);
  return out;
}

/** where a sinking grain is fixed from: the hips (the trunk, the thighs, a free left arm), a foot target, or a hold */
type Part = 'hips' | 'footR' | 'footL' | 'main' | 'off';
function partOf(b: BoneName, p: Pose): Part {
  if (b === 'shinR' || b === 'footR') return 'footR';
  if (b === 'shinL' || b === 'footL') return 'footL';
  if (b === 'forearmR' || b === 'handR' || b === 'weaponR' || b === 'arrowNock') return 'main';
  if (b === 'forearmL' || b === 'handL' || b === 'weaponL') return p.off ? 'off' : p.offOnMain && p.offOnMain.w > 0.5 ? 'main' : 'hips';
  return 'hips';
}

/** the bottom of the lowest grain of each part (m; a grain's centre less half a grain) */
function lows(grip: Grip, p: Pose, pos: Record<BoneName, THREE.Vector3>, rot: Record<BoneName, THREE.Quaternion>): Record<Part, number> {
  const low: Record<Part, number> = { hips: Infinity, footR: Infinity, footL: Infinity, main: Infinity, off: Infinity };
  const w = new THREE.Vector3();
  for (const [b, pts] of gripGrains(grip)) {
    // a stowed item is not drawn (its bones are scaled to 0)
    if (p.stow && (b === 'weaponR' || b === 'weaponL' || b === 'arrowNock')) continue;
    const k = partOf(b, p);
    for (const g of pts) {
      const y = w.copy(g).applyQuaternion(rot[b]).add(pos[b]).y - G / 2;
      if (y < low[k]) low[k] = y;
    }
  }
  return low;
}

/** the lowest grain bottom of a solved pose over every style of the grip (tests) */
export function lowestGrain(grip: Grip, p: Pose): number {
  const { pos, rot } = fk(p, grip);
  return Math.min(...Object.values(lows(grip, p, pos, rot)));
}

// ------------------------------------------------------------------ raising parts of a pose

/** a raise of each part: hips and feet in model y, the holds in the chest frame */
export interface Lift { hips: number; footR: number; footL: number; main: V3; off: V3 }
export const noLift = (): Lift => ({ hips: 0, footR: 0, footL: 0, main: [0, 0, 0], off: [0, 0, 0] });

const addV = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export function applyLift(p: Pose, l: Lift): Pose {
  const hold = (h: Hold, d: V3): Hold => ({ ...h, p: addV(h.p, d) });
  return {
    ...p,
    hipsPos: [p.hipsPos[0], p.hipsPos[1] + l.hips, p.hipsPos[2]],
    footR: { ...p.footR, p: [p.footR.p[0], p.footR.p[1] + l.footR, p.footR.p[2]] },
    footL: { ...p.footL, p: [p.footL.p[0], p.footL.p[1] + l.footL, p.footL.p[2]] },
    main: hold(p.main, l.main),
    off: p.off ? hold(p.off, l.off) : null,
  };
}

/** model-space vector -> the chest frame of pose p (hold coordinates) */
function toChest(p: Pose, v: THREE.Vector3): V3 {
  return v.clone().applyQuaternion(chestFrame(p).chestQ.invert()).toArray() as V3;
}

/** clear of the ground by this much (m), the margin for the blend between baked keys */
const GROUND_MARGIN = 0.004;

/** the raises that bring every grain of pose p above the ground: the hips first, then the feet and holds */
export function groundLift(p: Pose, grip: Grip): Lift {
  const out = noLift();
  let q = p;
  for (let it = 0; it < 8; it++) {
    const { pos, rot } = fk(q, grip), low = lows(grip, q, pos, rot);
    const step = noLift();
    let any = false;
    if (low.hips < GROUND_MARGIN - 1e-4) {
      step.hips = GROUND_MARGIN - low.hips;
      any = true;
    } else {
      // a sinking leg is lifted whole, the hips with the foot, so the knee bends no deeper (D2: the
      // guardian's knee seam opens past ~95°); the other leg straightens a little
      for (const k of ['footR', 'footL'] as const)
        if (low[k] < GROUND_MARGIN - 1e-4) { step[k] = GROUND_MARGIN - low[k]; step.hips = Math.max(step.hips, step[k]); any = true; }
      // the hands next (the hips raise above lifts them too)
      if (!any)
        for (const k of ['main', 'off'] as const)
          if (low[k] < GROUND_MARGIN - 1e-4) { step[k] = toChest(q, new THREE.Vector3(0, GROUND_MARGIN - low[k], 0)); any = true; }
    }
    if (!any) break;
    q = applyLift(q, step);
    out.hips += step.hips; out.footR += step.footR; out.footL += step.footL;
    out.main = addV(out.main, step.main); out.off = addV(out.off, step.off);
  }
  return out;
}

// ------------------------------------------------------------------ smoothing a sampled offset over time

/** 240 Hz samples of a vector; hold the biggest over ±40 ms, then blur (σ 20 ms); a loop wraps round */
export function smoothSamples(raw: V3[], loop: boolean): V3[] {
  const DT = 1 / 240, n = raw.length, W = Math.round(0.04 / DT), S = 0.02 / DT, R = Math.ceil(S * 3);
  // a loop's last sample is its first
  const at = (j: number) => (loop ? raw[(((j % (n - 1)) + (n - 1)) % (n - 1))] : raw[Math.min(n - 1, Math.max(0, j))]);
  const len = (v: V3) => Math.hypot(v[0], v[1], v[2]);
  const dil = raw.map((_, i) => {
    let best: V3 = [0, 0, 0];
    for (let j = i - W; j <= i + W; j++) if (len(at(j)) > len(best)) best = at(j);
    return best;
  });
  const dAt = (j: number) => (loop ? dil[(((j % (n - 1)) + (n - 1)) % (n - 1))] : dil[Math.min(n - 1, Math.max(0, j))]);
  return dil.map((_, i) => {
    const acc: V3 = [0, 0, 0];
    let wsum = 0;
    for (let j = i - R; j <= i + R; j++) {
      const w = Math.exp(-(((j - i) / S) ** 2) / 2), v = dAt(j);
      acc[0] += v[0] * w; acc[1] += v[1] * w; acc[2] += v[2] * w;
      wsum += w;
    }
    return [acc[0] / wsum, acc[1] / wsum, acc[2] / wsum];
  });
}
/**
 * A one-shot clip's first and last frames keep their own (unsmoothed) values, the correction fading out
 * over 60 ms: the clips that meet there (down → lie → getup) then meet on the same pose.
 */
export function anchorEnds(raw: V3[], sm: V3[], loop: boolean): V3[] {
  if (loop) return sm;
  const n = sm.length, F = Math.round(0.06 * 240);
  const d0 = raw[0].map((v, c) => v - sm[0][c]), d1 = raw[n - 1].map((v, c) => v - sm[n - 1][c]);
  return sm.map((v, i) => {
    const w0 = Math.max(0, 1 - i / F), w1 = Math.max(0, 1 - (n - 1 - i) / F);
    return v.map((x, c) => x + d0[c] * w0 * w0 * (3 - 2 * w0) + d1[c] * w1 * w1 * (3 - 2 * w1)) as V3;
  });
}

/** linear lookup of 240 Hz samples at t */
export function sampleAt(arr: V3[], t: number): V3 {
  const DT = 1 / 240, n = arr.length, x = Math.min(n - 1, Math.max(0, t / DT)), i = Math.min(n - 2, Math.floor(x)), k = x - i;
  return [0, 1, 2].map((c) => arr[i][c] + (arr[i + 1][c] - arr[i][c]) * k) as V3;
}

/** the clip timing the passes need */
export interface Span { duration: number; fps: number; loop: boolean }

/** pose(t) with the time-smoothed ground lifts added */
export function settleGround(pose: (t: number) => Pose, grip: Grip, span: Span): (t: number) => Pose {
  const n = Math.ceil(span.duration * 240) + 1;
  const raw = Array.from({ length: n }, (_, i) => groundLift(pose(Math.min(span.duration, i / 240)), grip));
  const ch = (f: (l: Lift) => V3) => anchorEnds(raw.map(f), smoothSamples(raw.map(f), span.loop), span.loop);
  const hf = ch((l) => [l.hips, l.footR, l.footL]), m = ch((l) => l.main), o = ch((l) => l.off);
  return (t) => {
    const a = sampleAt(hf, t);
    return applyLift(pose(t), { hips: a[0], footR: a[1], footL: a[2], main: sampleAt(m, t), off: sampleAt(o, t) });
  };
}

// ------------------------------------------------------------------ the keys as the baked clip plays them

const BONES = INFANTRY_BONES.map((b) => b.name as BoneName);

/** a baked key: bone-local rotations (hemisphere-continuous with the key before) and the hips position */
interface Key { q: Record<BoneName, THREE.Quaternion>; hipsP: THREE.Vector3 }
function solveKeys(poses: Pose[], grip: Grip): Key[] {
  const keys: Key[] = [];
  for (const p of poses) {
    const s = solvePose(p, grip), prev = keys[keys.length - 1];
    if (prev) for (const b of BONES) if (s.q[b].dot(prev.q[b]) < 0) s.q[b].set(-s.q[b].x, -s.q[b].y, -s.q[b].z, -s.q[b].w);
    keys.push({ q: s.q, hipsP: s.hipsP });
  }
  return keys;
}
function between(a: Key, b: Key, k: number) {
  const q = {} as Record<BoneName, THREE.Quaternion>;
  for (const n of BONES) q[n] = a.q[n].clone().slerp(b.q[n], k);
  return fkLocal(q, a.hipsP.clone().lerp(b.hipsP, k));
}

/** weapon hull points inside the head, hips or thigh volumes deeper than this (m) count as a contact */
export const CONTACT_TOL = 0.001;

/**
 * What is wrong with a played pose: each held item's deepest contact (its push out, model space) and
 * each part's lowest grain.
 */
function faults(grip: Grip, p: Pose, pos: Record<BoneName, THREE.Vector3>, rot: Record<BoneName, THREE.Quaternion>) {
  const vols = bodyVols((b) => pos[b], (b) => rot[b]);
  const push: Record<'main' | 'off', THREE.Vector3 | null> = { main: null, off: null };
  const deep = { main: -CONTACT_TOL, off: -CONTACT_TOL };
  for (const f of weaponFrames(grip)) {
    const side = f.bone === 'weaponR' ? 'main' : 'off';
    for (const h of f.hull) {
      const w = new THREE.Vector3(...h).applyQuaternion(rot[f.bone]).add(pos[f.bone]);
      for (const v of vols) {
        const g = volGap(w, v);
        if (g < deep[side]) {
          const a = new THREE.Vector3(...v.a), ab = new THREE.Vector3(...v.b).sub(a);
          const k = THREE.MathUtils.clamp(w.clone().sub(a).dot(ab) / ab.lengthSq(), 0, 1);
          deep[side] = g;
          push[side] = w.clone().sub(a.addScaledVector(ab, k)).normalize().multiplyScalar(-g + 0.006);
        }
      }
    }
  }
  return { push, low: lows(grip, p, pos, rot) };
}

/**
 * Nudges the keys of pose (sampled at the bake's key times) until the clip as baked (a slerp per bone
 * between keys) is clean at 240 Hz: no item in the body, nothing below the ground. Returns the pose
 * with the per-key nudges blended linearly between keys (exact at the key times, which are all the bake reads).
 */
export function fixKeys(pose: (t: number) => Pose, grip: Grip, span: Span): (t: number) => Pose {
  const n = keyCount(span.duration, span.fps), T = (i: number) => (i / (n - 1)) * span.duration;
  const base = Array.from({ length: n }, (_, i) => pose(T(i)));
  const nudge = base.map(noLift);
  const sub = Math.max(2, Math.round(240 / span.fps));
  for (let it = 0; it < 24; it++) {
    const poses = base.map((p, i) => applyLift(p, nudge[i]));
    const keys = solveKeys(poses, grip);
    // per key: the biggest push out of the body per hold (chest frame), the biggest raise per part (model y)
    const add = new Map<number, { l: Lift; up: Record<'main' | 'off', number> }>();
    const bump = (i: number, f: (a: { l: Lift; up: Record<'main' | 'off', number> }) => void) => {
      // a loop's first and last keys are one frame
      for (const j of span.loop && (i === 0 || i === n - 1) ? [0, n - 1] : [i]) {
        const a = add.get(j) ?? { l: noLift(), up: { main: 0, off: 0 } };
        f(a);
        add.set(j, a);
      }
    };
    // each key itself, then the blend to the next key
    for (let i = 0; i < n; i++)
      for (let s = 0; s < (i + 1 < n ? sub : 1); s++) {
        const k = s / sub, { pos, rot } = s ? between(keys[i], keys[i + 1], k) : fkLocal(keys[i].q, keys[i].hipsP);
        // the nearer key decides which hold a sinking forearm belongs to
        const { push, low } = faults(grip, poses[k < 0.5 ? i : i + 1], pos, rot);
        for (const j of s ? [i, i + 1] : [i]) {
          for (const side of ['main', 'off'] as const) {
            const d = push[side];
            if (!d || (side === 'off' && !poses[j].off)) continue;
            const c = toChest(poses[j], d);
            bump(j, (a) => { if (Math.hypot(...c) > Math.hypot(...a.l[side])) a.l[side] = c; });
          }
          if (low.hips < 0) bump(j, (a) => { a.l.hips = Math.max(a.l.hips, -low.hips + 0.002); });
          for (const f of ['footR', 'footL'] as const)
            if (low[f] < 0) bump(j, (a) => { a.l[f] = Math.max(a.l[f], -low[f] + 0.002); a.l.hips = Math.max(a.l.hips, a.l[f]); });
          for (const side of ['main', 'off'] as const)
            if (low[side] < 0 && (side === 'main' || poses[j].off)) bump(j, (a) => { a.up[side] = Math.max(a.up[side], -low[side] + 0.002); });
        }
      }
    if (!add.size) break;
    for (const [i, { l, up }] of add) {
      const m = nudge[i];
      m.hips += l.hips; m.footR += l.footR; m.footL += l.footL;
      m.main = addV(addV(m.main, l.main), toChest(poses[i], new THREE.Vector3(0, up.main, 0)));
      m.off = addV(addV(m.off, l.off), toChest(poses[i], new THREE.Vector3(0, up.off, 0)));
    }
  }
  return (t) => {
    const x = Math.min(n - 1, Math.max(0, (t / span.duration) * (n - 1))), i = Math.min(n - 2, Math.floor(x)), k = x - i;
    const a = nudge[i], b = nudge[i + 1];
    const l: Lift = {
      hips: a.hips + (b.hips - a.hips) * k, footR: a.footR + (b.footR - a.footR) * k, footL: a.footL + (b.footL - a.footL) * k,
      main: addV(a.main, addV(b.main, a.main, -1), k), off: addV(a.off, addV(b.off, a.off, -1), k),
    };
    return applyLift(pose(t), l);
  };
}
