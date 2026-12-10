// Summons as voxel models (design §5.5), painted like the characters (voxchars.ts): grains of
// CHAR_PAINT_GRAIN in the artist frame (y up, the soles at y = 0, facing +z, the right hand at -x),
// meshed at VOX.charGrain and coarsened 2×2×2 for far actors. Each summon fills the CharModel
// parts the Rig already poses (torso, main arm, off arm) and adds its own:
//   cavalier     a knight seated on a see-through, pale ghost horse (the horse body and its four
//                legs are `translucent`); a lance with a pennon in the main hand, a kite shield.
//                Team colour: the pennon, the caparison over the horse's flanks, the shield.
//   siege_beast  a four-legged rock beast with glowing seams; a cannon turret on its back (the
//                cannon is the main arm, the head the off arm). Team colour: the cloth over its
//                back, the turret band, the cannon band, the turret pennant.
//   war_spirit   a hooded spirit in a long tattered robe that floats (`hover`), a scythe in the
//                main hand, dark motes circling it. Team colour: the robe's edges.
// Heights match the summon's hit height (tuning summon_hit).
import * as THREE from 'three/webgpu';
import { VOX } from './voxlook';
import {
  ARM_X, CHAR_PAINT_GRAIN, Canvas, type CharModel, HAND_Y, type Pal, SHOULDER_Y, type V3,
  centre, emblemMask, hash, inRR, paintArm, paintHead, palette, sweep, toRig, tube, vary,
} from './voxchars';

const G = CHAR_PAINT_GRAIN;

/** a painted part with its pivot (artist coordinates, grain-centre units; the origin when omitted) */
interface Leg {
  cv: Canvas;
  pivot: V3;
  translucent?: boolean;
}
interface SummonPaint {
  torso: Canvas;
  arm: Canvas;
  off: Canvas;
  armPivot: V3;
  offPivot: V3;
  ghost?: Canvas;
  legs?: Leg[];
  hover?: number;
  motes?: { colour: string; count: number; radius: number };
}

/** copies every grain of `src` into `dst`, moved up by dy */
function stamp(dst: Canvas, src: Canvas, dy: number): void {
  for (const [k, c] of src.grains()) {
    const [x, y, z] = k.split(',').map(Number);
    dst.set(x, y + dy, z, c);
  }
}

/** a hash per cell of n grains: colours that change per cell, not per grain, so the mesher merges runs */
const cell = (x: number, y: number, z: number, n: number) => hash(Math.floor(x / n), Math.floor(y / n), Math.floor(z / n));

/** the outermost filled grain along x on one side (side +1: +x), or null */
function outerX(cv: Canvas, side: 1 | -1, y: number, z: number, from: number): number | null {
  for (let x = side * from; side > 0 ? x >= 0 : x <= 0; x -= side) if (cv.get(x, y, z)) return x;
  return null;
}

/** the team emblem (emblemMask) at twice its size on both flanks, where `on` says the grain is the cloth */
function flankEmblem(cv: Canvas, team: number, top: number, z0: number, from: number, on: (c: number) => boolean, c: number): void {
  const m = emblemMask(team);
  for (const side of [1, -1] as const)
    for (let r = 0; r < m.length; r++)
      for (let k = 0; k < m[r].length; k++) {
        if (m[r][k] !== '#') continue;
        for (let a = 0; a < 2; a++)
          for (let b = 0; b < 2; b++) {
            // the point of the pennant faces forward on both flanks
            const y = top - r * 2 - a, z = z0 + (7 - k) * 2 + b;
            const x = outerX(cv, side, y, z, from);
            if (x !== null && on(cv.get(x, y, z))) cv.set(x, y, z, c);
          }
      }
}

// ------------------------------------------------------------------ cavalier

/** the rider sits this many grains above where a standing figure has the same parts */
const RIDER_DY = 32;
const GHOST = 0xcdefff, GHOST_D = 0xa0d2ee, GHOST_L = 0xf2fcff, GHOST_HOOF = 0x6aa6d2, GHOST_EYE = 0x30f0ff;
const ghostCell = (x: number, y: number, z: number, n: number) => {
  const h = cell(x, y, z, n);
  return h < 0.22 ? GHOST_D : h > 0.86 ? GHOST_L : GHOST;
};

function paintCavalier(P: Pal, team: number, far: boolean): SummonPaint {
  const ghostC = (x: number, y: number, z: number) => ghostCell(x, y, z, far ? 12 : 4);
  // ---- the ghost horse (see-through)
  const ghost = new Canvas(-16, 16, 28, 100, -72, 82);
  ghost.ell(0, 52, -2, 11.5, 12.5, 36, ghostC); // barrel
  ghost.ell(0, 55, 24, 10.5, 13, 15, ghostC); // chest
  ghost.ell(0, 56, -30, 12, 12.5, 15, ghostC); // rump
  tube(ghost, [[0, 60, 30], [0, 74, 40], [0, 84, 48]], (u) => 8.5 - u * 3, (_u, x, y, z) => ghostC(x, y, z)); // neck
  tube(ghost, [[0, 86, 50], [0, 80, 58], [0, 73, 66]], (u) => 5.8 - u * 1.4, (_u, x, y, z) => ghostC(x, y, z)); // head
  for (const s of [-1, 1]) {
    ghost.box(Math.min(s * 2, s * 4), Math.max(s * 2, s * 4), 89, 94, 47, 49, GHOST_L); // ears
    ghost.box(Math.min(s * 5, s * 6), Math.max(s * 5, s * 6), 81, 83, 55, 57, GHOST_EYE); // glowing eyes
  }
  // mane: wisps standing off the neck and blowing back
  for (let k = 0; k <= 44; k++) {
    const f = k / 44, y0 = 66 + f * 26, z0 = 27 + f * 21;
    const h = 3 + Math.floor(hash(k, 1, 2) * 7);
    for (let j = 0; j < h; j++) ghost.box(-1, 1, Math.round(y0 + j * 0.8), Math.round(y0 + j * 0.8), Math.round(z0 - j * 0.9), Math.round(z0 - j * 0.9), j > h - 3 ? GHOST_L : GHOST);
  }
  // tail: a long wisp
  tube(ghost, [[0, 62, -42], [0, 55, -54], [0, 44, -62], [0, 34, -64]], (u) => 3.8 - u * 2.2, (u) => (u > 0.6 ? GHOST_L : GHOST));
  const legs: Leg[] = [];
  // front left, front right, back left, back right (left = +x in the painting frame)
  for (const [x, z, front] of [[7, 24, true], [-7, 24, true], [7, -30, false], [-7, -30, false]] as [number, number, boolean][]) {
    const cv = new Canvas(x - 8, x + 8, 0, 60, z - 12, z + 12);
    const pts: V3[] = front ? [[x, 52, z], [x, 27, z + 1], [x, 8, z - 1]] : [[x, 52, z], [x, 31, z - 4], [x, 15, z + 1], [x, 8, z]];
    tube(cv, pts, (u) => 4.8 - u * 2.3, (_u, xx, y, zz) => ghostC(xx, y, zz));
    cv.fill(x - 4, x + 4, 0, 6, z - 5, z + 4, (xx, _y, zz) => (inRR(xx, zz, 3.2, 3.6, 1.5, x, z) ? GHOST_HOOF : null));
    legs.push({ cv, pivot: [x, 47, z], translucent: true });
  }

  // ---- the tack and the rider (opaque); never on a grain of the horse
  const torso = new Canvas(-24, 24, 28, 118, -44, 70);
  const free = (x: number, y: number, z: number) => !ghost.get(x, y, z);
  // caparison in the team colour over the flanks, a gold edge and a dagged hem
  torso.fill(-15, 15, 36, 68, -26, 22, (x, y, z) => {
    if (!free(x, y, z)) return null;
    const p = centre(x, y, z);
    const dx = p[0] / 13.4, dy = (p[1] - 52) / 14.2, dz = (p[2] + 2) / 37.8;
    if (dx * dx + dy * dy + dz * dz > 1 || z < -25 || z > 21) return null;
    const hem = 41 + ((Math.floor((z + 40) / 4) & 1) === 0 ? 2 : 0);
    if (y < hem) return null;
    if (y < hem + 2 || z <= -24 || z >= 20) return P.gold;
    return P.cloth;
  });
  flankEmblem(torso, team, 59, -10, 15, (c) => c === P.cloth, P.white);
  // saddle: seat, pommel and cantle
  torso.fill(-9, 9, 62, 66, -13, 13, (x, y, z) => (free(x, y, z) && inRR(x, z, 9, 12.5, 4) ? (y === 66 ? P.trim : P.leather) : null));
  torso.box(-4, 4, 66, 70, 11, 13, P.leather);
  torso.box(-6, 6, 66, 72, -14, -12, P.leather);
  torso.box(-1, 1, 71, 72, 12, 12, P.gold);
  // breast strap round the chest, a gold boss in front
  torso.fill(-13, 13, 54, 57, 24, 42, (x, y, z) => {
    if (!free(x, y, z)) return null;
    const p = centre(x, y, z);
    const dx = p[0] / 12, dy = (p[1] - 55) / 14.5, dz = (p[2] - 24) / 16.5;
    return dx * dx + dy * dy + dz * dz <= 1 && p[2] > 30 ? P.leather : null;
  });
  torso.box(-2, 2, 53, 58, 39, 40, P.gold);
  // bridle: a band behind the ears, a noseband, cheek straps; the reins to the off hand
  torso.fill(-8, 8, 78, 94, 45, 46, (x, y, z) => (free(x, y, z) && Math.hypot(x, y + 0.5 - 86) <= 7.6 ? P.leather : null));
  torso.fill(-7, 7, 67, 81, 62, 63, (x, y, z) => (free(x, y, z) && Math.hypot(x, y + 0.5 - 74.5) <= 6.6 ? P.leather : null));
  for (const s of [-1, 1]) {
    for (let t = 0; t <= 1; t += 0.05) torso.set(s * 6, Math.round(86 - t * 12), Math.round(47 + t * 14), P.leather);
    for (let t = 0; t <= 1; t += 0.02) torso.set(Math.round(s * 6 + (13 - s * 6) * t), Math.round(74 - t * 5), Math.round(63 - t * 60), P.trim);
    torso.box(s * 6, s * 6, 73, 75, 63, 64, P.steelL); // bit rings
  }
  // the rider's legs astride: steel greaves, sabatons in the stirrups
  for (const s of [-1, 1]) {
    tube(torso, [[s * 12, 65, 2], [s * 16.5, 55, 9], [s * 16.5, 41, 3]], () => 3.3, (u, x, y, z) => (u > 0.45 && u < 0.55 ? P.steelD : vary(P.steel, x, y, z)));
    torso.fill(Math.min(s * 14, s * 19), Math.max(s * 14, s * 19), 34, 39, 0, 9, (x, y, z) => (y === 34 ? P.sole : P.steelD));
    torso.box(Math.min(s * 14, s * 19), Math.max(s * 14, s * 19), 32, 33, 2, 6, P.iron);
  }
  // the rider, painted standing and moved up into the saddle
  const r = new Canvas(-21, 21, 30, 86, -14, 12);
  r.fill(-12, 12, 32, 44, -10, 9, (x, y, z) => (inRR(x, z, 10.5, 7.6, 3) ? vary(P.chain, x, y, z, 0.78, 0.4) : null));
  r.fill(-11, 11, 45, 60, -9, 8, (x, y, z) => (inRR(x, z, 10.4, 7.6, 3) ? vary(P.steel, x, y, z) : null));
  r.fill(-11, 11, 45, 47, -9, 8, (x, y, z) => (inRR(x, z, 10.9, 8.1, 3) ? P.leather : null));
  for (const z of [9, -10]) r.fill(-7, 7, 32, 60, z, z, (x, y) => (x === -7 || x === 7 || y === 32 ? P.gold : P.cloth));
  for (const [x0, z, dir] of [[-3, 9, 1], [3, -10, -1]] as [number, number, 1 | -1][]) {
    const m = emblemMask(team);
    for (let rr = 0; rr < m.length; rr++) for (let k = 0; k < 8; k++) if (m[rr][k] === '#') r.set(x0 + k * dir, 57 - rr, z, P.white);
  }
  for (const s of [-1, 1]) r.ell(s * 13, 59, 0.5, 6.2, 4.8, 6.4, (x, y, z) => (y <= 56 ? P.cloth : vary(P.steelL, x, y, z, 0.9)));
  paintHead(r, P, true);
  // an open helm, a nasal guard and a crest plume in the team colour
  r.fill(-10, 10, 62, 83, -10, 9, (x, y, z) => {
    if (r.get(x, y, z) && !(y >= 75 || z <= -4)) return null;
    if (!inRR(x, z, 9.2, 9, 4) || y > 81) return null;
    if (z >= 4 && y >= 63 && y <= 73 && Math.abs(x) <= 6) return null;
    if (y < 64 && z > -6) return null;
    return y <= 65 || (y === 74 && z >= 4) ? P.steelD : vary(P.steel, x, y, z);
  });
  r.fill(-9, 9, 81, 83, -9, 8, (x, y, z) => (inRR(x, z, 8 - (y - 81) * 1.7, 7.8 - (y - 81) * 1.7, 3) ? P.steel : null));
  r.box(0, 0, 66, 73, 8, 8, P.steelD);
  r.fill(-1, 1, 82, 85, -13, 6, (x, y, z) => {
    const top = 85.5 - Math.abs(z + 3) * 0.32;
    if (y > top) return null;
    return y >= top - 1 ? P.white : P.cloth;
  });
  stamp(torso, r, RIDER_DY);

  // ---- main arm: a long lance held level, a vamplate, a pennon near the point
  const a = new Canvas(-22, -6, 0, 70, -26, 118);
  paintArm(a, -1, (x, y, z) => (y < HAND_Y + 9 ? vary(P.steel, x, y, z) : vary(P.chain, x, y, z, 0.78, 0.4)), P.steelD);
  const h0: V3 = [-ARM_X, HAND_Y, 0];
  const dl = Math.hypot(0.26, 0.966);
  const d: V3 = [0, -0.26 / dl, 0.966 / dl];
  a.weapon = true;
  sweep(a, h0, d, -22, 112, (t) => {
    if (t < -20) return [P.gold, 1, 1, 0];
    if (t >= -4 && t <= 4) return [P.leather, 1, 1, 0];
    if (t > 4 && t <= 10) return [P.steelL, 1 + (t - 4) * 0.5, 1 + (t - 4) * 0.5, 0]; // vamplate
    if (t > 100) return [t > 108 ? P.steelL : P.steel, t > 106 ? 0 : 0.5, t > 106 ? 0 : 0.5, 0];
    return [vary(P.wood, 0, Math.round(t), 0, 0.85, 0.3), t > 60 ? 0.5 : 1, t > 60 ? 0.5 : 1, 0];
  });
  // the pennon hangs from the shaft, two grains thick: A a long point, B a swallowtail
  for (let t = 74; t <= 98; t += 0.5) {
    const y0 = Math.round(h0[1] + t * d[1]), z0 = Math.round(h0[2] + t * d[2]);
    const f = (t - 74) / 24;
    const n = team === 0 ? Math.max(1, Math.round(13 * (1 - f))) : 13;
    for (let j = 1; j <= n; j++) {
      if (team !== 0 && f > 0.62 && j > 4 && j < 10) continue;
      a.box(-ARM_X - 1, -ARM_X, y0 - j, y0 - j, z0, z0, j === 1 ? P.gold : P.cloth);
    }
  }
  a.weapon = false;
  // ---- off arm: a kite shield in the team colour with a white chevron
  const o = new Canvas(4, 34, 14, 66, -8, 14);
  paintArm(o, 1, (x, y, z) => (y < HAND_Y + 9 ? vary(P.steel, x, y, z) : vary(P.chain, x, y, z, 0.78, 0.4)), P.steelD);
  const sx0 = 11, sx1 = 31, sy0 = 22, sy1 = 58, sz = 10;
  o.box(ARM_X - 1, ARM_X + 1, HAND_Y - 2, HAND_Y + 3, 3, sz - 1, P.leather);
  o.fill(sx0, sx1, sy0, sy1, sz, sz + 1, (x, y, z) => {
    const cx = (sx0 + sx1) / 2, cy = (sy0 + sy1 + 1) / 2;
    const u = (x - cx) / ((sx1 - sx0 + 1) / 2), v = (y + 0.5 - cy) / ((sy1 - sy0 + 1) / 2);
    const w = v > -0.2 ? 1 : Math.sqrt(Math.max(0, 1 - ((v + 0.2) / 0.8) ** 2)) * 0.9 + 0.1 * (v + 1);
    if (Math.abs(u) > w) return null;
    if (z === sz) return P.clothD;
    if (Math.abs(u) > w - 0.13 || v > 0.88) return P.gold;
    if (Math.abs(v - 0.1 - Math.abs(u) * 0.75) < 0.13) return P.white;
    return P.cloth;
  });
  const arm = new Canvas(-22, -6, RIDER_DY, 70 + RIDER_DY, -26, 118);
  stamp(arm, a, RIDER_DY);
  for (const k of a.weaponKeys) {
    const [x, y, z] = k.split(',').map(Number);
    arm.weaponKeys.add(`${x},${y + RIDER_DY},${z}`);
  }
  const off = new Canvas(4, 34, 14 + RIDER_DY, 66 + RIDER_DY, -8, 14);
  stamp(off, o, RIDER_DY);
  return {
    torso, arm, off, ghost, legs,
    armPivot: [-ARM_X, SHOULDER_Y + 0.5 + RIDER_DY, 0],
    offPivot: [ARM_X, SHOULDER_Y + 0.5 + RIDER_DY, 0],
  };
}

// ------------------------------------------------------------------ siege beast

const ROCK = [0x8a8478, 0x7a7468, 0x968e80, 0x6e685e];
const MOSS = 0x6b8a3e, MOSS_D = 0x56722f;
const SEAM = 0xff8a2a, SEAM_HOT = 0xffd060;
const BONE = 0xe6dcc2, BONE_D = 0xb8ab8c;
const IRON = 0x3c3c46, IRON_L = 0x62626e, BRONZE = 0xb08442;
const BEAST_EYE = 0xffc040;
/** the rock is laid in courses of this many grains: every course is an upright slab, so the mesher merges its sides */
const COURSE = 6;

/**
 * Rock plates (a colour per course and cell) with a few glowing seams along the course joints.
 * `big`: plates six times the size (the far model: fewer colour changes, so far fewer quads).
 */
function rockAt(x: number, y: number, z: number, big = false): number {
  const n = big ? 6 : 1;
  const cy = Math.floor(y / (COURSE * n)), sx = x + (cy & 1) * 4 * n;
  const cx = Math.floor(sx / (10 * n)), cz = Math.floor(z / (11 * n));
  if (!big && y % COURSE === 0 && hash(cx, cy, cz + 91) < 0.1) return SEAM;
  return ROCK[Math.floor(hash(cx, cy, cz) * ROCK.length)];
}

/**
 * A boulder of stacked slabs: from y0 (a whole course) upward, one rounded-rectangle slab per course,
 * course k spanning z0..z1 and half width hw, given by tiers[k] = [z0, z1, hw]. Centred on x = cx.
 */
function slabs(cv: Canvas, y0: number, tiers: [number, number, number][], colour: (x: number, y: number, z: number) => number, cx = 0): void {
  tiers.forEach(([z0, z1, hw], k) => {
    const hd = (z1 - z0 + 1) / 2, cz = (z0 + z1 + 1) / 2;
    const r = Math.min(hw, hd, 12);
    cv.fill(cx - hw, cx + hw, y0 + k * COURSE, y0 + k * COURSE + COURSE - 1, z0, z1, (x, y, z) => (inRR(x, z, hw, hd, r, cx, cz) ? colour(x, y, z) : null));
  });
}

/** moss on the top faces of `cv` higher than y0 (cells of moss on the rock) */
function moss(cv: Canvas, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
  for (let z = z0; z <= z1; z++)
    for (let x = x0; x <= x1; x++)
      for (let y = y1; y >= y0; y--) {
        const c = cv.get(x, y, z);
        if (!c) continue;
        if (ROCK.includes(c) && cell(x, 0, z, 8) < 0.5) cv.set(x, y, z, cell(x + 4, 0, z + 4, 8) < 0.35 ? MOSS_D : MOSS);
        break;
      }
}

function paintSiegeBeast(P: Pal, team: number, far: boolean): SummonPaint {
  const torso = new Canvas(-46, 46, 28, 146, -96, 70);
  const rock = (x: number, y: number, z: number) => rockAt(x, y, z, far);
  // the body, course by course from a low belly up: barrel-round, high at the shoulders, a hump in front of the turret
  slabs(torso, 34, [
    [-48, 38, 22], [-60, 50, 31], [-67, 57, 36], [-71, 61, 39], [-72, 63, 40], [-71, 63, 40],
    [-68, 62, 39], [-63, 60, 37], [-56, 58, 34], [-46, 56, 30], [-32, 54, 25], [2, 50, 19],
  ], rock);
  // neck down to the head
  slabs(torso, 52, [[44, 66, 19], [44, 70, 22], [44, 70, 22], [44, 68, 21], [44, 62, 18]], rock);
  // shoulder and hip plates over the leg tops
  for (const s of [-1, 1]) {
    slabs(torso, 52, [[22, 46, 8], [20, 48, 10], [22, 46, 9]], rock, s * 35);
    slabs(torso, 52, [[-58, -34, 7], [-60, -32, 9], [-58, -34, 8]], rock, s * 34);
  }
  // tail with a bone spike
  tube(torso, [[0, 74, -70], [0, 64, -80], [0, 52, -86]], (u) => 8 - u * 4, (_u, x, y, z) => rock(x, y, z));
  tube(torso, [[0, 52, -86], [0, 47, -93]], (u) => 3 - u * 2.5, () => BONE);
  if (!far) moss(torso, -46, 46, 84, 146, -96, 70);
  // a ridge of bone spikes down the spine behind the turret
  for (let k = 0; k < 4; k++) {
    const z0 = -38 - k * 8;
    let yb = 140;
    while (yb > 50 && !torso.get(0, yb, z0)) yb--;
    const hgt = 16 - k * 2;
    for (let j = 0; j <= hgt; j++) {
      const rr = 5 * (1 - j / (hgt + 1));
      torso.fill(-5, 5, yb + j, yb + j, z0 - 5, z0 + 5, (x, _y, z) => (Math.hypot(x, z + 0.5 - z0 - 0.5) <= rr ? (j > hgt - 3 ? BONE : BONE_D) : null));
    }
  }
  // the cloth over the back in the team colour (the outer rock grains recoloured: no extra faces), a gold
  // dagged hem, the emblem on both flanks
  const open = (x: number, y: number, z: number) => !torso.get(x, y, z);
  torso.fill(-42, 42, 70, 104, -36, 20, (x, y, z) => {
    if (!ROCK.includes(torso.get(x, y, z)) && torso.get(x, y, z) !== SEAM && torso.get(x, y, z) !== MOSS && torso.get(x, y, z) !== MOSS_D) return null;
    if (!(open(x + 1, y, z) || open(x - 1, y, z) || open(x, y + 1, z) || open(x, y, z + 1) || open(x, y, z - 1))) return null;
    const hem = 72 + ((Math.floor((z + 40) / 5) & 1) === 0 ? 3 : 0);
    if (y < hem) return null;
    return y < hem + 2 || z <= -35 || z >= 19 ? P.gold : P.cloth;
  });
  flankEmblem(torso, team, 93, -24, 42, (c) => c === P.cloth, P.white);
  // the deck on its back
  const tz = -14;
  torso.fill(-21, 21, 100, 102, tz - 20, tz + 18, (x, y, z) => (Math.abs(x) === 21 || z === tz - 20 || z === tz + 18 ? IRON : y === 102 && x % 5 === 0 ? 0x6a4628 : P.wood));
  // the turret: a banded drum, a team band, merlons round the rim, a pennant at the back
  torso.fill(-18, 18, 103, 128, tz - 18, tz + 18, (x, y, z) => {
    const r = Math.hypot(x, z + 0.5 - tz);
    if (r > 17.5) return null;
    if (y >= 124) {
      if (r < 14.5) return null;
      const a = Math.atan2(z + 0.5 - tz, x);
      return Math.floor(((a + Math.PI) / (2 * Math.PI)) * 12) % 2 === 0 ? IRON_L : null;
    }
    if (y === 103 || y === 104 || y === 121 || y === 122 || y === 123) return IRON;
    if (y >= 110 && y <= 115) return P.cloth;
    return r > 16.5 ? P.wood : 0x5a3c22;
  });
  torso.box(-1, 1, 124, 144, tz - 16, tz - 14, IRON_L);
  for (let i = 0; i < 18; i++) {
    const f = i / 18;
    const n = team === 0 ? Math.max(1, Math.round(11 * (1 - f))) : 11;
    for (let j = 0; j < n; j++) {
      if (team !== 0 && f > 0.6 && j > 2 && j < 8) continue;
      torso.box(0, 0, 143 - j, 143 - j, tz - 17 - i, tz - 17 - i, P.cloth);
    }
  }

  // ---- the head (off arm): a blocky skull with a heavy jaw and brow, glowing eyes and mouth, curving horns
  const head = new Canvas(-36, 36, 44, 118, 50, 100);
  slabs(head, 46, [[64, 92, 15], [62, 96, 18], [60, 97, 20], [60, 95, 20], [60, 97, 22], [62, 88, 16]], rock);
  head.fill(-17, 17, 52, 53, 66, 98, (x, y, z) => (head.get(x, y, z) ? (y === 53 ? SEAM_HOT : SEAM) : null)); // the glowing mouth
  for (let x = -13; x <= 13; x += 4) head.box(x, x + 1, 48, 57, 95, 98, BONE); // teeth
  for (const s of [-1, 1]) {
    head.box(Math.min(s * 8, s * 14), Math.max(s * 8, s * 14), 65, 68, 96, 96, BEAST_EYE);
    head.box(Math.min(s * 10, s * 12), Math.max(s * 10, s * 12), 66, 67, 97, 97, SEAM_HOT);
    tube(head, [[s * 18, 74, 74], [s * 28, 82, 76], [s * 34, 94, 69], [s * 31, 106, 58]], (u) => 6 - u * 4.5, (u) => (Math.floor(u * 9) % 2 === 0 ? BONE : BONE_D));
  }

  // ---- the cannon (main arm), on trunnions at the turret's front
  const cy = 117.5, cpz = tz + 8;
  const gun = new Canvas(-10, 10, 106, 130, tz - 6, 52);
  gun.fill(-9, 9, 108, 128, tz - 4, 51, (x, y, z) => {
    const r = Math.hypot(x, y + 0.5 - cy);
    const zz = z + 0.5;
    if (zz < tz - 2) return r <= 2.5 ? BRONZE : null; // the knob at the breech
    if (zz > 43) return r <= 7.5 && r >= 3 ? BRONZE : r < 3 ? IRON : null; // muzzle ring, the bore dark
    const rad = 6.5 - (zz - tz) * 0.02;
    if (r > rad) return null;
    if (zz > 22 && zz < 27) return P.cloth;
    if (zz < tz + 2 || (zz > 36 && zz < 39)) return BRONZE;
    return IRON;
  });

  // ---- legs: stout stone columns, wide feet, bone claws
  const legs: Leg[] = [];
  for (const [x, z] of [[28, 34], [-28, 34], [27, -46], [-27, -46]]) {
    const cv = new Canvas(x - 16, x + 16, 0, 72, z - 16, z + 16);
    cv.fill(x - 13, x + 13, 9, 66, z - 13, z + 13, (xx, y, zz) => {
      const r = y < 30 ? 11 : 12.5;
      return inRR(xx, zz, r, r, 7, x, z + 0.5) ? rock(xx, y, zz) : null;
    });
    cv.fill(x - 14, x + 14, 0, 8, z - 14, z + 14, (xx, y, zz) => (inRR(xx, zz, 13.5, 13.5, 6, x, z + 0.5) ? (y >= 7 ? ROCK[1] : ROCK[3]) : null));
    for (const dx of [-7, 0, 7]) cv.box(x + dx - 1, x + dx + 1, 0, 4, z + 13, z + 15, BONE);
    legs.push({ cv, pivot: [x, 58, z] });
  }
  return { torso, arm: gun, off: head, armPivot: [0, cy, cpz], offPivot: [0, 70, 58], legs };
}

// ------------------------------------------------------------------ war spirit

const ROBE = 0x2c2442, ROBE_D = 0x1e1830, ROBE_L = 0x3c3258;
const VOID = 0x06040a, SPIRIT_EYE = 0xaef4ff, SPIRIT_BONE = 0xd8d0bc, SHAFT = 0x3a2a22;
const SCYTHE = 0xc4ccd6, SCYTHE_L = 0xeef4fa, SCYTHE_D = 0x7a8492, ROPE = 0x6e5a40;
const SPIRIT_HOVER_M = 0.3;

/** robe half width (x) at height y; the depth is a share of it */
function robeW(y: number): number {
  if (y < 55) return 21 - (y / 55) * 8.5;
  if (y < 80) return 12.5 + ((y - 55) / 25) * 3;
  return 15.5 - (y - 80) * 0.2;
}

function paintWarSpirit(P: Pal, _team: number, far: boolean): SummonPaint {
  const torso = new Canvas(-26, 26, 0, 116, -24, 24);
  const angle = (x: number, z: number) => Math.atan2(z + 0.5, x);
  /** the tattered hem: per slice of angle, how high the robe starts */
  const hemY = (x: number, z: number) => (far ? 0 : Math.floor(hash(Math.floor(((angle(x, z) + Math.PI) / (2 * Math.PI)) * 28), 3, 1) * 10));
  torso.fill(-24, 24, 0, 92, -18, 18, (x, y, z) => {
    const w = robeW(y);
    if (!inRR(x, z, w, w * 0.7, 4)) return null;
    const hem = hemY(x, z);
    if (y < hem) return null;
    if (y < hem + 4) return P.cloth; // the team colour at the hem
    if (z + 0.5 > w * 0.7 - 1.5 && Math.abs(x) <= 1 && y < 82) return P.cloth; // down the front opening
    if (y >= 53 && y <= 55) return ROPE;
    // folds: darker stripes round the skirt
    if (!far && y < 52 && Math.floor(((angle(x, z) + Math.PI) / (2 * Math.PI)) * 20) % 2 === 0) return ROBE_D;
    return ROBE;
  });
  torso.box(-2, 2, 50, 54, 11, 12, SPIRIT_BONE); // a bone clasp at the rope
  // a ragged mantle over the shoulders, its lower edge in the team colour
  torso.fill(-22, 22, 72, 92, -18, 18, (x, y, z) => {
    if (torso.get(x, y, z) && inRR(x, z, 13, 9, 3)) return null;
    const w = 20 - (y - 72) * 0.35;
    if (!inRR(x, z, w, w * 0.68, 4)) return null;
    const dag = 72 + (!far && Math.floor(((angle(x, z) + Math.PI) / (2 * Math.PI)) * 18) % 2 === 1 ? 4 : 0);
    if (y < dag) return null;
    return y < dag + 2 ? P.cloth : ROBE_L;
  });
  // the hood: a peak leaning back, a dark hollow with two pale eyes, the rim in the team colour
  torso.fill(-13, 13, 86, 115, -20, 14, (x, y, z) => {
    const top = Math.max(0, y - 100);
    const hr = 11.5 - top * 0.7, cz = -top * 0.55;
    if (hr < 0.8 || !inRR(x, z, hr, hr * 1.02, Math.min(5, hr), 0, cz)) return null;
    const opening = z + 0.5 > 2 && Math.abs(x) <= 6.5 && y >= 90 && y <= 105;
    if (opening) return z >= 3 ? null : VOID;
    if (z + 0.5 > 1 && Math.abs(x) <= 8.5 && y >= 88 && y <= 107) return P.cloth;
    return ROBE_L;
  });
  torso.box(-5, -3, 98, 99, 2, 2, SPIRIT_EYE);
  torso.box(3, 5, 98, 99, 2, 2, SPIRIT_EYE);

  const sx = 18, sy = 86;
  /** a bell sleeve hanging from the shoulder, widening down to a cuff in the team colour, dark inside */
  const sleeve = (cv: Canvas, side: -1 | 1) => {
    for (let y = 59; y <= sy + 3; y++) {
      const f = Math.min(1, (sy + 3 - y) / (sy + 3 - 59));
      const r = 4.6 + f * 4.2, cx = side * (sx + f * 2), cz = f * 2;
      cv.fill(Math.floor(cx - r), Math.ceil(cx + r), y, y, Math.floor(cz - r), Math.ceil(cz + r), (x, _y, z) => {
        const d = Math.hypot(x - cx, z + 0.5 - cz);
        if (d > r) return null;
        if (y <= 61 && d < r - 1.5) return y === 59 ? null : VOID;
        return y <= 62 ? P.cloth : !far && (Math.floor(Math.atan2(z + 0.5 - cz, x - cx) * 2.5) & 1) === 1 ? ROBE : ROBE_L;
      });
    }
  };
  // ---- main arm: the scythe, its long shaft upright through the bony hand, the blade curving forward
  const arm = new Canvas(-30, -6, 4, 128, -10, 54);
  const hx = -(sx + 2);
  arm.weapon = true;
  arm.box(hx - 1, hx + 1, 6, 118, 1, 3, SHAFT);
  for (const ry of [28, 29, 74, 75]) arm.box(hx - 1, hx + 1, ry, ry, 1, 3, SPIRIT_BONE);
  arm.box(hx - 2, hx + 2, 112, 119, 0, 4, IRON);
  for (let k = 0; k <= 92; k++) {
    const s = k / 92;
    const zc = 3 + s * 48;
    const top = 121 + 7 * Math.sin(Math.PI * s * 0.9) - 9 * s * s;
    const th = Math.max(1, 10 * Math.pow(1 - s, 0.8));
    for (let y = Math.round(top - th); y <= Math.round(top); y++) {
      const c = y <= top - th + 1.5 ? SCYTHE_L : y >= top - 1 ? SCYTHE_D : SCYTHE;
      arm.box(hx - 1, hx, y, y, Math.round(zc), Math.round(zc), c);
    }
  }
  for (let j = 0; j < 7; j++) arm.box(hx, hx, 118 + Math.floor(j / 2), 118 + Math.floor(j / 2), -1 - j, -1 - j, SPIRIT_BONE); // a spike behind
  arm.weapon = false;
  sleeve(arm, -1);
  arm.fill(hx - 2, hx + 2, 52, 58, -1, 5, (x, y, z) => (inRR(x, z, 2.5, 3, 1, hx, 2) ? SPIRIT_BONE : null));
  // ---- off arm: an open clawed hand holding a knot of darkness
  const off = new Canvas(6, 32, 36, 94, -10, 14);
  sleeve(off, 1);
  const ox = sx + 2;
  off.fill(ox - 2, ox + 2, 52, 58, -1, 5, (x, y, z) => (inRR(x, z, 2.5, 3, 1, ox, 2) ? SPIRIT_BONE : null));
  for (const dx of [-2, 0, 2]) off.box(ox + dx, ox + dx, 45, 51, 4, 5, SPIRIT_BONE);
  off.ell(ox, 44, 8, 4.5, 4.5, 4.5, (x, y, z) => (hash(x, y, z) < 0.25 ? 0x5a2a8a : VOID));
  return {
    torso, arm, off,
    armPivot: [-sx, sy + 0.5, 0],
    offPivot: [sx, sy + 0.5, 0],
    hover: SPIRIT_HOVER_M,
    motes: { colour: '#1c1028', count: 40, radius: 0.95 },
  };
}

// ------------------------------------------------------------------ models

/** far: painting the far (coarse) model, with less colour detail */
const PAINTERS: Record<string, (P: Pal, team: number, far: boolean) => SummonPaint> = {
  cavalier: paintCavalier,
  siege_beast: paintSiegeBeast,
  war_spirit: paintWarSpirit,
};

function paint(id: string, team: number, far = false): SummonPaint {
  const f = PAINTERS[id];
  if (!f) throw new Error(`no model for summon ${id}`);
  return f(palette(team, false), team, far);
}

/** The painted grains of a summon in artist coordinates ("x,y,z" → colour) per part. Not cached; for tests. */
export function summonGrains(id: string, team: number) {
  const p = paint(id, team);
  return {
    torso: p.torso.grains(),
    arm: p.arm.grains(),
    offArm: p.off.grains(),
    translucent: p.ghost ? p.ghost.grains() : new Map<string, number>(),
    legs: (p.legs ?? []).map((l) => l.cv.grains()),
  };
}

const cache = new Map<string, CharModel>();

/**
 * The model of a summon for a team, fine or coarse (2×2×2 grains, for far actors), made of `grain`
 * grains. The soles (the hem, for a floating summon) are at y = 0; `height` is the top of the head
 * including `hover`. Cached per id, team, coarse and grain.
 */
export function summonModel(id: string, team: number, coarse: boolean, grain: number = VOX.charGrain): CharModel {
  const key = `${id}:${team}:${coarse}:${grain}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const p = paint(id, team, coarse);
  const armPivot = toRig(p.armPivot), offArmPivot = toRig(p.offPivot);
  const torso = p.torso.mesh([0, 0, 0], coarse, 11, true, grain, true);
  torso.computeBoundingBox();
  const hover = p.hover ?? 0;
  const m: CharModel = {
    torso,
    arm: p.arm.mesh(armPivot, coarse, 12, true, grain, true),
    offArm: p.off.mesh(offArmPivot, coarse, 13, true, grain, true),
    armPivot,
    offArmPivot,
    height: torso.boundingBox!.max.y + hover,
  };
  if (p.ghost) m.translucent = p.ghost.mesh([0, 0, 0], coarse, 14, true, grain, true);
  if (p.legs)
    m.legs = p.legs.map((l, i) => {
      const pivot = toRig(l.pivot);
      return { geo: l.cv.mesh(pivot, coarse, 15 + i, true, grain, true), pivot, ...(l.translucent ? { translucent: true } : {}) };
    });
  if (hover) m.hover = hover;
  if (p.motes) m.motes = { ...p.motes };
  cache.set(key, m);
  return m;
}

/** Whether summonModel(id, team, coarse, grain) is already built. */
export function summonModelCached(id: string, team: number, coarse: boolean, grain: number = VOX.charGrain): boolean {
  return cache.has(`${id}:${team}:${coarse}:${grain}`);
}

/** requestIdleCallback-like: runs cb when the page is idle; cancel(handle) drops it */
export interface IdleScheduler {
  request(cb: () => void): number;
  cancel(handle: number): void;
}

/** the page's idle callbacks (setTimeout 0 where requestIdleCallback is missing) */
export const browserIdle: IdleScheduler =
  typeof requestIdleCallback === 'function'
    ? { request: (cb) => requestIdleCallback(() => cb()), cancel: (h) => cancelIdleCallback(h) }
    : { request: (cb) => setTimeout(cb, 0) as unknown as number, cancel: (h) => clearTimeout(h) };

export interface SummonPrewarm {
  /** drop the work not done yet */
  cancel(): void;
  /** build everything not built yet now (synchronously) and stop */
  finishNow(): void;
}

/**
 * Builds each of `todo` that `built` says is missing, one per idle callback, in order. onDone runs
 * once, when every item is built (from an idle callback, or inside finishNow). The shared engine of
 * prewarmSummonModels and anim/skin prewarmSkinModels.
 */
export function prewarmIdle<K>(todo: readonly K[], built: (k: K) => boolean, build: (k: K) => void, idle: IdleScheduler, onDone?: () => void): SummonPrewarm {
  const left = () => todo.filter((k) => !built(k));
  let handle: number | null = null;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    onDone?.();
  };
  const step = () => {
    handle = null;
    const next = left()[0];
    if (next !== undefined) build(next);
    if (left().length) handle = idle.request(step);
    else finish();
  };
  const cancel = () => {
    if (handle !== null) idle.cancel(handle);
    handle = null;
    done = true;
  };
  handle = idle.request(step);
  return {
    cancel,
    finishNow: () => {
      if (done) return;
      if (handle !== null) idle.cancel(handle);
      handle = null;
      for (const k of left()) build(k);
      finish();
    },
  };
}

/**
 * Builds every summon model (each summon × team 0/1 × fine, then coarse) ahead of its first
 * appearance, one model per idle callback, so a summon showing up never stalls a frame on the build.
 * onDone runs once, when every model is built (from an idle callback, or inside finishNow).
 */
export function prewarmSummonModels(idle: IdleScheduler = browserIdle, onDone?: () => void): SummonPrewarm {
  const todo: [string, number, boolean][] = [];
  for (const coarse of [false, true]) for (const team of [0, 1]) for (const id of Object.keys(PAINTERS)) todo.push([id, team, coarse]);
  return prewarmIdle(todo, (k) => summonModelCached(...k), (k) => void summonModel(...k), idle, onDone);
}

let moteGeo: THREE.BufferGeometry | null = null;

/** One dark mote (shared by every rig's mote swarm): a small cube. */
export function moteGeometry(): THREE.BufferGeometry {
  if (!moteGeo) moteGeo = new THREE.BoxGeometry(G * 3, G * 3, G * 3);
  return moteGeo;
}
