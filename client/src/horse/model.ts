// The riding horse (M14) as one skinned voxel mesh, painted like the characters (voxchars.ts): grains
// of CHAR_PAINT_GRAIN in the artist frame (y up, hooves at y = 0, facing +z, the horse's right at -x),
// every grain rigid on one bone (weight 1), each bone meshed on its own (faces at the seams stay and
// fill the gap when a joint bends), coarse = 2×2×2 blocks with the majority bone. Built like
// anim/skin.ts build() and cached per gear look and team.
//
// The horse: a bay (warm brown coat, black mane, tail and lower legs), a white blaze, dark eyes of
// 2×2 grains. The withers stand about 1.5 m; the barrel centre at 52 grains (1.14 m).
//
// Gear changes the look (data/crafting.json horse_gear; an unknown id looks like its slot's starter):
//   saddle   plain  a brown saddle with a pommel and cantle, stirrups
//            light  a small, low tan saddle
//            war    a dark saddle with a high cantle and pommel, steel trim and studs
//   shoes    plain  a dull iron rim under the hooves
//            fleet  silver shoes and a silver band above the hoof
//            grip   dark iron shoes with studs that stand out round the rim
//   barding  cloth  a saddle blanket in the team colour (starter)
//            leather brown leather panels over the chest and flanks, stitched, team trim
//            iron   grey plates over the chest, flanks and the neck's crest, a chanfron on the face
//   reins    plain  brown bridle and reins
//            quick  red bridle and reins, a red tassel on the browband
//            tight  black bridle and reins, a large steel bit
// The team colour (TEAM_COLOURS / TEAM_DARK; team −1: the town green) is on every barding.
import * as THREE from 'three/webgpu';
import {
  CHAR_PAINT_GRAIN, Canvas, type PartMark, TEAM_COLOURS, TEAM_DARK, TOWN_COLOUR, TOWN_DARK, centre, hash, hex, inRR, scale, tube,
} from '../voxchars';
import { VoxGrid, coarsen, mergeArrays, meshVoxArrays, type MeshArrays } from '../voxcore';
import { majorityBone } from '../anim/assign';
import { type BoneDef, type V3, art } from '../anim/bones';

const G = CHAR_PAINT_GRAIN;

export interface HorseLook {
  saddle: string;
  shoes: string;
  barding: string;
  reins: string;
  /** 0/1 war teams; -1 the town (neutral green) */
  team: number;
}

export const HORSE_GEAR: Readonly<Record<'saddle' | 'shoes' | 'barding' | 'reins', readonly string[]>> = {
  saddle: ['saddle_plain', 'saddle_light', 'saddle_war'],
  shoes: ['shoes_plain', 'shoes_fleet', 'shoes_grip'],
  barding: ['barding_cloth', 'barding_leather', 'barding_iron'],
  reins: ['reins_plain', 'reins_quick', 'reins_tight'],
};

/** the look with unknown ids replaced by the slot's starter and the team clamped to −1, 0, 1 */
export function normLook(l: Partial<HorseLook> | undefined): HorseLook {
  const pick = (slot: keyof typeof HORSE_GEAR, id: string | undefined) => (id && HORSE_GEAR[slot].includes(id) ? id : HORSE_GEAR[slot][0]);
  const t = l?.team;
  return {
    saddle: pick('saddle', l?.saddle),
    shoes: pick('shoes', l?.shoes),
    barding: pick('barding', l?.barding),
    reins: pick('reins', l?.reins),
    team: t === 0 || t === 1 ? t : -1,
  };
}

export function horseLookKey(look: HorseLook): string {
  const l = normLook(look);
  return `${l.saddle}|${l.shoes}|${l.barding}|${l.reins}|${l.team}`;
}

export const HORSE_BONE_NAMES = [
  'root', 'body', 'neck', 'head', 'tail',
  'legFL', 'legFLlo', 'legFR', 'legFRlo', 'legBL', 'legBLlo', 'legBR', 'legBRlo',
] as const;
export type HorseBoneName = (typeof HORSE_BONE_NAMES)[number];
export const HB = Object.fromEntries(HORSE_BONE_NAMES.map((n, i) => [n, i])) as { readonly [K in HorseBoneName]: number };

// leg geometry in artist grains: x (+ = the horse's left), the upper pivot, the lower pivot (knee / hock)
interface LegDef { up: HorseBoneName; lo: HorseBoneName; x: number; z: number; front: boolean; hip: V3; knee: V3 }
const LEG_X = 7;
const FRONT_Z = 24, BACK_Z = -30;
export const LEGS: readonly LegDef[] = [
  { up: 'legFL', lo: 'legFLlo', x: LEG_X, z: FRONT_Z, front: true, hip: [LEG_X, 47, FRONT_Z], knee: [LEG_X, 27, FRONT_Z + 1] },
  { up: 'legFR', lo: 'legFRlo', x: -LEG_X, z: FRONT_Z, front: true, hip: [-LEG_X, 47, FRONT_Z], knee: [-LEG_X, 27, FRONT_Z + 1] },
  { up: 'legBL', lo: 'legBLlo', x: LEG_X, z: BACK_Z, front: false, hip: [LEG_X, 49, BACK_Z], knee: [LEG_X, 30, BACK_Z - 4] },
  { up: 'legBR', lo: 'legBRlo', x: -LEG_X, z: BACK_Z, front: false, hip: [-LEG_X, 49, BACK_Z], knee: [-LEG_X, 30, BACK_Z - 4] },
];

const A = (p: V3): V3 => art(p[0], p[1], p[2]);
const bd = (name: HorseBoneName, parent: HorseBoneName | null, at: V3): BoneDef => ({ name, parent, at });

/** model space like the characters: faces −Z, +X the horse's right, y up, hooves at y = 0 */
export const HORSE_BONES: readonly BoneDef[] = [
  bd('root', null, [0, 0, 0]),
  bd('body', 'root', art(0, 52, -2)),
  bd('neck', 'body', art(0, 62, 28)),
  bd('head', 'neck', art(0, 84, 48)),
  bd('tail', 'body', art(0, 62, -42)),
  ...LEGS.flatMap((l) => [bd(l.up, 'body', A(l.hip)), bd(l.lo, l.up, A(l.knee))]),
];

export interface HorseModel {
  geometry: THREE.BufferGeometry;
  bones: readonly BoneDef[];
  /** model-space point where the rider's hips sit (rest pose) */
  seat: V3;
  /** the ear tips (m) */
  height: number;
  triangles: number;
  /** painted grains per bone name (fine grains for the fine model) */
  grainsPerBone: Readonly<Record<string, number>>;
  /** painted grains without a bone mark (must be 0) */
  unmarked: number;
}

// ------------------------------------------------------------------ colours

const COAT = 0x8a4c27, COAT_D = 0x6c381b, COAT_L = 0xa25f33, BELLY = 0x7a4222;
const POINTS = 0x241812, MANE = 0x1c1410, MANE_L = 0x3a2a20, BLAZE = 0xf0e8dc, MUZZLE = 0x4a3a32;
const EYE = 0x0e0a08, EYE_GLINT = 0xd8d0c8, HOOF = 0x3d342e, EAR_IN = 0x4c2a18;

/** coat: patches per 6-grain cell (runs stay long for the mesher) with a darker belly and a lighter back */
function coat(x: number, y: number, z: number): number {
  const h = hash(Math.floor(x / 6), Math.floor(y / 6), Math.floor(z / 6));
  const base = y < 44 ? BELLY : y > 62 ? COAT_L : COAT;
  return h < 0.12 ? COAT_D : base;
}

const mark = (cv: Canvas, b: HorseBoneName) => cv.part(b as unknown as PartMark);

// ------------------------------------------------------------------ painting

/** analytic body volume (barrel, chest, rump) for the gear shells */
function inBody(x: number, y: number, z: number, grow = 0): boolean {
  const p = centre(x, y, z);
  const e = (cx: number, cy: number, cz: number, rx: number, ry: number, rz: number) => {
    const dx = (p[0] - cx) / (rx + grow), dy = (p[1] - cy) / (ry + grow), dz = (p[2] - cz) / (rz + grow);
    return dx * dx + dy * dy + dz * dz <= 1;
  };
  return e(0, 52, -2, 11.5, 12.5, 36) || e(0, 55, 24, 10.5, 13, 15) || e(0, 56, -30, 12, 12.5, 15);
}

const NB: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/**
 * paints the empty grains in the box that touch a grain of bone `on` and pass `fn` (a colour or null),
 * marked as `on`: a one-grain shell of gear over that part
 */
function shell(cv: Canvas, on: HorseBoneName, box: [number, number, number, number, number, number], fn: (x: number, y: number, z: number) => number | null): void {
  const out: [number, number, number, number][] = [];
  const [x0, x1, y0, y1, z0, z1] = box;
  for (let z = z0; z <= z1; z++)
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        if (cv.get(x, y, z)) continue;
        if (!NB.some(([a, b, c]) => cv.get(x + a, y + b, z + c) && (cv.markAt(x + a, y + b, z + c) as string) === on)) continue;
        const c = fn(x, y, z);
        if (c) out.push([x, y, z, c]);
      }
  mark(cv, on);
  for (const [x, y, z, c] of out) cv.set(x, y, z, c);
}

/** the outermost filled grain along x on one side (side +1: +x), or null */
function outerX(cv: Canvas, side: 1 | -1, y: number, z: number, from: number): number | null {
  for (let x = side * from; side > 0 ? x >= 0 : x <= 0; x -= side) if (cv.get(x, y, z)) return x;
  return null;
}

function teamColours(team: number): [number, number] {
  if (team !== 0 && team !== 1) return [hex(TOWN_COLOUR), hex(TOWN_DARK)];
  return [hex(TEAM_COLOURS[team]), hex(TEAM_DARK[team])];
}

/** the seat height (grains) of each saddle: the rider's hips */
const SEAT_Y: Record<string, number> = { saddle_plain: 68, saddle_light: 66.5, saddle_war: 69 };

export function paintHorse(look: HorseLook): Canvas {
  const l = normLook(look);
  const [T, TD] = teamColours(l.team);
  const GOLD = 0xd9b44a;
  const cv = new Canvas(-18, 18, 0, 100, -66, 72);

  // ---- legs first: the body paints over their tops
  for (const leg of LEGS) {
    const { x, z } = leg;
    mark(cv, leg.up);
    if (leg.front) tube(cv, [[x, 50, z], [x, 27, z + 1]], (u) => 4.6 - u * 1.8, (_u, xx, y, zz) => coat(xx, y, zz));
    else tube(cv, [[x, 52, z], [x, 40, z - 3], [x, 30, z - 4]], (u) => 5.8 - u * 2.6, (_u, xx, y, zz) => coat(xx, y, zz));
    mark(cv, leg.lo);
    const lo: V3[] = leg.front ? [[x, 27, z + 1], [x, 7, z - 1]] : [[x, 30, z - 4], [x, 15, z + 1], [x, 7, z]];
    tube(cv, lo, (u) => (leg.front ? 2.9 - u * 0.6 : 3.1 - u * 0.9), (_u, xx, y, zz) => (y > 24 ? coat(xx, y, zz) : y > 20 && hash(xx, y, zz) < 0.5 ? COAT_D : POINTS));
    // fetlock and hoof
    const hz = leg.front ? z - 1 : z;
    cv.ell(x, 8, hz + 0.5, 2.9, 2.6, 3.1, POINTS);
    cv.fill(x - 4, x + 4, 0, 6, hz - 5, hz + 5, (xx, y, zz) => (inRR(xx, zz, 3 - y * 0.12, 3.4 - y * 0.12, 1.4, x, hz + 0.6) ? HOOF : null));
  }

  // ---- neck, head, tail
  mark(cv, 'neck');
  tube(cv, [[0, 58, 27], [0, 71, 37], [0, 83, 46]], (u) => 8.6 - u * 3.2, (_u, x, y, z) => coat(x, y, z));
  mark(cv, 'head');
  tube(cv, [[0, 86, 49], [0, 81, 57], [0, 74, 65]], (u) => 5.6 - u * 1.3, (_u, x, y, z) => coat(x, y, z));
  // muzzle, nostrils, mouth line
  cv.ell(0, 73.5, 66, 4.3, 3.8, 3.4, MUZZLE);
  for (const s of [-1, 1]) cv.box(Math.min(s * 2, s * 3), Math.max(s * 2, s * 3), 74, 75, 69, 69, EYE);
  // blaze down the face
  cv.fill(-2, 2, 74, 90, 48, 70, (x, y, z) => {
    if (!cv.get(x, y, z) || (cv.get(x, y, z + 1) && (cv.get(x, y + 1, z) || y <= 80))) return null; // only the front surface
    const w = y > 84 ? 2 : y > 78 ? 1 : 0.6;
    return Math.abs(x) <= w ? BLAZE : null;
  });
  // ears
  for (const s of [-1, 1]) {
    const x0 = Math.min(s * 2, s * 4), x1 = Math.max(s * 2, s * 4);
    cv.box(x0, x1, 89, 93, 46, 48, COAT_D);
    cv.box(s * 3, s * 3, 94, 95, 47, 47, COAT_D);
    cv.box(s * 3, s * 3, 90, 92, 48, 48, EAR_IN);
  }
  // eyes: 2×2 grains on the outermost grains of each side, a one-grain glint
  for (const s of [1, -1] as const)
    for (let y = 81; y <= 82; y++)
      for (let z = 55; z <= 56; z++) {
        const x = outerX(cv, s, y, z, 9);
        if (x !== null) cv.set(x, y, z, y === 82 && z === 56 ? EYE_GLINT : EYE);
      }
  // forelock
  cv.ell(0, 88.5, 51, 2.4, 2.2, 2, MANE);
  // mane: along the crest, falling on the right side
  mark(cv, 'neck');
  for (let k = 0; k <= 40; k++) {
    const f = k / 40, y0 = 64 + f * 25, z0 = 23 + f * 23;
    const h = 2 + Math.floor(hash(k, 3, 5) * 3);
    for (let j = 0; j < h; j++) {
      const c = j === 0 && hash(k, j, 9) < 0.3 ? MANE_L : MANE;
      cv.box(-2 - j, 1, Math.round(y0 - j * 1.3), Math.round(y0 - j * 1.3) + 1, Math.round(z0), Math.round(z0) + 1, c);
    }
  }
  mark(cv, 'tail');
  tube(cv, [[0, 63, -42], [0, 59, -49], [0, 50, -55], [0, 39, -57], [0, 29, -56]], (u) => 2.6 + u * 1.8, (u, x, y, z) => (u > 0.3 && hash(x, y, z) < 0.18 ? MANE_L : MANE));

  // ---- body (over the legs' and neck's tops)
  mark(cv, 'body');
  cv.ell(0, 52, -2, 11.5, 12.5, 36, coat);
  cv.ell(0, 55, 24, 10.5, 13, 15, coat);
  cv.ell(0, 56, -30, 12, 12.5, 15, coat);

  // ---- shoes (on the lower legs)
  for (const leg of LEGS) {
    const hz = leg.front ? leg.z - 1 : leg.z;
    const rim = (y: number) => (xx: number, _y: number, zz: number) => {
      if (!cv.get(xx, y, zz)) return null;
      const inner = inRR(xx, zz, 2, 2.4, 1, leg.x, hz + 0.6);
      return inner ? null : 1;
    };
    mark(cv, leg.lo);
    if (l.shoes === 'shoes_fleet') {
      const SILVER = 0xe2e8ef, SILVER_D = 0xb8c2cc;
      for (let y = 0; y <= 1; y++) cv.fill(leg.x - 4, leg.x + 4, y, y, hz - 5, hz + 5, (xx, yy, zz) => (cv.get(xx, yy, zz) ? (y === 0 ? SILVER_D : SILVER) : null));
      cv.fill(leg.x - 4, leg.x + 4, 9, 10, hz - 5, hz + 5, (xx, yy, zz) => (cv.get(xx, yy, zz) && !cv.get(xx + 1, yy, zz) || cv.get(xx, yy, zz) && !cv.get(xx - 1, yy, zz) || cv.get(xx, yy, zz) && !cv.get(xx, yy, zz + 1) || cv.get(xx, yy, zz) && !cv.get(xx, yy, zz - 1) ? SILVER : null));
    } else if (l.shoes === 'shoes_grip') {
      const IRON = 0x34383f, STUD = 0x9aa1ab;
      cv.fill(leg.x - 4, leg.x + 4, 0, 1, hz - 5, hz + 5, (xx, y, zz) => (cv.get(xx, y, zz) ? IRON : null));
      // studs standing out round the rim
      for (const [dx, dz] of [[-4, 0], [4, 0], [0, -4], [0, 5], [-3, 4], [3, 4], [-3, -3], [3, -3]] as [number, number][])
        cv.box(leg.x + dx, leg.x + dx, 0, 0, Math.round(hz + 0.6 + dz), Math.round(hz + 0.6 + dz), STUD);
    } else {
      const RIM = 0x6c6a66;
      cv.fill(leg.x - 4, leg.x + 4, 0, 0, hz - 5, hz + 5, (xx, y, zz) => (rim(0)(xx, y, zz) ? RIM : null));
    }
  }

  // ---- barding (before the saddle: the saddle sits on the blanket)
  const blanket = (x: number, y: number, z: number): number | null => {
    if (z < -17 || z > 15 || y < 50) return null;
    if (y <= 51 || z <= -16 || z >= 14) return TD;
    if (y === 53) return GOLD;
    return T;
  };
  if (l.barding === 'barding_leather') {
    const LEA = 0x6e4a2c, STITCH = 0x4c321c;
    shell(cv, 'body', [-16, 16, 36, 70, -40, 42], (x, y, z) => {
      const b = blanket(x, y, z);
      if (b) return b;
      const chest = z >= 14 && y >= 40 && y <= 64;
      const flank = z >= -30 && z < 14 && y >= 44 && y <= 60;
      if (!chest && !flank) return null;
      if (y <= (chest ? 41 : 45)) return T; // team trim along the lower edge
      if (flank && y === 46) return TD;
      return (z + 40) % 7 === 0 ? STITCH : LEA;
    });
  } else if (l.barding === 'barding_iron') {
    const PLATE = 0x9aa1aa, SEAM = 0x6b7179, RIVET = 0xd6dbe2;
    const plate = (x: number, y: number, z: number, edge: boolean) => {
      if (edge) return T;
      if ((z + 60) % 6 === 0) return SEAM;
      return y % 6 === 0 && (z + 60) % 6 === 3 ? RIVET : PLATE;
    };
    shell(cv, 'body', [-16, 16, 36, 70, -44, 42], (x, y, z) => {
      const b = blanket(x, y, z);
      if (b) return b;
      const chest = z >= 14 && y >= 40;
      const flank = z >= -34 && z < 14 && y >= 42 && y <= 62;
      if (!chest && !flank) return null;
      return plate(x, y, z, y <= (chest ? 41 : 43));
    });
    // crinet over the neck's crest (left side and top; the mane falls right)
    shell(cv, 'neck', [-14, 14, 56, 92, 22, 50], (x, y, z) => (x >= -1 && y >= 62 ? plate(x, y, z, false) : null));
    // chanfron down the face
    shell(cv, 'head', [-8, 8, 74, 92, 46, 70], (x, y, z) => {
      if (Math.abs(x) > 4 || y < 76 || z < 50) return null;
      return y <= 77 ? T : Math.abs(x) <= 1 && y >= 84 ? RIVET : PLATE;
    });
  } else {
    shell(cv, 'body', [-16, 16, 48, 70, -20, 18], blanket);
  }

  // ---- saddle
  const seatAt = SEAT_Y[l.saddle];
  const onTop = (x: number, y: number, z: number) => !cv.get(x, y, z) || (cv.markAt(x, y, z) as string) !== 'body' || y >= 64;
  mark(cv, 'body');
  let LEATHER = 0x6b4226, TRIM = 0x8d5b33;
  const STEEL = 0xb9bec7, STIRRUP = 0x5c5f66;
  if (l.saddle === 'saddle_light') {
    LEATHER = 0x9a6a3a;
    TRIM = 0xb98a52;
    cv.fill(-8, 8, 63, 65, -10, 10, (x, y, z) => (onTop(x, y, z) && inRR(x, z, 7.5, 9.5, 3) ? (y === 65 ? TRIM : LEATHER) : null));
    cv.box(-3, 3, 65, 67, 8, 9, LEATHER);
    cv.box(-4, 4, 65, 67, -10, -9, LEATHER);
  } else if (l.saddle === 'saddle_war') {
    LEATHER = 0x4a2d1c;
    TRIM = 0x5f3b24;
    cv.fill(-10, 10, 62, 67, -15, 14, (x, y, z) => (onTop(x, y, z) && inRR(x, z, 10, 14, 4) ? (y === 67 ? TRIM : LEATHER) : null));
    cv.box(-5, 5, 67, 73, 12, 14, LEATHER);
    cv.box(-5, 5, 73, 74, 12, 14, STEEL);
    cv.box(-8, 8, 67, 77, -17, -14, LEATHER);
    cv.box(-8, 8, 78, 78, -17, -14, STEEL);
    for (const s of [-1, 1]) for (const z of [-10, -3, 4, 11]) cv.box(s * 10, s * 10, 64, 64, z, z, STEEL);
  } else {
    cv.fill(-9, 9, 62, 66, -13, 13, (x, y, z) => (onTop(x, y, z) && inRR(x, z, 9, 12.5, 4) ? (y === 66 ? TRIM : LEATHER) : null));
    cv.box(-4, 4, 66, 70, 11, 13, LEATHER);
    cv.box(-6, 6, 66, 72, -14, -12, LEATHER);
    cv.box(-1, 1, 71, 72, 12, 12, GOLD);
  }
  // girth under the belly, stirrup leathers and irons
  cv.fill(-14, 14, 38, 64, 3, 5, (x, y, z) => (!cv.get(x, y, z) && inBody(x, y, z, 1.2) && !inBody(x, y, z) ? LEATHER : null));
  for (const s of [-1, 1]) {
    cv.box(s * 14, s * 14, 44, 62, 0, 1, LEATHER);
    cv.box(Math.min(s * 13, s * 15), Math.max(s * 13, s * 15), 41, 43, -1, 2, STIRRUP);
    cv.box(s * 14, s * 14, 42, 42, 0, 1, 0);
  }

  // ---- bridle and reins
  const [RC, RCD] = l.reins === 'reins_quick' ? [0xb3261e, 0x7d1712] : l.reins === 'reins_tight' ? [0x1b1b1f, 0x101012] : [0x5a3a22, 0x3f2716];
  shell(cv, 'head', [-9, 9, 68, 96, 44, 72], (x, y, z) => {
    if (z >= 61 && z <= 62 && y <= 80) return RC; // noseband
    if (y >= 86 && y <= 87 && z >= 49 && z <= 52) return RC; // browband
    if (Math.abs(x) >= 4 && z >= 52 && z <= 53 && y >= 76) return RCD; // cheek pieces
    return null;
  });
  mark(cv, 'head');
  const BIT = l.reins === 'reins_tight' ? 0xd2d7de : 0x8f949b;
  const bitR = l.reins === 'reins_tight' ? 1 : 0;
  for (const s of [-1, 1]) cv.box(Math.min(s * 5, s * (5 + bitR)), Math.max(s * 5, s * (5 + bitR)), 72, 73 + bitR, 64, 65 + bitR, BIT);
  if (l.reins === 'reins_quick') {
    cv.box(-1, 1, 88, 89, 52, 53, 0xe8442f);
    cv.box(0, 0, 86, 87, 53, 53, 0xe8442f);
  }
  mark(cv, 'neck');
  for (const s of [-1, 1]) tube(cv, [[s * 6, 73, 64], [s * 10, 71, 44], [s * 10, 69, 24], [s * 6, 68, 14]], () => 0.55, () => RC);

  // remember the seat for the model
  (cv as unknown as { seatY: number }).seatY = seatAt;
  return cv;
}

// ------------------------------------------------------------------ meshing

function boneCells(cv: Canvas): { cells: Int16Array; unmarked: number } {
  const g = cv.g, cells = new Int16Array(g.data.length).fill(-1);
  let unmarked = 0;
  for (let gz = 0; gz < g.sz; gz++)
    for (let gy = 0; gy < g.sy; gy++)
      for (let gx = 0; gx < g.sx; gx++) {
        const i = gx + g.sx * (gy + g.sy * gz);
        if (!g.data[i]) continue;
        const m = cv.markAt(cv.x1 - gx, gy + cv.y0, cv.z1 - gz) as string | undefined;
        const b = m ? HORSE_BONE_NAMES.indexOf(m as HorseBoneName) : -1;
        if (b < 0) unmarked++;
        cells[i] = b < 0 ? HB.body : b;
      }
  return { cells, unmarked };
}

function coarseCells(g: VoxGrid, fine: Int16Array, out: VoxGrid): Int16Array {
  const cells = new Int16Array(out.data.length).fill(-1), block: number[] = [];
  for (let z = 0; z < out.sz; z++)
    for (let y = 0; y < out.sy; y++)
      for (let x = 0; x < out.sx; x++) {
        block.length = 0;
        for (let d = 0; d < 8; d++) {
          const fx = x * 2 + (d & 1), fy = y * 2 + ((d >> 1) & 1), fz = z * 2 + (d >> 2);
          if (fx >= g.sx || fy >= g.sy || fz >= g.sz) continue;
          const b = fine[fx + g.sx * (fy + g.sy * fz)];
          if (b >= 0) block.push(b);
        }
        if (block.length) cells[x + out.sx * (y + out.sy * z)] = majorityBone(block);
      }
  return cells;
}

function splitByBone(grid: VoxGrid, cells: Int16Array): Map<number, VoxGrid> {
  const out = new Map<number, VoxGrid>();
  for (let i = 0; i < grid.data.length; i++) {
    const b = cells[i];
    if (b < 0 || !grid.data[i]) continue;
    let g = out.get(b);
    if (!g) out.set(b, (g = new VoxGrid(grid.sx, grid.sy, grid.sz)));
    g.data[i] = grid.data[i];
  }
  return out;
}

function build(look: HorseLook, coarse: boolean): HorseModel {
  const cv = paintHorse(look);
  const fine = boneCells(cv);
  const grid = coarse ? coarsen(cv.g) : cv.g;
  const cells = coarse ? coarseCells(cv.g, fine.cells, grid) : fine.cells;
  const grain = coarse ? 2 * G : G;
  const origin: V3 = [-(cv.x1 + 0.5) * G, cv.y0 * G, -(cv.z1 + 1) * G];
  const meshes: MeshArrays[] = [], boneOfVertex: number[] = [];
  const counts: Record<string, number> = {};
  for (const [b, g] of [...splitByBone(grid, cells)].sort((a, c) => a[0] - c[0])) {
    let n = 0;
    for (const c of g.data) if (c) n++;
    counts[HORSE_BONE_NAMES[b]] = n;
    const a = meshVoxArrays(g, grain, { origin, seed: 7 + b, jitter: 0.04, columns: true, rows: true });
    meshes.push(a);
    for (let v = a.position.length / 3; v > 0; v--) boneOfVertex.push(b);
  }
  const m = mergeArrays(meshes);
  const nv = m.position.length / 3;
  const si = new Uint16Array(nv * 4), sw = new Float32Array(nv * 4);
  for (let v = 0; v < nv; v++) {
    si[v * 4] = boneOfVertex[v];
    sw[v * 4] = 1;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(m.color, 3));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  geometry.setIndex(new THREE.BufferAttribute(m.index, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const seatY = (cv as unknown as { seatY: number }).seatY;
  return {
    geometry,
    bones: HORSE_BONES,
    seat: art(0, seatY, -1),
    height: 96 * G,
    triangles: m.index.length / 3,
    grainsPerBone: counts,
    unmarked: fine.unmarked,
  };
}

const cache = new Map<string, HorseModel>();

/** the horse of a gear look, fine or coarse; cached per look and team (geometry shared: never dispose it) */
export function horseModel(look: HorseLook, coarse: boolean): HorseModel {
  const key = horseLookKey(look) + (coarse ? ':c' : ':f');
  let m = cache.get(key);
  if (!m) cache.set(key, (m = build(normLook(look), coarse)));
  return m;
}

// ------------------------------------------------------------------ building off the frame

/** a look's fine and coarse models are both built */
export function horseModelReady(look: HorseLook): boolean {
  const k = horseLookKey(look);
  return cache.has(k + ':f') && cache.has(k + ':c');
}

const pending: HorseLook[] = [];
let scheduled = false;

type IdleFn = (cb: () => void) => void;
let idle: IdleFn = (cb) => {
  const ric = (globalThis as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (ric) ric(cb, { timeout: 500 });
  else setTimeout(cb, 16);
};

/** tests: how the queue waits for an idle moment */
export function setHorseIdle(fn: IdleFn): void {
  idle = fn;
}

function pump(): void {
  scheduled = false;
  const l = pending.shift();
  if (!l) return;
  if (!cache.has(horseLookKey(l) + ':f')) horseModel(l, false);
  else horseModel(l, true);
  if (!horseModelReady(l)) pending.unshift(l);
  if (pending.length) schedule();
}

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  idle(pump);
}

/**
 * true when the look's models are built; otherwise queues them (one model per idle callback, about
 * 0.3–1 s of painting each) and returns false: show the starter look of the team meanwhile
 */
export function requestHorseModel(look: HorseLook): boolean {
  if (horseModelReady(look)) return true;
  const k = horseLookKey(look);
  if (!pending.some((p) => horseLookKey(p) === k)) pending.push(normLook(look));
  schedule();
  return false;
}

/** builds every queued look now (tests, screenshots) */
export function finishHorseModels(): void {
  while (pending.length) {
    const l = pending.shift()!;
    horseModel(l, false);
    horseModel(l, true);
  }
}

/** the starter look of a team (built on first use, synchronously) */
export function starterLook(team: number): HorseLook {
  return normLook({ team });
}
