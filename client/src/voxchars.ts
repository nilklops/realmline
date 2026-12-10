// Voxel character models: each part is painted grain by grain into a grid
// and meshed with meshVox. Far actors use the same grids coarsened 2×2×2.
//
// Painting is in grain counts at a fixed reference grain, CHAR_PAINT_GRAIN
// (2.2 cm): every size in metres (pivots, height, the staff hand, glows) comes
// from it. The model is meshed at VOX.charGrain; when that differs, the painted
// grids are resampled to it, so a finer VOX.charGrain makes the grains smaller
// but keeps the model its size and its painted detail (more detail needs
// repainting at a finer CHAR_PAINT_GRAIN).
//
// Painting frame ("artist" coordinates, in grains): y up with the soles at
// y = 0, the figure faces +z and its right hand is at -x. Column x = 0 is the
// centre line, so widths are odd and the face is symmetric. Part meshes are
// turned into the Rig frame (faces -Z, right hand at +X) by a 180° turn about
// Y, so a grain at (x, y, z) lands at X = -x·G, Y = (y + ½)·G, Z = -(z + ½)·G
// (G = CHAR_PAINT_GRAIN).
import * as THREE from 'three/webgpu';
import { VOX, VoxGrid, coarsen, meshVox } from './voxlook';
import type { BoneName, DummyBoneName } from './anim/bones';

export const TEAM_COLOURS = ['#2f6fd6', '#d2452c'];
export const TEAM_DARK = ['#1d3f7a', '#7a2618'];
/** the town look (no team, team < 0): a jade cloth, its dark shade, and a diamond emblem */
export const TOWN_COLOUR = '#3f8a6c';
export const TOWN_DARK = '#22503e';
/** the styles that have their own model; anything else gets the plain body */
export const STYLES = ['guardian', 'vanguard', 'frostbinder', 'ranger', 'pyromancer', 'stormcaller', 'infiltrator', 'mender'] as const;

/** the grain the models are painted at (m); sizes in metres do not change with VOX.charGrain */
export const CHAR_PAINT_GRAIN = 0.022;
const G = CHAR_PAINT_GRAIN;

export type V3 = [number, number, number];

export interface CharModel {
  /** legs, body, head and hat; soles at y = 0 */
  torso: THREE.BufferGeometry;
  /** main arm and what it holds; the shoulder pivot is the origin */
  arm: THREE.BufferGeometry;
  /** off arm and what it holds; the shoulder pivot is the origin */
  offArm: THREE.BufferGeometry;
  armPivot: V3;
  offArmPivot: V3;
  /** top of the head or hat (m) */
  height: number;
  /**
   * A staff held upright in the main hand (casters). Kept apart from `arm` so
   * the rig can keep it upright at the wrist while the arm swings: the arm
   * poses raise the hand and the staff head goes up with it.
   * geo: origin at the hand; hand: the hand in arm space.
   */
  staff?: { geo: THREE.BufferGeometry; hand: V3 };
  /**
   * The glowing staff head (orb, crystal, spark): unlit grains (geo, in staff space) and a halo at
   * `at`. Only staffs glow, so a glow always comes with `staff`.
   */
  glow?: { part: 'staff'; at: V3; colour: string; geo: THREE.BufferGeometry };
  /**
   * Four-legged bodies (summons): the legs in the order front left, front right, back left, back
   * right. Each hangs from its hip or shoulder `pivot` (Rig metres, in torso space; the pivot is the
   * geometry's origin) and swings about X. `translucent` legs are drawn see-through (a ghost horse).
   */
  legs?: { geo: THREE.BufferGeometry; pivot: V3; translucent?: boolean }[];
  /** a part of the torso drawn see-through (the cavalier's ghost horse), in torso space */
  translucent?: THREE.BufferGeometry;
  /** the body floats this high (m) above the feet; `height` includes it */
  hover?: number;
  /** dark motes circling the body: their colour, how many, and the orbit radius (m) */
  motes?: { colour: string; count: number; radius: number };
}

// ------------------------------------------------------------------ colour

export const hex = (s: string) => parseInt(s.slice(1), 16);
export function scale(c: number, k: number): number {
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v * k)));
  return (f(c >> 16) << 16) | (f((c >> 8) & 255) << 8) | f(c & 255) || 0x010101;
}
export function hash(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(z | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** a slightly darker grain now and then, so cloth and metal read as grains */
export const vary = (c: number, x: number, y: number, z: number, k = 0.88, p = 0.28) => (hash(x, y, z) < p ? scale(c, k) : c);

export interface Pal {
  cloth: number; clothD: number; trim: number; gold: number; white: number;
  skin: number; nose: number; blush: number; eye: number; eyeH: number; brow: number; mouth: number; hair: number;
  boot: number; sole: number; leather: number; pants: number;
  steel: number; steelD: number; steelL: number; chain: number; wood: number; iron: number;
}

/**
 * PvE mobs (pve.json enemies, `palette`): a style model repainted with its own colours, drawn as a
 * "visual team" ≥ MOB_TEAM0 so the model caches apart from the players' (the real team stays 1).
 * warden: weathered stone armour, bronze metal, teal rune light; echo: ghostly violet cloth, pale skin;
 * captain (the echoes' elite): soot-dark iron plate over deep indigo, a cold silver-white rune light;
 * lamp (燈守の祭司): a charcoal robe with oxblood bands, brass, amber ember light;
 * acolyte (燈の侍者): ash-grey robes, pale clay skin, a dim ember glow.
 * shield (盾持ち): slate-blue heavy plate over dusk-violet cloth (still an echo), brass trim, a pale blue rune light;
 * burster (自爆する残響): soot-black wraps cracked with molten orange, pale ash skin, ember eyes.
 * keeper (祠の石番, M4b): moss over weathered grey stone, a pale green-gold rune light.
 */
export const MOB_TEAM0 = 8;
export const MOB_PALETTES: Record<string, Partial<Pal>> = {
  warden: {
    cloth: 0x8a8476, clothD: 0x4e4a42, trim: 0x34312b, gold: 0x5fe3d2, white: 0x7ff5e6,
    skin: 0x9c9486, nose: 0x8a8274, blush: 0x9c9486, eye: 0x5fe3d2, eyeH: 0xd8fff9, brow: 0x3e3a33, mouth: 0x3e3a33, hair: 0x4e4a42,
    boot: 0x3e3a33, sole: 0x22201c, leather: 0x5d5446, pants: 0x4e4a42,
    steel: 0xa27a45, steelD: 0x5e4426, steelL: 0xd2a868, chain: 0x7a6244, wood: 0x5d5446, iron: 0x3a352e,
  },
  echo: {
    cloth: 0x5d4b93, clothD: 0x2f2656, trim: 0x1d1838, gold: 0xb89cff, white: 0xd6c8ff,
    skin: 0xc3c8e4, nose: 0xaeb3d4, blush: 0xb9b0e0, eye: 0xb48cff, eyeH: 0xffffff, brow: 0x3a2f60, mouth: 0x6a5a9a, hair: 0x2f2656,
    boot: 0x2a2244, sole: 0x15112a, leather: 0x3e3366, pants: 0x2a2244,
    steel: 0x9aa0c8, steelD: 0x4e5378, steelL: 0xcfd4f0, chain: 0x6e7398,
  },
  captain: {
    cloth: 0x3a2f6e, clothD: 0x1e1840, trim: 0x111022, gold: 0xe6ecff, white: 0xf4f6ff,
    skin: 0xb6bad6, nose: 0xa2a6c6, blush: 0xaaa6cc, eye: 0xeaf0ff, eyeH: 0xffffff, brow: 0x241d44, mouth: 0x4e4672, hair: 0x1e1840,
    boot: 0x1c1a2a, sole: 0x0e0d16, leather: 0x2c2840, pants: 0x1e1840,
    steel: 0x4a4c5c, steelD: 0x24252e, steelL: 0x8a8ea6, chain: 0x3a3c4a, wood: 0x2c2840, iron: 0x24252e,
  },
  lamp: {
    cloth: 0x2e2a2a, clothD: 0x181515, trim: 0x6e1e1a, gold: 0xffb43c, white: 0xffe2a0,
    skin: 0xa88a72, nose: 0x957760, blush: 0xb08470, eye: 0xffb43c, eyeH: 0xfff0c0, brow: 0x2a2020, mouth: 0x4a3028, hair: 0x181515,
    boot: 0x221c1a, sole: 0x100c0b, leather: 0x4a3226, pants: 0x221c1a,
    steel: 0xb38a45, steelD: 0x6a4e22, steelL: 0xe8c47a, chain: 0x8a6a3a, wood: 0x4a3226, iron: 0x3a2e26,
  },
  acolyte: {
    cloth: 0x8c8780, clothD: 0x55514c, trim: 0x8a3a24, gold: 0xe0883a, white: 0xf0c890,
    skin: 0xbcae9c, nose: 0xa89a88, blush: 0xb8a490, eye: 0xe0883a, eyeH: 0xfff0d0, brow: 0x55514c, mouth: 0x6a5a4c, hair: 0x55514c,
    boot: 0x4a4642, sole: 0x262422, leather: 0x6a5a4c, pants: 0x55514c,
    steel: 0x9a8a6a, steelD: 0x5a4e3a, steelL: 0xcab88e, chain: 0x7a6c54, wood: 0x6a5a4c, iron: 0x4a4238,
  },
  shield: {
    cloth: 0x4a4478, clothD: 0x262248, trim: 0xb89a5a, gold: 0x9fd8ff, white: 0xdff2ff,
    skin: 0xb8bed8, nose: 0xa4aac6, blush: 0xaeaed0, eye: 0x9fd8ff, eyeH: 0xffffff, brow: 0x2a2648, mouth: 0x575080, hair: 0x262248,
    boot: 0x2a2a3a, sole: 0x141420, leather: 0x3a3a52, pants: 0x262248,
    steel: 0x5a6478, steelD: 0x2e3444, steelL: 0x9aa6bc, chain: 0x48506a, wood: 0x3a3a52, iron: 0x2e3444,
  },
  burster: {
    cloth: 0x2a2220, clothD: 0x141010, trim: 0xff6a1a, gold: 0xffa040, white: 0xffd890,
    skin: 0xc8b8a8, nose: 0xb4a494, blush: 0xd09070, eye: 0xff8a2a, eyeH: 0xfff0c0, brow: 0x1a1414, mouth: 0x7a2a18, hair: 0x141010,
    boot: 0x1e1818, sole: 0x0c0a0a, leather: 0x3a2a22, pants: 0x1e1818,
    steel: 0x8a5a3a, steelD: 0x4a2e1e, steelL: 0xff9a4a, chain: 0x6a4430, wood: 0x3a2a22, iron: 0x2a1e18,
  },
  keeper: {
    cloth: 0x5f7a3e, clothD: 0x34462a, trim: 0x2a2a24, gold: 0xc8e86a, white: 0xeaffb0,
    skin: 0x8e8a7e, nose: 0x7c786c, blush: 0x8e8a7e, eye: 0xc8e86a, eyeH: 0xf4ffd0, brow: 0x3a3830, mouth: 0x3a3830, hair: 0x4e6a30,
    boot: 0x46443c, sole: 0x24231f, leather: 0x5a5444, pants: 0x34462a,
    steel: 0x8c867c, steelD: 0x56524a, steelL: 0xbab4a8, chain: 0x6c685e, wood: 0x5a5444, iron: 0x46433c,
  },
};
/** the visual team of a mob palette (MOB_TEAM0 + its index), or undefined */
export function mobTeam(pal: string): number | undefined {
  const k = Object.keys(MOB_PALETTES).indexOf(pal);
  return k < 0 ? undefined : MOB_TEAM0 + k;
}

export function palette(team: number, dummy: boolean): Pal {
  if (team >= MOB_TEAM0 && !dummy) {
    const over = Object.values(MOB_PALETTES)[team - MOB_TEAM0];
    if (over) return { ...palette(1, false), ...over };
  }
  const town = team < 0;
  const cloth = dummy ? 0xc8aa63 : hex(town ? TOWN_COLOUR : (TEAM_COLOURS[team] ?? TEAM_COLOURS[0]));
  const clothD = dummy ? 0x8b6f3a : hex(town ? TOWN_DARK : (TEAM_DARK[team] ?? TEAM_DARK[0]));
  return {
    cloth, clothD, trim: scale(clothD, 0.55), gold: 0xe2b04a, white: 0xeef0f2,
    skin: dummy ? 0xd9c08a : 0xf2c6a0, nose: dummy ? 0xc4a46a : 0xe2a984, blush: 0xf0a08a,
    eye: 0x22141a, eyeH: 0xfff6e8, brow: 0x5a2c16, mouth: 0xa34a3c, hair: 0x7a3e1c,
    boot: 0x4e3224, sole: 0x22160f, leather: 0x6a4228, pants: 0x352a36,
    steel: 0xa8b2bc, steelD: 0x5c6670, steelL: 0xd6dde4, chain: 0x7c838c, wood: 0x8a5a30, iron: 0x4a4852,
  };
}

// ------------------------------------------------------------------ part marks

/** the bone a painted grain belongs to (spec 6.2): an infantry bone, or a dummy bone on the dummy */
export type PartMark = BoneName | DummyBoneName;
/** a mark chosen per grain (artist coordinates); null leaves the grain unmarked (row fallback) */
export type MarkFn = (x: number, y: number, z: number) => PartMark | null;

// The row rules of spec 6.2. anim/assign.ts uses the same functions for its fallback (rowBone), so
// a painter's default mark and the fallback cannot drift apart. They live here because voxchars
// imports only types from anim/.

/** legs and body by row: y≤3 foot, ≤14 shin, ≤19 thigh (R at x<0), ≤43 hips, ≤51 spine, else chest */
export const torsoRows = (x: number, y: number, _z: number): BoneName => {
  if (y <= 19) return y <= 3 ? (x < 0 ? 'footR' : 'footL') : y <= 14 ? (x < 0 ? 'shinR' : 'shinL') : x < 0 ? 'thighR' : 'thighL';
  return y <= 43 ? 'hips' : y <= 51 ? 'spine' : 'chest';
};
/** the main (right) arm by row: y≥48 upper arm, ≥41 forearm, else hand */
export const armRows = (_x: number, y: number, _z: number): BoneName => (y >= 48 ? 'upperArmR' : y >= 41 ? 'forearmR' : 'handR');
/** the off (left) arm by row */
export const offRows = (_x: number, y: number, _z: number): BoneName => (y >= 48 ? 'upperArmL' : y >= 41 ? 'forearmL' : 'handL');
/** the dummy's body: the crossed feet (y≤2) on the root, the rest on the post */
export const dummyRows = (_x: number, y: number, _z: number): DummyBoneName => (y <= 2 ? 'root' : 'post');

/** a skirt or tunic hem (guardian, vanguard, ranger, plain, infiltrator): centre column on the hips, the leg cores on the thighs, the rest on the side panels */
export function skirtBone(x: number, _y: number, z: number): BoneName {
  if (x === 0) return 'hips';
  if (Math.abs(x) <= 6 && Math.abs(z) <= 4) return x < 0 ? 'thighR' : 'thighL';
  return x < 0 ? 'skirtR' : 'skirtL';
}
/**
 * a long robe (the casters): centre core on the hips down to the thigh rows (below them its front half
 * rides the front panel and its back half the back one, so a kneel can lower the hips without the core
 * standing in the ground), the leg cores on the legs, front, back and side panels. The front and back
 * panels run round to the sides (all |z| ≥ 3 there), so a side panel is a narrow strip: swung forward or back
 * for a kneel, its back or front edge dips little (fix round 1: ice_field's robe can flare 1.2 rad, not 1.6)
 */
export function robeBone(x: number, y: number, z: number): BoneName {
  const ax = Math.abs(x), az = Math.abs(z);
  if (x === 0 && az <= 4) return y >= 20 ? 'hips' : z >= 0 ? 'skirtF' : 'skirtB';
  if (ax <= 6 && az <= 4) return torsoRows(x, Math.min(y, 19), z);
  if (z + 0.5 >= (ax <= 7 ? 2 : 3)) return 'skirtF';
  if (z + 0.5 <= (ax <= 7 ? -2 : -3)) return 'skirtB';
  return x < 0 ? 'skirtR' : 'skirtL';
}
/** a skirt fill: the hem rows (y≤33) split by skirtBone, above them the body rows */
const skirtRows: MarkFn = (x, y, z) => (y <= 33 ? skirtBone(x, y, z) : torsoRows(x, y, z));
/** a robe fill: the hem rows (y≤33) split by robeBone, above them the body rows */
const robeRows: MarkFn = (x, y, z) => (y <= 33 ? robeBone(x, y, z) : torsoRows(x, y, z));
/** an arm whose cuff (from the sleeve's bottom row HAND_Y + 4 up to `top`) is marked as the forearm */
const cuffRows = (side: -1 | 1, top: number): MarkFn => {
  const rows = side < 0 ? armRows : offRows, fore: BoneName = side < 0 ? 'forearmR' : 'forearmL';
  return (x, y, z) => (y >= HAND_Y + 4 && y <= top ? fore : rows(x, y, z));
};

// ------------------------------------------------------------------ painting

/** A grain grid painted in artist coordinates (bounds inclusive). */
export class Canvas {
  readonly g: VoxGrid;
  /** while true, painted grains are marked as the held weapon (tests check it stays in sight) */
  weapon = false;
  readonly weaponKeys = new Set<string>();
  private cur: PartMark | MarkFn | null = null;
  /** each painted grain's bone, keyed by the grid's flat index */
  private readonly marks = new Map<number, PartMark>();
  constructor(readonly x0: number, readonly x1: number, readonly y0: number, readonly y1: number, readonly z0: number, readonly z1: number) {
    this.g = new VoxGrid(x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1);
  }
  private inside(x: number, y: number, z: number): boolean {
    return x >= this.x0 && x <= this.x1 && y >= this.y0 && y <= this.y1 && z >= this.z0 && z <= this.z1;
  }
  private flat(x: number, y: number, z: number): number {
    const g = this.g;
    return this.x1 - x + g.sx * (y - this.y0 + g.sy * (this.z1 - z));
  }
  /** the bone the next painted grains belong to; a MarkFn is evaluated per grain; null = unmarked (row fallback) */
  part(m: PartMark | MarkFn | null): this {
    this.cur = m;
    return this;
  }
  /** the current mark, so shared painters can restore it */
  get mark(): PartMark | MarkFn | null {
    return this.cur;
  }
  /** the mark of a painted grain (artist coordinates), undefined if unmarked or empty */
  markAt(x: number, y: number, z: number): PartMark | undefined {
    return this.inside(x, y, z) ? this.marks.get(this.flat(x, y, z)) : undefined;
  }
  set(x: number, y: number, z: number, c: number): void {
    if (!this.inside(x, y, z)) return;
    this.g.set(this.x1 - x, y - this.y0, this.z1 - z, c);
    const i = this.flat(x, y, z), m = !c ? null : typeof this.cur === 'function' ? this.cur(x, y, z) : this.cur;
    if (m) this.marks.set(i, m);
    else this.marks.delete(i);
    if (this.weapon) this.weaponKeys.add(`${x},${y},${z}`);
    else if (this.weaponKeys.size) this.weaponKeys.delete(`${x},${y},${z}`);
  }
  /** every filled grain, keyed "x,y,z" in artist coordinates */
  grains(): Map<string, number> {
    const out = new Map<string, number>();
    const g = this.g;
    for (let z = 0; z < g.sz; z++)
      for (let y = 0; y < g.sy; y++)
        for (let x = 0; x < g.sx; x++) {
          const c = g.get(x, y, z);
          if (c) out.set(`${this.x1 - x},${y + this.y0},${this.z1 - z}`, c);
        }
    return out;
  }
  get(x: number, y: number, z: number): number {
    return this.inside(x, y, z) ? this.g.get(this.x1 - x, y - this.y0, this.z1 - z) : 0;
  }
  /** changes a painted grain's colour, keeping its mark and weapon flag (no-op on an empty grain or c = 0) */
  recolour(x: number, y: number, z: number, c: number): void {
    if (c && this.get(x, y, z)) this.g.set(this.x1 - x, y - this.y0, this.z1 - z, c);
  }
  /** a copy with bounds grown to cover (x0..x1, y0..y1, z0..z1) too: grains, marks, weapon keys and the current mark */
  grown(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Canvas {
    const out = new Canvas(Math.min(x0, this.x0), Math.max(x1, this.x1), Math.min(y0, this.y0), Math.max(y1, this.y1), Math.min(z0, this.z0), Math.max(z1, this.z1));
    for (const [k, c] of this.grains()) {
      const [x, y, z] = k.split(',').map(Number);
      out.cur = this.markAt(x, y, z) ?? null;
      out.set(x, y, z, c);
    }
    for (const k of this.weaponKeys) out.weaponKeys.add(k);
    out.cur = this.cur;
    out.weapon = this.weapon;
    return out;
  }
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, c: number): void {
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.set(x, y, z, c);
  }
  /** fn returns a colour, or 0 / null to leave the grain as it is */
  fill(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, fn: (x: number, y: number, z: number) => number | null): void {
    for (let z = z0; z <= z1; z++)
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const c = fn(x, y, z);
          if (c) this.set(x, y, z, c);
        }
  }
  /** ellipsoid around (cx, cy, cz) in grain-centre units (see centre()) */
  ell(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, c: number | ((x: number, y: number, z: number) => number | null)): void {
    this.fill(Math.floor(cx - rx), Math.ceil(cx + rx), Math.floor(cy - ry), Math.ceil(cy + ry), Math.floor(cz - rz), Math.ceil(cz + rz), (x, y, z) => {
      const p = centre(x, y, z);
      const dx = (p[0] - cx) / rx, dy = (p[1] - cy) / ry, dz = (p[2] - cz) / rz;
      if (dx * dx + dy * dy + dz * dz > 1) return null;
      return typeof c === 'function' ? c(x, y, z) : c;
    });
  }
  /** mesh in the Rig frame, with `pivot` (Rig metres) moved to the origin, made of `grain` grains */
  mesh(pivot: V3, coarse: boolean, seed: number, columns = false, grain: number = VOX.charGrain, rows = false): THREE.BufferGeometry {
    const fine = resample(this.g, G, grain);
    const grid = coarse ? coarsen(fine) : fine;
    const origin: V3 = [-(this.x1 + 0.5) * G - pivot[0], this.y0 * G - pivot[1], -(this.z1 + 1) * G - pivot[2]];
    return meshVox(grid, coarse ? grain * 2 : grain, { origin, seed, jitter: 0.05, columns, rows });
  }
}

/**
 * The grid of `src` (grains of `from` m) as grains of `to` m covering the same space from the
 * same corner (nearest grain; the far edge may grow by up to one grain of empty space).
 */
function resample(src: VoxGrid, from: number, to: number): VoxGrid {
  if (Math.abs(from - to) < 1e-9) return src;
  const k = to / from;
  const n = (s: number) => Math.max(1, Math.ceil((s * from) / to - 1e-6));
  const out = new VoxGrid(n(src.sx), n(src.sy), n(src.sz));
  for (let z = 0; z < out.sz; z++) {
    const sz = Math.floor((z + 0.5) * k);
    for (let y = 0; y < out.sy; y++) {
      const sy = Math.floor((y + 0.5) * k);
      for (let x = 0; x < out.sx; x++) {
        const c = src.get(Math.floor((x + 0.5) * k), sy, sz);
        if (c) out.set(x, y, z, c);
      }
    }
  }
  return out;
}

/** grain-centre position in artist units: column x is centred on x, rows and slices on +½ */
export const centre = (x: number, y: number, z: number): V3 => [x, y + 0.5, z + 0.5];
/** artist position (grain-centre units) → Rig metres */
export const toRig = (p: V3): V3 => [-p[0] * G, p[1] * G, -p[2] * G];

/** rounded rectangle test on the grain centre; (cx, cz) the centre, r the corner radius */
export function inRR(x: number, z: number, hw: number, hd: number, r: number, cx = 0, cz = 0): boolean {
  const ax = Math.abs(x - cx), az = Math.abs(z + 0.5 - cz);
  if (ax > hw || az > hd) return false;
  const ex = ax - (hw - r), ez = az - (hd - r);
  return ex <= 0 || ez <= 0 || ex * ex + ez * ez <= r * r;
}

// ------------------------------------------------------------------ shared body

/**
 * The face, shared by every style: grains on the front plane of the head
 * (z = FACE.z), in artist coordinates. Eyes are 2×2 with a 1-grain light;
 * brows stand out one grain, the nose is one grain standing out of the face.
 */
export const FACE = {
  z: 6,
  eyes: [{ x: -4, y: 69, w: 2, h: 2 }, { x: 3, y: 69, w: 2, h: 2 }],
  eyeLights: [{ x: -3, y: 70 }, { x: 4, y: 70 }],
  brows: [{ x0: -5, x1: -3, y: 72 }, { x0: 3, x1: 5, y: 72 }],
  nose: { x: 0, y: 67 },
  mouth: { x0: -1, x1: 1, y: 65 },
  blush: [{ x0: -6, x1: -5, y: 67 }, { x0: 5, x1: 6, y: 67 }],
} as const;

/** top grain row of the bare head */
export const HEAD_TOP = 78;
/** shoulder pivots and hands, artist units (main arm at -x) */
export const ARM_X = 14, SHOULDER_Y = 59, HAND_Y = 37;

/** the head, neck and ears, marked `head` (the canvas's mark is restored) */
export function paintHead(cv: Canvas, P: Pal, angry = false): void {
  const was = cv.mark;
  cv.part('head');
  cv.box(-3, 3, 59, 63, -3, 2, P.skin); // neck
  cv.fill(-7, 7, 63, HEAD_TOP, -7, 6, (x, y, z) => (inRR(x, z, 7, 6.5, y > 75 || y < 65 ? 3 : 2) ? P.skin : null));
  cv.box(-8, -8, 66, 69, -1, 0, P.skin); // ears
  cv.box(8, 8, 66, 69, -1, 0, P.skin);
  const z = FACE.z;
  for (const e of FACE.eyes) cv.box(e.x, e.x + e.w - 1, e.y, e.y + e.h - 1, z, z, P.eye);
  for (const l of FACE.eyeLights) cv.set(l.x, l.y, z, P.eyeH);
  for (const b of FACE.brows) {
    cv.box(b.x0, b.x1, b.y, b.y, z, z + 1, P.brow);
    // the outer two grains a row up: a soft arch, or (angry) the inner end dropped
    if (angry) cv.box(b.x0 < 0 ? b.x1 : b.x0, b.x0 < 0 ? b.x1 : b.x0, b.y - 1, b.y - 1, z + 1, z + 1, P.brow);
    else cv.box(b.x0 < 0 ? b.x0 : b.x0 + 1, b.x0 < 0 ? b.x1 - 1 : b.x1, b.y + 1, b.y + 1, z, z, P.brow);
  }
  cv.set(FACE.nose.x, FACE.nose.y, z + 1, P.nose);
  cv.box(FACE.mouth.x0, FACE.mouth.x1, FACE.mouth.y, FACE.mouth.y, z, z, P.mouth);
  for (const b of FACE.blush) cv.box(b.x0, b.x1, b.y, b.y, z, z, P.blush);
  cv.part(was);
}

/** hair: a cap, the back, sides and a jagged fringe; `top` where a hat starts covering it */
function paintHair(cv: Canvas, P: Pal, top = HEAD_TOP + 1): void {
  const was = cv.mark;
  cv.part('head');
  cv.fill(-9, 9, 64, top, -9, 8, (x, y, z) => {
    const cur = cv.get(x, y, z);
    if (cur) return cur === P.skin && (y >= HEAD_TOP - 1 || z <= -5) ? vary(P.hair, x, y, z) : null;
    if (!inRR(x, z, 8, 7.5, 3)) return null;
    if (y >= 75) return vary(P.hair, x, y, z); // top + fringe
    if (z <= -2 && y >= 64) return vary(P.hair, x, y, z); // back
    if (Math.abs(x) >= 8 && y >= 68) return vary(P.hair, x, y, z); // sides
    return null;
  });
  for (let x = -7; x <= 7; x++) {
    if (x === -6 || x === -2 || x === 3 || x === 6) cv.set(x, 74, 7, P.hair);
    if (x !== -1) cv.set(x, 75, 7, P.hair);
  }
  cv.box(-8, -7, 66, 74, 5, 7, P.hair); // face-framing locks
  cv.box(7, 8, 66, 74, 5, 7, P.hair);
  cv.part(was);
}

/** boots and legs, on the canvas's current mark (the row rules), the greaves on the shins */
function paintLegs(cv: Canvas, P: Pal, greaves = false): void {
  for (const lx of [-6, 1]) {
    cv.box(lx, lx + 5, 0, 0, -4, 5, P.sole);
    cv.box(lx, lx + 5, 1, greaves ? 5 : 9, -4, 4, P.boot);
    cv.box(lx, lx + 5, 1, 3, 5, 5, P.boot);
    if (greaves) {
      // the greaves ride the shin all the way up (y 6-17), not only below the knee row
      const was = cv.mark;
      cv.part(lx < 0 ? 'shinR' : 'shinL');
      cv.fill(lx - 1, lx + 6, 6, 17, -5, 5, (x, y, z) => (inRR(x, z, 3.8, 4.4, 2, lx + 2.5, 0) ? (y === 17 ? P.steelD : vary(P.steel, x, y, z)) : null));
      cv.part(was);
      cv.box(lx + 1, lx + 4, 18, 26, -3, 2, P.chain);
    } else {
      cv.box(lx, lx + 5, 10, 11, -4, 3, P.leather);
      cv.box(lx + 1, lx + 4, 12, 26, -3, 2, P.pants);
    }
  }
}

/** the team emblem as rows of '#', top row first: A a pennant (triangle), B a swallowtail, the town (team < 0) a diamond */
export function emblemMask(team: number): string[] {
  const rows: string[] = [];
  for (let r = 0; r < 7; r++) {
    const d = Math.abs(r - 3);
    if (team < 0) {
      const h = 3 - d;
      rows.push(('.'.repeat(3 - h) + '#'.repeat(2 * h + 2)).padEnd(8, '.'));
      continue;
    }
    const n = team === 0 ? Math.max(1, Math.round(8 * (1 - d / 3.5))) : 7 - Math.max(0, 3 - d);
    rows.push('#'.repeat(n).padEnd(8, '.'));
  }
  return rows;
}

/** stamps the emblem on a front (+z, dir 1) or back (-z, dir -1) plane; x0 the left end seen from that side */
export function paintEmblem(cv: Canvas, team: number, x0: number, top: number, z: number, dir: 1 | -1, c: number, edge: number): void {
  const m = emblemMask(team);
  for (let r = 0; r < m.length; r++)
    for (let k = 0; k < m[r].length; k++) {
      if (m[r][k] !== '#') continue;
      cv.set(x0 + k * dir, top - r, z, c);
    }
  // a dark line under it, so it reads against light cloth too
  for (let k = 0; k < 8; k++) if (m[6][k] === '#') cv.set(x0 + k * dir, top - 7, z, edge);
}

/** a sleeve and a big hand; side -1 the main (right) arm, +1 the off arm */
export function paintArm(cv: Canvas, side: -1 | 1, sleeve: (x: number, y: number, z: number) => number, hand: number): void {
  const cx = side * ARM_X;
  cv.fill(cx - 3, cx + 3, HAND_Y + 4, SHOULDER_Y + 1, -4, 3, (x, y, z) => (inRR(x, z, 3.4, 3.6, 2, cx, 0) ? sleeve(x, y, z) : null));
  cv.fill(cx - 2, cx + 2, HAND_Y - 3, HAND_Y + 3, -3, 2, (x, y, z) => (inRR(x, z, 2.5, 3, 1, cx, 0) ? hand : null));
}

/** a straight blade-like run from (hx, hy, hz) along the (dy, dz) direction; c(t) the colour at step t (0 = skip) */
function paintRun(cv: Canvas, hx: number, hy: number, hz: number, dy: number, dz: number, t0: number, t1: number, half: number, c: (t: number) => number): void {
  for (let t = t0; t <= t1; t += 0.5) {
    const col = c(Math.floor(t));
    if (!col) continue;
    const y = Math.round(hy + t * dy), z = Math.round(hz + t * dz);
    cv.box(hx - half, hx + half, y, y, z, z, col);
  }
}

const pivot = (side: -1 | 1): V3 => toRig([side * ARM_X, SHOULDER_Y + 0.5, 0]);

// ------------------------------------------------------------------ styles

export interface Paint {
  torso: Canvas;
  arm: Canvas;
  off: Canvas;
  /** a staff upright through the main hand, and its glowing head (artist `at`) */
  staff?: { cv: Canvas; glow?: { cv: Canvas; at: V3; colour: string } };
}

/**
 * Steps along p + t·d (t0..t1, half-grain steps). spec(t) gives the colour and the half sizes of
 * the box painted there (0 → 1 grain, ½ → 2, 1 → 3), or null to skip.
 */
export function sweep(cv: Canvas, p: V3, d: V3, t0: number, t1: number, spec: (t: number) => [number, number, number, number] | null): void {
  for (let t = t0; t <= t1; t += 0.5) {
    const s = spec(t);
    if (!s) continue;
    const [c, hx, hy, hz] = s;
    const x = Math.round(p[0] + t * d[0]), y = Math.round(p[1] + t * d[1]), z = Math.round(p[2] + t * d[2]);
    cv.box(x - Math.floor(hx), x + Math.ceil(hx), y - Math.floor(hy), y + Math.ceil(hy), z - Math.floor(hz), z + Math.ceil(hz), c);
  }
}

/** a round tube along the points (grain-centre units), radius r(u) with u 0..1 along it */
export function tube(cv: Canvas, pts: V3[], r: (u: number) => number, c: (u: number, x: number, y: number, z: number) => number): void {
  const n = pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[i + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * 2));
    for (let k = 0; k <= steps; k++) {
      const f = k / steps, u = (i + f) / n;
      const q: V3 = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
      const rr = r(u);
      cv.ell(q[0], q[1], q[2], rr, rr, rr, (x, y, z) => c(u, x, y, z));
    }
  }
}

/** the plain body (an actor whose style is not known yet): tunic, short hair, a rod in the hand */
function paintPlain(P: Pal, team: number): Paint {
  const torso = new Canvas(-14, 14, 0, 82, -10, 10).part(torsoRows);
  paintLegs(torso, P);
  torso.part(skirtRows); // the tunic
  torso.fill(-13, 13, 20, 46, -10, 9, (x, y, z) => {
    if (!inRR(x, z, 10.5 + (46 - y) * 0.06, 7.2, 3)) return null;
    if (y <= 21) return P.trim;
    return vary(P.cloth, x, y, z);
  });
  torso.part(torsoRows);
  torso.fill(-12, 12, 44, 46, -9, 8, (x, y, z) => (inRR(x, z, 11, 7.8, 3) ? P.leather : null));
  torso.fill(-10, 10, 47, 60, -8, 7, (x, y, z) => (inRR(x, z, 10, 7, 2.5) ? vary(P.cloth, x, y, z) : null));
  torso.fill(-10, 10, 58, 60, -8, 7, (x, y, z) => (torso.get(x, y, z) && inRR(x, z, 10, 7, 2.5) && !inRR(x, z, 8, 5, 2) ? P.clothD : null));
  paintEmblem(torso, team, 2, 56, 7, 1, P.white, P.clothD);
  paintEmblem(torso, team, -2, 56, -8, -1, P.white, P.clothD);
  paintHead(torso, P);
  paintHair(torso, P);
  const sleeve = (x: number, y: number, z: number) => (y <= HAND_Y + 5 ? P.clothD : vary(P.cloth, x, y, z));
  const arm = new Canvas(-20, -8, 20, 62, -8, 24).part('weaponR');
  arm.weapon = true;
  paintRun(arm, -ARM_X, HAND_Y, 0, -0.45, 0.89, -3, 18, 1, (t) => (t < 16 ? P.wood : P.iron));
  arm.weapon = false;
  arm.part(armRows);
  paintArm(arm, -1, sleeve, P.skin);
  const off = new Canvas(8, 20, 30, 62, -8, 8).part(offRows);
  paintArm(off, 1, sleeve, P.skin);
  return { torso, arm, off };
}

function paintGuardian(P: Pal, team: number): Paint {
  const torso = new Canvas(-21, 21, 0, 92, -16, 12).part(torsoRows);
  paintLegs(torso, P, true);
  // mail skirt
  torso.part(skirtRows);
  torso.fill(-13, 13, 22, 44, -10, 9, (x, y, z) => (inRR(x, z, 10.5 + (44 - y) * 0.06, 7.6, 3) ? vary(P.chain, x, y, z, 0.78, 0.4) : null));
  // breastplate and belt
  torso.part(torsoRows);
  torso.fill(-11, 11, 45, 60, -9, 8, (x, y, z) => (inRR(x, z, 10.4, 7.6, 3) ? vary(P.steel, x, y, z) : null));
  torso.fill(-11, 11, 45, 47, -9, 8, (x, y, z) => (inRR(x, z, 10.9, 8.1, 3) ? P.leather : null));
  torso.box(-1, 1, 45, 47, 9, 9, P.gold);
  // tabard panels front and back, white edged, with the emblem on the chest and back
  torso.part(skirtRows);
  for (const z of [9, -10]) {
    torso.fill(-7, 7, 22, 60, z, z, (x, y) => (x === -7 || x === 7 || y === 22 ? P.white : vary(P.cloth, x, y, z, 0.9)));
  }
  torso.part(torsoRows);
  paintEmblem(torso, team, -3, 57, 9, 1, P.white, P.clothD);
  paintEmblem(torso, team, 3, 57, -10, -1, P.white, P.clothD);
  // pauldrons
  torso.part('chest');
  for (const s of [-1, 1]) torso.ell(s * 13, 59, 0.5, 6.2, 4.8, 6.4, (x, y, z) => (y <= 56 ? P.cloth : vary(P.steelL, x, y, z, 0.9)));
  torso.part(torsoRows);
  paintHead(torso, P, true);
  // helmet: a shell with a face opening and a nasal guard, a crest in the team colour
  torso.part('head');
  torso.fill(-10, 10, 62, 84, -10, 9, (x, y, z) => {
    if (torso.get(x, y, z) && !(y >= 75 || z <= -4)) return null;
    if (!inRR(x, z, 9.2, 9, 4)) return null;
    if (y > 81) return null;
    const open = z >= 4 && y >= 63 && y <= 73 && Math.abs(x) <= 6;
    if (open) return null;
    if (y < 64 && z > -6) return null;
    if (y === 74 && z >= 4) return P.steelD; // brow ridge
    return y <= 65 ? P.steelD : vary(P.steel, x, y, z);
  });
  torso.fill(-9, 9, 81, 83, -9, 8, (x, y, z) => (inRR(x, z, 8 - (y - 81) * 1.7, 7.8 - (y - 81) * 1.7, 3) ? P.steel : null));
  torso.box(0, 0, 66, 73, 8, 8, P.steelD); // nasal guard
  torso.box(-9, -8, 63, 71, 3, 7, P.steel); // cheek guards
  torso.box(8, 9, 63, 71, 3, 7, P.steel);
  torso.fill(-1, 1, 82, 90, -13, 7, (x, y, z) => {
    const top = 89.5 - Math.abs(z + 2.5) * 0.38;
    if (y > top) return null;
    return y >= top - 1 ? P.white : vary(P.cloth, x, y, z, 0.9);
  });

  // main arm: steel vambrace, mail sleeve, gauntlet; a short broad sword held forward
  const arm = new Canvas(-22, -6, 18, 64, -8, 36).part(armRows);
  paintArm(arm, -1, (x, y, z) => (y < HAND_Y + 9 ? vary(P.steel, x, y, z) : vary(P.chain, x, y, z, 0.78, 0.4)), P.leather);
  const hx = -ARM_X, dy = -0.45, dz = 0.89;
  arm.weapon = true;
  arm.part('weaponR');
  paintRun(arm, hx, HAND_Y, 0, dy, dz, -6, -1, 0, () => 0x3a2618); // grip
  arm.box(hx - 1, hx + 1, Math.round(HAND_Y - 6 * dy), Math.round(HAND_Y - 6 * dy) + 1, Math.round(-6 * dz) - 1, Math.round(-6 * dz), P.gold); // pommel
  paintRun(arm, hx, HAND_Y, 0, dy, dz, 4, 5, 5, () => P.gold); // crossguard
  for (let t = 6; t <= 30; t += 0.5) {
    const y = Math.round(HAND_Y + t * dy), z = Math.round(t * dz);
    const half = t > 28 ? 0 : t > 26 ? 1 : 2;
    arm.box(hx - half, hx + half, y, y + 1, z, z, Math.abs(Math.round(t)) % 7 === 0 ? P.steel : P.steelL);
    if (half === 2) arm.box(hx, hx, y, y + 1, z, z, P.steel); // fuller
  }
  arm.weapon = false;
  arm.part(armRows);

  // off arm: the big shield in the team colour with a white chevron, a steel rim and boss
  const off = new Canvas(4, 36, 14, 66, -8, 16).part(offRows);
  paintArm(off, 1, (x, y, z) => (y < HAND_Y + 9 ? vary(P.steel, x, y, z) : vary(P.chain, x, y, z, 0.78, 0.4)), P.leather);
  const sx0 = 9, sx1 = 33, sy0 = 20, sy1 = 62, sz = 11;
  off.box(ARM_X - 1, ARM_X + 1, HAND_Y - 2, HAND_Y + 3, 3, sz - 1, P.leather); // grip strap from the fist to the shield
  off.weapon = true;
  off.part('weaponL');
  off.fill(sx0, sx1, sy0, sy1, sz, sz + 1, (x, y, z) => {
    const cx = (sx0 + sx1) / 2, cy = (sy0 + sy1 + 1) / 2;
    const u = (x - cx) / ((sx1 - sx0 + 1) / 2), v = (y + 0.5 - cy) / ((sy1 - sy0 + 1) / 2);
    const w = v > -0.2 ? 1 : Math.sqrt(Math.max(0, 1 - ((v + 0.2) / 0.8) ** 2)) * 0.9 + 0.1 * (v + 1);
    if (Math.abs(u) > w) return null;
    if (z === sz) return P.clothD;
    if (Math.abs(u) > w - 0.12 || v > 0.9) return vary(P.steelL, x, y, z, 0.9);
    if (Math.abs(v - 0.1 - Math.abs(u) * 0.75) < 0.12) return P.white;
    return vary(P.cloth, x, y, z, 0.92);
  });
  off.ell(21, 45, sz + 2.5, 3.2, 3.2, 1.8, P.steelL); // boss
  off.weapon = false;
  off.part(offRows);
  return { torso, arm, off };
}

function paintPyromancer(P: Pal, team: number): Paint {
  const torso = new Canvas(-16, 16, 0, 106, -28, 16).part(torsoRows);
  paintLegs(torso, P);
  // robe skirt, flared, with a gold-edged front opening
  torso.part(robeRows);
  torso.fill(-16, 16, 16, 46, -12, 11, (x, y, z) => {
    const hw = 11 + (46 - y) * 0.13, hd = 7 + (46 - y) * 0.06;
    if (!inRR(x, z, hw, hd, 3)) return null;
    const front = z + 0.5 > hd - 1.2;
    if (y <= 17) return P.trim;
    if (y === 18) return P.gold;
    if (front && Math.abs(x) === 3 && y < 45) return P.gold;
    if (front && Math.abs(x) < 3 && y < 36) return P.trim;
    return vary(P.cloth, x, y, z);
  });
  torso.part(torsoRows);
  torso.fill(-12, 12, 44, 46, -9, 8, (x, y, z) => (inRR(x, z, 11.5, 7.8, 3) ? P.leather : null));
  torso.box(-1, 1, 44, 46, 8, 8, P.gold);
  torso.box(9, 12, 38, 44, -2, 3, P.leather); // pouch
  torso.box(10, 11, 43, 43, 4, 4, P.gold);
  // body: V neckline, a sash from the left hip to the right shoulder
  torso.fill(-11, 11, 47, 60, -8, 7, (x, y, z) => {
    if (!inRR(x, z, y > 53 ? 10.3 : 9.8, 7, 2.5)) return null;
    const ax = Math.abs(x);
    const front = z >= 5;
    if (front && y >= 55 && ax < (y - 54) * 0.55) return P.skin;
    if (front && y >= 54 && ax < (y - 53) * 0.55 + 1) return P.trim;
    if (Math.abs(x + (y - 49) * 0.9) < 1.7 && (z >= 5 || z <= -7)) return P.gold;
    return vary(P.cloth, x, y, z);
  });
  paintEmblem(torso, team, 2, 54, 7, 1, P.white, P.clothD);
  // short ragged back cape, the emblem on it
  torso.part(robeRows);
  torso.fill(-9, 9, 30, 58, -9, -9, (x, y) => (y < 31 + (hash(x, 0, 7) < 0.4 ? 1 : 0) ? null : y <= 32 ? P.trim : vary(P.clothD, x, y, -9)));
  torso.part(torsoRows);
  paintEmblem(torso, team, 3, 52, -10, -1, P.white, P.trim);
  // shoulder mantle
  torso.fill(-15, 15, 55, 63, -11, 10, (x, y, z) => {
    if (torso.get(x, y, z)) return null;
    if (!inRR(x, z, 13.5 - (y - 55) * 0.4, 9 - (y - 55) * 0.22, 3.5)) return null;
    return y === 55 ? P.gold : vary(P.clothD, x, y, z);
  });
  paintHead(torso, P);
  paintHair(torso, { ...P, hair: 0xc8561e });
  // wide-brim pointed hat in the team colour, a gold band, the tip bent back
  torso.part('head');
  torso.fill(-14, 14, 76, 78, -14, 13, (x, y, z) => {
    const r = Math.hypot(x, z + 0.5);
    if (r > 12.6) return null;
    const yb = r > 10.2 ? 76 : 77;
    if (y === yb) return vary(P.clothD, x, y, z);
    if (y === yb + 1 && r < 11.4 && r > 10.2) return P.clothD;
    return null;
  });
  for (let y = 77; y <= 103; y++) {
    const t = (y - 77) / 26;
    const rad = 8.6 * (1 - t) + 0.8;
    const cz = -Math.pow(Math.max(0, t - 0.45), 1.6) * 12;
    torso.fill(-11, 11, y, y, -28, 11, (x, yy, z) => {
      if (Math.hypot(x, z + 0.5 - cz) > rad) return null;
      if (y <= 78) return P.trim;
      if (y <= 81) return vary(P.gold, x, yy, z);
      if (y === 82) return P.trim;
      return vary(P.cloth, x, yy, z);
    });
  }

  const sleeve = (x: number, y: number, z: number) => (y <= HAND_Y + 3 ? P.trim : y === HAND_Y + 4 ? P.gold : vary(P.cloth, x, y, z));
  const arm = new Canvas(-20, -8, 30, 62, -6, 6).part(cuffRows(-1, HAND_Y + 4));
  paintArm(arm, -1, sleeve, P.skin);
  const off = new Canvas(8, 20, 30, 62, -6, 6).part(cuffRows(1, HAND_Y + 4));
  paintArm(off, 1, sleeve, P.skin);

  // staff through the main hand, upright: wraps, an iron collar and four prongs cradling the orb
  const sx = -ARM_X, sz = -1;
  const staff = new Canvas(-24, -4, 0, 112, -11, 9).part('weaponR');
  staff.box(sx - 1, sx + 1, 0, 97, sz - 1, sz + 1, P.wood);
  for (let y = 0; y <= 97; y++) if (hash(sx, y, 3) < 0.25) staff.box(sx - 1, sx + 1, y, y, sz - 1, sz + 1, 0x6a4020);
  for (const wy of [14, 15, 62, 63, 64, 90, 91]) staff.box(sx - 2, sx + 2, wy, wy, sz - 2, sz + 2, P.leather);
  staff.box(sx - 2, sx + 2, 95, 97, sz - 2, sz + 2, P.iron);
  const oy = 106.5;
  for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    for (let t = 0; t <= 15; t++) {
      const y = 97 + t;
      const r = t < 7 ? 1.5 + t * 0.85 : 7.5 - (t - 7) * 0.7;
      const x = Math.round(sx + dx * r * 0.72), z = Math.round(sz + dz * r * 0.72);
      staff.set(x, y, z, P.iron);
      staff.set(x, y + 1, z, P.iron);
    }
  }
  const glowCv = new Canvas(-24, -4, 96, 124, -11, 9);
  const R = 6.4;
  const ocx = sx, ocz = sz + 0.5;
  glowCv.ell(ocx, oy, ocz, R, R, R, (x, y, z) => {
    const p = centre(x, y, z);
    const d = Math.hypot(p[0] - ocx, p[1] - oy, p[2] - ocz);
    return d < 2.8 ? 0xfff4c0 : d < 4.6 ? 0xffb43c : 0xff5e16;
  });
  for (let i = 0; i < 80; i++) {
    const h = hash(i, 3, 9), a = hash(i, 5, 1) * Math.PI * 2;
    const y = Math.floor(oy + R - 1 + h * 11);
    const rr = (1 - h) * 3.6 * hash(i, 8, 2);
    const x = Math.round(sx + Math.cos(a) * rr), z = Math.round(sz + Math.sin(a) * rr);
    if (!glowCv.get(x, y, z)) glowCv.set(x, y, z, h < 0.45 ? 0xffd24a : 0xff8a1e);
  }
  return { torso, arm, off, staff: { cv: staff, glow: { cv: glowCv, at: [ocx, oy, ocz], colour: '#ff8a3a' } } };
}

/** a sleeve of cloth with a leather bracer from the wrist up `bracer` rows */
const bracerSleeve = (P: Pal, cloth: number, bracer = 9) => (x: number, y: number, z: number) =>
  y <= HAND_Y + bracer ? (y === HAND_Y + bracer || y === HAND_Y + 5 ? P.trim : vary(P.leather, x, y, z)) : vary(cloth, x, y, z);

function paintVanguard(P: Pal, team: number): Paint {
  const torso = new Canvas(-23, 23, 0, 86, -12, 12).part(torsoRows);
  paintLegs(torso, P);
  // heavy skirt in the dark team colour, leather hem
  torso.part(skirtRows);
  torso.fill(-14, 14, 20, 40, -10, 9, (x, y, z) => {
    if (!inRR(x, z, 11 + (40 - y) * 0.09, 7.8, 3)) return null;
    return y <= 22 ? P.leather : vary(P.clothD, x, y, z);
  });
  // broad belt with an iron buckle
  torso.part(torsoRows);
  torso.fill(-13, 13, 39, 43, -10, 9, (x, y, z) => (inRR(x, z, 12, 8.4, 3) ? (y === 39 || y === 43 ? P.trim : P.leather) : null));
  torso.box(-2, 2, 39, 43, 9, 9, P.iron);
  torso.box(-1, 1, 40, 42, 9, 9, P.leather);
  // jerkin in the team colour, a baldric from the left hip to the right shoulder
  torso.fill(-12, 12, 44, 59, -9, 8, (x, y, z) => {
    if (!inRR(x, z, 11.4, 7.8, 3)) return null;
    if (Math.abs(x - (7 - (y - 44))) < 1.6 && (z >= 6 || z <= -8)) return P.leather;
    return vary(P.cloth, x, y, z);
  });
  paintEmblem(torso, team, -10, 56, 8, 1, P.white, P.clothD);
  paintEmblem(torso, team, -2, 56, -9, -1, P.white, P.clothD);
  // fur collar
  torso.fill(-10, 10, 58, 62, -9, 8, (x, y, z) => (inRR(x, z, 9.4, 7.8, 3) && !inRR(x, z, 5, 4, 2) ? vary(0x7a5634, x, y, z, 0.78, 0.45) : null));
  // big layered steel pauldrons with gold rivets
  torso.part('chest');
  for (const s of [-1, 1]) {
    torso.ell(s * 15, 56.5, 0.5, 7.8, 3.4, 7.2, (x, y, z) => (y < 55 ? null : y === 55 ? P.steelD : vary(P.steel, x, y, z)));
    torso.ell(s * 14, 61, 0.5, 8, 5, 7.6, (x, y, z) => (y < 58 ? null : y === 58 ? P.steelD : vary(P.steelL, x, y, z, 0.9)));
    torso.box(s * 14, s * 14, 65, 65, 0, 0, P.gold);
    torso.box(s * 19, s * 19, 61, 61, 5, 5, P.gold);
  }
  torso.part(torsoRows);
  paintHead(torso, P, true);
  const hair = 0x4a2a16;
  paintHair(torso, { ...P, hair });
  // short spiky hair on top, the headband and its hanging ends
  torso.part('head');
  torso.fill(-7, 7, 79, 82, -7, 6, (x, y, z) => {
    if (!inRR(x, z, 7, 6.5, 3)) return null;
    const h = hash(x, 5, z);
    return y <= 79 + Math.floor(h * 4) - (z > 3 ? 2 : 0) ? vary(hair, x, y, z) : null;
  });
  // headband (hachigane): a cloth band round the forehead with a steel plate, its ends hanging at the back
  torso.fill(-9, 9, 74, 76, -9, 8, (x, y, z) => (inRR(x, z, 8.6, 8.1, 3) && !inRR(x, z, 7.2, 6.7, 2) ? P.clothD : null));
  torso.fill(-5, 5, 73, 77, 8, 9, (x, y, z) => (z === 9 && (y === 73 || y === 77 || Math.abs(x) === 5) ? null : Math.abs(x) === 5 || y === 73 || y === 77 ? P.steelD : P.steelL));
  for (const s of [-1, 1])
    for (let y = 62; y <= 74; y++) {
      const x = s * (2 + Math.round((74 - y) * 0.15));
      torso.box(Math.min(x, x + s), Math.max(x, x + s), y, y, -10, -10, P.clothD);
    }

  // main arm: a two-handed great axe held forward and down like the other weapons (the poses swing a
  // weapon held that way back over the shoulder), the bearded blade outward beside the body
  const arm = new Canvas(-44, -4, 4, 66, -14, 40).part(armRows);
  const dl = Math.hypot(0.25, 0.45, 0.86);
  const d: V3 = [-0.25 / dl, -0.45 / dl, 0.86 / dl];
  // outward (-x) made square to the haft: the blade's broad side faces front and back
  const od = -d[0];
  const ol = Math.hypot(-1 + od * d[0], od * d[1], od * d[2]);
  const o: V3 = [(-1 + od * d[0]) / ol, (od * d[1]) / ol, (od * d[2]) / ol];
  const h0: V3 = [-ARM_X, HAND_Y, 0];
  arm.weapon = true;
  arm.part('weaponR');
  sweep(arm, h0, d, -14, 36, (t) => {
    if (t < -12) return [P.iron, 1, 1, 0];
    if (t > 33) return [t > 35 ? P.steelL : P.steelD, 0, 0, 0];
    if (t >= -3 && t <= 3) return [P.leather, 1, 1, 0];
    return [vary(P.wood, 0, Math.round(t), 0, 0.8, 0.3), 1, 1, 0];
  });
  // the blade, painted along the haft (s) and outward (k ≥ 0) or back (the spike, k < 0), two grains thick
  const tc = 25;
  const at = (s: number, k: number): V3 => [0, 1, 2].map((i) => Math.round(h0[i] + (tc + s) * d[i] + k * o[i])) as V3;
  for (let s = -16; s <= 16; s += 0.5)
    for (let k = -6; k <= 19; k += 0.5) {
      let c: number;
      if (k < 1.5) {
        if (k > -2 || Math.abs(s) > 2.5 + (k + 2) * 0.45) continue;
        c = P.steelD;
      } else {
        const kk = k - 1;
        const lim = 18 - 3 * (s / 16) ** 2;
        if (kk > lim || Math.abs(s) > 4 + kk * 0.6) continue;
        c = kk > lim - 2 ? P.steelL : kk <= 2 ? P.steelD : vary(P.steel, Math.round(k), Math.round(s), 0, 0.9);
      }
      const [x, y, z] = at(s, k);
      arm.box(x, x, y, y + 1, z, z, c);
    }
  arm.weapon = false;
  arm.part(armRows);
  paintArm(arm, -1, bracerSleeve(P, P.cloth), P.skin);
  const off = new Canvas(8, 20, 30, 62, -6, 6).part(offRows);
  paintArm(off, 1, bracerSleeve(P, P.cloth), P.skin);
  return { torso, arm, off };
}

function paintFrostbinder(P: Pal, team: number): Paint {
  const fur = (x: number, y: number, z: number) => vary(0xeef2f4, x, y, z, 0.86, 0.4);
  const silver = 0xc8d6e2;
  const torso = new Canvas(-18, 18, 0, 92, -14, 14).part(torsoRows);
  paintLegs(torso, P);
  // long robe to the ankles, fur hem, silver trim down the front
  torso.part(robeRows);
  torso.fill(-16, 16, 4, 46, -12, 11, (x, y, z) => {
    const hw = 10.5 + (46 - y) * 0.1, hd = 7 + (46 - y) * 0.05;
    if (!inRR(x, z, hw, hd, 3)) return null;
    if (y <= 6) return fur(x, y, z);
    if (z + 0.5 > hd - 1.2 && Math.abs(x) === 2) return silver;
    return vary(P.cloth, x, y, z);
  });
  torso.part(torsoRows);
  torso.fill(-12, 12, 44, 46, -9, 8, (x, y, z) => (inRR(x, z, 11.5, 7.8, 3) ? P.clothD : null));
  torso.box(-1, 1, 44, 46, 8, 8, 0x7ad8ff); // ice gem buckle
  torso.fill(-11, 11, 47, 60, -8, 7, (x, y, z) => (inRR(x, z, y > 53 ? 10.3 : 9.8, 7, 2.5) ? vary(P.cloth, x, y, z) : null));
  paintEmblem(torso, team, 2, 55, 7, 1, P.white, P.clothD);
  paintEmblem(torso, team, -2, 55, -8, -1, P.white, P.clothD);
  // fur capelet
  torso.fill(-15, 15, 56, 62, -11, 10, (x, y, z) => {
    if (torso.get(x, y, z) && inRR(x, z, 9, 6, 2)) return null;
    return inRR(x, z, 13.4 - (y - 56) * 0.5, 9.2 - (y - 56) * 0.25, 3.5) ? fur(x, y, z) : null;
  });
  paintHead(torso, P);
  paintHair(torso, { ...P, hair: 0xb6c6dc });
  // hood in the dark team colour with a thick fur rim round the face and a soft point at the back
  torso.part('head');
  torso.fill(-11, 11, 60, 90, -14, 10, (x, y, z) => {
    const top = Math.max(0, y - 79);
    const hw = 10.2 - top * 1.5, hd = 9.6 - top * 1.1, cz = -top * 0.8;
    if (hw < 0.8 || !inRR(x, z, hw, hd, Math.min(4, hw), 0, cz)) return null;
    const face = z + 0.5 > 2;
    if (face && Math.abs(x) <= 6.5 && y >= 62 && y <= 76) return null; // the face opening
    if (face && Math.abs(x) <= 8.6 && y >= 60 && y <= 78) return fur(x, y, z); // the fur rim
    if (torso.get(x, y, z) && !(y >= 76 || z <= -5)) return null;
    return vary(P.clothD, x, y, z, 0.9);
  });
  const sleeve = (x: number, y: number, z: number) => (y <= HAND_Y + 5 ? fur(x, y, z) : vary(P.cloth, x, y, z));
  const arm = new Canvas(-20, -8, 30, 62, -6, 6).part(cuffRows(-1, HAND_Y + 5));
  paintArm(arm, -1, sleeve, P.skin);
  const off = new Canvas(8, 20, 30, 62, -6, 6).part(cuffRows(1, HAND_Y + 5));
  paintArm(off, 1, sleeve, P.skin);

  // staff: pale wood with silver bands, a silver claw holding the ice crystal
  const sx = -ARM_X, sz = -1;
  const staff = new Canvas(-24, -4, 0, 100, -11, 9).part('weaponR');
  staff.box(sx - 1, sx + 1, 0, 92, sz - 1, sz + 1, 0xcbb994);
  for (let y = 0; y <= 92; y++) if (hash(sx, y, 4) < 0.22) staff.box(sx - 1, sx + 1, y, y, sz - 1, sz + 1, 0xa8956c);
  for (const wy of [14, 15, 62, 63, 64, 88, 89]) staff.box(sx - 2, sx + 2, wy, wy, sz - 2, sz + 2, silver);
  for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]])
    for (let t = 0; t <= 6; t++) staff.set(sx + dx * (1 + Math.round(t * 0.4)), 92 + t, sz + dz * (1 + Math.round(t * 0.4)), silver);
  const glowCv = new Canvas(-24, -4, 88, 124, -11, 9);
  const cy = 106, cz = sz + 0.5;
  /** a hexagonal-ish double point: |dy|/h + r/rad ≤ 1 */
  const crystal = (ox: number, oy: number, h: number, rad: number, lean: number) =>
    glowCv.fill(Math.floor(ox - rad - h * Math.abs(lean)) - 1, Math.ceil(ox + rad + h * Math.abs(lean)) + 1, Math.floor(oy - h), Math.ceil(oy + h), sz - 6, sz + 6, (x, y, z) => {
      const p = centre(x, y, z);
      const dy = p[1] - oy, dx = p[0] - (ox + dy * lean), dz = p[2] - cz;
      const r = Math.max(Math.abs(dx), Math.abs(dz), (Math.abs(dx) + Math.abs(dz)) * 0.75);
      const f = Math.abs(dy) / h + r / rad;
      if (f > 1) return null;
      return f < 0.45 ? 0xf2ffff : f < 0.8 ? 0xa8e8ff : 0x5cc4ee;
    });
  crystal(sx, cy, 12, 4.2, 0);
  crystal(sx - 4, cy - 5, 5, 2.2, -0.35);
  crystal(sx + 4, cy - 6, 4.5, 2, 0.35);
  return { torso, arm, off, staff: { cv: staff, glow: { cv: glowCv, at: [sx, cy, cz], colour: '#9fe0ff' } } };
}

function paintRanger(P: Pal, team: number): Paint {
  const torso = new Canvas(-16, 16, 0, 104, -16, 14).part(torsoRows);
  paintLegs(torso, P);
  // tunic in the team colour, slit at the sides
  torso.part(skirtRows);
  torso.fill(-13, 13, 22, 44, -10, 9, (x, y, z) => {
    if (!inRR(x, z, 10.5 + (44 - y) * 0.07, 7.4, 3)) return null;
    if (Math.abs(x) >= 10 && y < 34) return null;
    return y <= 23 ? P.clothD : vary(P.cloth, x, y, z);
  });
  torso.part(torsoRows);
  torso.fill(-12, 12, 41, 43, -9, 8, (x, y, z) => (inRR(x, z, 11.2, 7.9, 3) ? P.leather : null));
  torso.box(-1, 1, 41, 43, 8, 8, P.gold);
  torso.box(9, 12, 34, 40, 1, 5, P.leather); // pouch
  torso.fill(-11, 11, 44, 59, -8, 7, (x, y, z) => {
    if (!inRR(x, z, y > 52 ? 10.3 : 9.8, 7, 2.5)) return null;
    // the quiver strap from the right shoulder to the left hip
    if (Math.abs(x - (-8 + (60 - y) * 0.8)) < 1.4 && (z >= 5 || z <= -7)) return P.leather;
    return vary(P.cloth, x, y, z);
  });
  paintEmblem(torso, team, -9, 52, 7, 1, P.white, P.clothD);
  paintEmblem(torso, team, 8, 52, -8, -1, P.white, P.clothD);
  // short mantle with a leaf-cut edge
  torso.fill(-14, 14, 54, 62, -11, 10, (x, y, z) => {
    if (torso.get(x, y, z) && inRR(x, z, 9, 6, 2)) return null;
    if (!inRR(x, z, 12.8 - (y - 54) * 0.4, 8.8 - (y - 54) * 0.2, 3.5)) return null;
    if (y === 54 && hash(x, 1, z) < 0.45) return null;
    return vary(P.clothD, x, y, z);
  });
  // quiver on the back, its mouth over the right shoulder, five fletched arrows in it (the prop bone)
  torso.part('prop');
  const qa: V3 = [4, 28, -12], qb: V3 = [-8, 64, -12];
  const qd: V3 = [qb[0] - qa[0], qb[1] - qa[1], 0], ql = Math.hypot(qd[0], qd[1]);
  torso.fill(-14, 10, 23, 69, -16, -7, (x, y, z) => {
    const p = centre(x, y, z);
    const t = ((p[0] - qa[0]) * qd[0] + (p[1] - qa[1]) * qd[1]) / (ql * ql);
    if (t < 0 || t > 1) return null;
    const ex = p[0] - (qa[0] + qd[0] * t), ey = p[1] - (qa[1] + qd[1] * t), ez = p[2] - qa[2];
    if (Math.hypot(ex, ey, ez) > 3.9) return null;
    return t < 0.06 || t > 0.93 ? P.gold : t > 0.84 && t < 0.88 ? P.gold : vary(0x8a3a22, x, y, z);
  });
  const u: V3 = [qd[0] / ql, qd[1] / ql, 0];
  for (const [i, [ox, oz]] of ([[-1, -1], [1, 0], [0, 1], [-1, 1], [1, -2]] as const).entries()) {
    const lift = 6 + (i % 3) * 2;
    sweep(torso, [qb[0] + ox, qb[1] + 0.5, qb[2] + oz], u, 0, lift + 7, (t) =>
      t < lift ? [P.wood, 0, 0, 0] : [i % 2 ? P.white : P.cloth, 0.5, 0, 0]);
  }
  torso.part(torsoRows);
  paintHead(torso, P);
  const hair = 0xa8642a;
  paintHair(torso, { ...P, hair });
  // feathered hunter's cap: a peak in front, a point at the back, a long feather on the left
  torso.part('head');
  torso.fill(-10, 10, 76, 86, -16, 12, (x, y, z) => {
    const cur = torso.get(x, y, z);
    if (cur && cur !== hair && y < 79 && z > -5) return null;
    const k = Math.max(0, y - 79) * 1.3;
    if (inRR(x, z, 8.8 - k, 8.3 - k * 0.8, 3, 0, -k * 0.4) && y <= 84) return y <= 77 ? P.leather : vary(P.clothD, x, y, z);
    if (y === 76 && z >= 7 && Math.abs(x) <= 8 - (z - 7) * 1.6) return P.clothD; // the peak
    const back = -8 - (y - 78) * 1.2;
    if (y >= 79 && y <= 83 && z <= -7 && z >= back && Math.abs(x) <= 2.5 - (y - 79) * 0.4) return P.clothD; // the back point
    return null;
  });
  tube(torso, [[8.5, 79, -2], [10, 86, -6], [11, 93, -11], [11.5, 98, -15]], (v) => (v < 0.1 || v > 0.9 ? 0.6 : 1.3), (v, x, y, z) =>
    v > 0.8 ? 0xb8403a : vary(0xf4eee0, x, y, z, 0.9));

  const sleeve = bracerSleeve(P, P.cloth);
  // main arm: an arrow in the hand, point forward and down
  const arm = new Canvas(-20, -8, 20, 62, -10, 24).part('arrowNock');
  arm.weapon = true;
  sweep(arm, [-ARM_X, HAND_Y, 0], [0, -0.5, 0.866], -9, 22, (t) =>
    t < -4 ? [t % 2 ? P.white : P.clothD, 1, 0, 0] : t < 19 ? [P.wood, 0, 0, 0] : [t < 21 ? P.steel : P.steelL, t < 20.5 ? 1 : 0, t < 20.5 ? 0.5 : 0, 0]);
  arm.weapon = false;
  arm.part(armRows);
  paintArm(arm, -1, sleeve, P.skin);
  // off arm: the longbow (about 4/5 of the height) beside the body, the string on the outer side
  const off = new Canvas(6, 24, 2, 72, -6, 6).part('weaponL');
  off.weapon = true;
  const yc = 37.5, half = 31.5;
  for (let y = 6; y <= 68; y++) {
    const v = (y + 0.5 - yc) / half;
    if (Math.abs(v) > 1) continue;
    const x = Math.round(ARM_X + 8 * v * v);
    const grip = Math.abs(v) < 0.14, tip = Math.abs(v) > 0.93;
    const c = grip ? P.leather : tip ? 0xe8dcc0 : vary(0x9a6234, 0, y, 0, 0.8, 0.3);
    off.box(grip ? x - 1 : x, Math.abs(v) < 0.85 ? x + 1 : x, y, y, -1, Math.abs(v) < 0.6 ? 1 : 0, c);
  }
  off.box(ARM_X + 8, ARM_X + 8, 8, 66, 0, 0, 0xf0ead8);
  off.weapon = false;
  off.part(offRows);
  paintArm(off, 1, sleeve, P.skin);
  return { torso, arm, off };
}

function paintStormcaller(P: Pal, team: number): Paint {
  const torso = new Canvas(-18, 18, 0, 100, -14, 14).part(torsoRows);
  paintLegs(torso, P);
  // long coat open at the front over a dark under-robe, a gold zigzag above the hem
  torso.part(robeRows);
  torso.fill(-16, 16, 6, 46, -12, 11, (x, y, z) => {
    const hw = 10.5 + (46 - y) * 0.1, hd = 7 + (46 - y) * 0.05;
    if (!inRR(x, z, hw, hd, 3)) return null;
    if (z + 0.5 > hd - 1.2 && Math.abs(x) <= 1 + (46 - y) * 0.08) return y < 8 ? null : P.trim;
    const s = Math.abs(x) + Math.abs(z);
    const zig = 10 + Math.abs((s % 6) - 3);
    if (y <= 8) return P.clothD;
    if (Math.abs(y - zig) < 0.6) return P.gold;
    return vary(P.cloth, x, y, z);
  });
  torso.part(torsoRows);
  torso.fill(-12, 12, 44, 46, -9, 8, (x, y, z) => (inRR(x, z, 11.5, 7.8, 3) ? P.trim : null));
  torso.box(-1, 1, 44, 46, 8, 8, P.gold);
  torso.fill(-11, 11, 47, 60, -8, 7, (x, y, z) => {
    if (!inRR(x, z, y > 53 ? 10.3 : 9.8, 7, 2.5)) return null;
    if (z >= 6 && Math.abs(x) <= 1) return y % 4 === 0 ? P.gold : P.trim;
    return vary(P.cloth, x, y, z);
  });
  paintEmblem(torso, team, 3, 56, 7, 1, P.white, P.clothD);
  paintEmblem(torso, team, -2, 56, -8, -1, P.white, P.clothD);
  // small shoulder capes and a high collar, open in front
  torso.part('chest');
  for (const s of [-1, 1]) torso.ell(s * 12.5, 57.5, 0.5, 5.8, 3.6, 6.8, (x, y, z) => (y < 56 ? null : y === 56 ? P.gold : vary(P.clothD, x, y, z)));
  torso.part(torsoRows);
  torso.fill(-9, 9, 58, 66, -9, 8, (x, y, z) => {
    if (!inRR(x, z, 8.8, 7.6, 3) || inRR(x, z, 6.4, 5.2, 2.5)) return null;
    if (z > 1 && Math.abs(x) < 6 && y > 61) return null;
    return y === 66 || (y > 61 && z > 0) ? P.gold : P.clothD;
  });
  paintHead(torso, P);
  paintHair(torso, { ...P, hair: 0xd8dcea });
  // crown: a gold circlet with a blue gem and two horns curving out and up
  torso.part('head');
  torso.fill(-9, 9, 76, 78, -9, 8, (x, y, z) => (inRR(x, z, 8.8, 8.3, 3) && !inRR(x, z, 7.4, 6.9, 2) ? (y === 77 ? P.gold : 0xb8862e) : null));
  torso.box(-1, 0, 76, 77, 8, 8, 0x3a7af0);
  for (const s of [-1, 1]) {
    const pts: V3[] = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      pts.push([s * (8 + 4.6 * Math.sin(t * Math.PI * 0.6)), 77 + 18 * t, -0.5 - 2.5 * t]);
    }
    tube(torso, pts, (v) => 1.9 * (1 - v) + 0.6, (v, x, y, z) => (v > 0.8 ? 0xfff0a0 : vary(P.gold, x, y, z, 0.85)));
  }
  const sleeve = (x: number, y: number, z: number) => (y <= HAND_Y + 3 ? P.trim : y === HAND_Y + 4 ? P.gold : vary(P.cloth, x, y, z));
  const arm = new Canvas(-20, -8, 30, 62, -6, 6).part(cuffRows(-1, HAND_Y + 4));
  paintArm(arm, -1, sleeve, P.skin);
  const off = new Canvas(8, 20, 30, 62, -6, 6).part(cuffRows(1, HAND_Y + 4));
  paintArm(off, 1, sleeve, P.skin);

  // staff: dark wood with gold bands, forked at the top in the body's plane, a spark between the prongs
  const sx = -ARM_X, sz = -1;
  const staff = new Canvas(-24, -4, 0, 120, -11, 9).part('weaponR');
  staff.box(sx - 1, sx + 1, 0, 100, sz - 1, sz + 1, 0x4a3a5a);
  for (let y = 0; y <= 100; y++) if (hash(sx, y, 5) < 0.22) staff.box(sx - 1, sx + 1, y, y, sz - 1, sz + 1, 0x3a2c48);
  for (const wy of [14, 15, 62, 63, 64, 97, 98, 99]) staff.box(sx - 2, sx + 2, wy, wy, sz - 2, sz + 2, P.gold);
  for (const s of [-1, 1])
    tube(staff, [[sx + s, 100, sz + 0.5], [sx + s * 5, 106, sz + 0.5], [sx + s * 6, 112, sz + 0.5], [sx + s * 4, 117, sz + 0.5]], (v) => 1.4 - v * 0.8, (v) =>
      v > 0.85 ? P.gold : P.iron);
  const glowCv = new Canvas(-24, -4, 96, 124, -11, 9);
  const cy = 109, cz = sz + 0.5;
  glowCv.ell(sx, cy, cz, 2.4, 2.4, 2.4, (x, y, z) => (Math.hypot(x - sx, y + 0.5 - cy, z + 0.5 - cz) < 1.4 ? 0xffffff : 0xbfe4ff));
  const bolt: [number, number][] = [[-1, 102], [2, 105], [-2, 108], [2, 112], [0, 116]];
  for (let i = 0; i + 1 < bolt.length; i++) {
    const [ax, ay] = bolt[i], [bx, by] = bolt[i + 1];
    for (let k = 0; k <= 8; k++) {
      const x = Math.round(sx + ax + ((bx - ax) * k) / 8), y = Math.round(ay + ((by - ay) * k) / 8);
      glowCv.set(x, y, sz, 0xe8f6ff);
    }
  }
  for (let i = 0; i < 14; i++) {
    const a = hash(i, 2, 7) * Math.PI * 2, r = 3 + hash(i, 4, 1) * 2.5;
    const x = Math.round(sx + Math.cos(a) * r), y = Math.round(cy + Math.sin(a) * r);
    if (!glowCv.get(x, y, sz)) glowCv.set(x, y, sz, i % 3 ? 0x7ab8ff : 0xfff27a);
  }
  return { torso, arm, off, staff: { cv: staff, glow: { cv: glowCv, at: [sx, cy, cz], colour: '#bfe4ff' } } };
}

function paintInfiltrator(P: Pal, team: number): Paint {
  const dark = scale(P.clothD, 0.8), black = 0x26212c, wrap = 0x3e3846, pants = 0x2e2a36;
  const torso = new Canvas(-14, 14, 0, 88, -22, 12).part(torsoRows);
  // slim legs: soft boots and wrapped shins
  for (const lx of [-5, 1]) {
    torso.box(lx, lx + 4, 0, 0, -4, 4, P.sole);
    torso.box(lx, lx + 4, 1, 8, -4, 3, black);
    torso.box(lx, lx + 4, 1, 2, 4, 4, black);
    torso.part((x, y, z) => (y < 21 && y % 3 === 0 ? (x < 0 ? 'shinR' : 'shinL') : torsoRows(x, y, z))); // the wraps ride the shin
    torso.fill(lx, lx + 4, 9, 26, -3, 2, (x, y) => (y < 21 && y % 3 === 0 ? wrap : pants));
    torso.part(torsoRows);
  }
  // close tunic in the dark team colour, tabard tails front and back
  torso.part(skirtRows);
  torso.fill(-10, 10, 22, 46, -8, 7, (x, y, z) => (inRR(x, z, 8.4 + (46 - y) * 0.03, 6, 2.5) ? vary(P.clothD, x, y, z) : null));
  for (const z of [6, -7]) torso.fill(-3, 3, 14, 21, z, z, (x, y) => (y === 14 ? P.cloth : vary(P.clothD, x, y, z)));
  torso.part(torsoRows);
  // a sash in the team colour, knotted at the left hip
  torso.fill(-10, 10, 40, 42, -8, 7, (x, y, z) => (inRR(x, z, 9, 6.6, 2.5) ? P.cloth : null));
  torso.box(8, 9, 28, 40, 3, 4, P.cloth);
  torso.fill(-10, 10, 43, 58, -8, 7, (x, y, z) => {
    if (!inRR(x, z, 8.8, 6, 2.5)) return null;
    if ((Math.abs(x - (y - 50) * 0.75) < 1.1 || Math.abs(x + (y - 50) * 0.75) < 1.1) && (z >= 5 || z <= -6)) return black;
    return vary(P.clothD, x, y, z);
  });
  paintEmblem(torso, team, 1, 56, 6, 1, P.white, black);
  paintEmblem(torso, team, -1, 56, -7, -1, P.white, black);
  torso.part('chest'); // shoulder pads
  for (const s of [-1, 1]) torso.ell(s * 10.5, 57, 0.5, 4.2, 3, 5.2, (x, y, z) => (y < 56 ? null : vary(dark, x, y, z)));
  torso.part(torsoRows);
  paintHead(torso, P, true);
  paintHair(torso, { ...P, hair: 0x1e1a22 });
  // tight hood with a mask up to the eyes: only an eye slit is open
  torso.part('head');
  torso.fill(-10, 10, 58, 86, -12, 10, (x, y, z) => {
    const top = Math.max(0, y - 79);
    const hw = (y < 62 ? 10 : 9) - top * 1.15, hd = (y < 62 ? 8.6 : 8.4) - top * 0.9, cz = -top * 0.35;
    if (hw < 0.8 || !inRR(x, z, hw, hd, Math.min(3.5, hw), 0, cz)) return null;
    const face = z + 0.5 > 3;
    if (face && Math.abs(x) <= 6.5 && y >= 68 && y <= 74) return null; // the eye slit
    if (face && y < 68 && y >= 59) return vary(black, x, y, z, 0.85); // the mask
    if (torso.get(x, y, z) && !(y >= 75 || z <= -4)) return null;
    return vary(dark, x, y, z, 0.9);
  });
  // scarf in the team colour: round the neck and one long tail streaming back
  torso.part(torsoRows);
  torso.fill(-10, 10, 58, 61, -9, 8, (x, y, z) => (inRR(x, z, 9.6, 8.2, 3) && !inRR(x, z, 7, 5.6, 2) ? vary(P.cloth, x, y, z) : null));
  for (let y = 26; y <= 60; y++) {
    const z = -9 - Math.round((60 - y) * 0.14);
    torso.fill(2, 5, y, y, z, z, (x) => (y < 29 && hash(x, y, 3) < 0.4 ? null : vary(P.cloth, x, y, z)));
  }

  /** slim sleeve and a gloved hand */
  const slimArm = (cv: Canvas, side: -1 | 1) => {
    const cx = side * ARM_X;
    cv.fill(cx - 3, cx + 3, HAND_Y + 4, SHOULDER_Y + 1, -4, 3, (x, y, z) =>
      inRR(x, z, 2.8, 3, 1.5, cx, 0) ? (y <= HAND_Y + 10 && y % 3 === 0 ? wrap : vary(P.clothD, x, y, z)) : null);
    cv.fill(cx - 2, cx + 2, HAND_Y - 3, HAND_Y + 3, -3, 2, (x, y, z) => (inRR(x, z, 2.4, 2.8, 1, cx, 0) ? black : null));
  };
  /** a dagger: pommel, grip, guard and a two-grain-broad blade along d */
  const dagger = (cv: Canvas, p: V3, d: V3, broad: 'y' | 'x') =>
    sweep(cv, p, d, -4, 21, (t) => {
      if (t < -3) return [P.steelD, 0.5, 0.5, 0];
      if (t < 2) return [black, 0, 0, 0];
      if (t < 3.5) return [P.steelD, 1, 1, 0];
      const w = t > 19.5 ? 0 : t > 17.5 ? 0.5 : 1;
      const c = vary(P.steelL, Math.round(t * 2), 0, 1, 0.85, 0.3);
      return broad === 'y' ? [c, 0, w, 0] : [c, w, 0, 0];
    });
  const arm = new Canvas(-28, -6, 18, 62, -6, 24).part('weaponR');
  arm.weapon = true;
  dagger(arm, [-ARM_X, HAND_Y, 0], [-0.45, -0.35, 0.82], 'y'); // forward and out
  arm.weapon = false;
  arm.part(armRows);
  slimArm(arm, -1);
  const off = new Canvas(6, 26, 10, 62, -12, 6).part('weaponL');
  off.weapon = true;
  dagger(off, [ARM_X, HAND_Y, 0], [0.35, -0.9, -0.25], 'x'); // reverse grip, down by the thigh
  off.weapon = false;
  off.part(offRows);
  slimArm(off, 1);
  return { torso, arm, off };
}

/**
 * the training dummy: a post and crossbar, a straw body and head, a target disc with the team colour at its centre.
 * Style DUMMY_SHIELD (the practice range's braced dummy) holds a plank shield bound with iron in front of the disc.
 */
export const DUMMY_SHIELD = 'dummy_shield';
export const DUMMY_TARGET = { x: 0, y: 42, z: 9 } as const;

function paintDummy(P: Pal, team: number, style?: string): Paint {
  const wood = P.wood, woodD = 0x5a3a20, straw = P.cloth, rope = P.clothD;
  const shield = style === DUMMY_SHIELD;
  const torso = new Canvas(-26, 26, 0, 82, -12, shield ? 15 : 11).part(dummyRows);
  torso.box(-12, 12, 0, 2, -2, 1, woodD); // crossed feet
  torso.box(-2, 1, 0, 2, -12, 11, woodD);
  torso.fill(-2, 2, 3, 64, -3, 2, (x, y, z) => vary(wood, x, y, z, 0.8, 0.3)); // post
  torso.fill(-24, 24, 56, 59, -2, 1, (x, y, z) => (Math.abs(x) > 22 ? woodD : vary(wood, x, y, z, 0.8, 0.3))); // crossbar
  torso.ell(0, 41, 0.5, 10.5, 15.5, 7.5, (x, y, z) => (y === 30 || y === 52 ? rope : vary(straw, x, y, z, 0.8, 0.4)));
  for (let i = 0; i < 40; i++) {
    const x = Math.round((hash(i, 1, 1) - 0.5) * 16), z = Math.round((hash(i, 2, 2) - 0.5) * 10);
    if (torso.get(x, 27, z)) torso.box(x, x, 24, 26, z, z, scale(straw, 0.85));
  }
  // target disc: white with a dark ring, the team colour at the centre (standing one grain out)
  const T = DUMMY_TARGET, team0 = hex(TEAM_COLOURS[team] ?? TEAM_COLOURS[0]);
  torso.fill(T.x - 11, T.x + 11, T.y - 11, T.y + 11, T.z - 1, T.z, (x, y, z) => {
    const r = Math.hypot(x - T.x, y - T.y);
    if (r <= 4.6) return team0;
    if (z === T.z || r > 10.6) return null;
    return r > 7.4 && r < 8.6 ? woodD : 0xf2efe6;
  });
  if (shield) {
    // the plank shield: vertical boards with dark seams, an iron rim and two iron bands, a boss in the team colour
    const iron = 0x6d7178, ironD = 0x45484e, teamC = hex(TEAM_COLOURS[team] ?? TEAM_COLOURS[0]);
    torso.fill(-14, 14, 20, 60, 12, 14, (x, y, z) => {
      if (z === 14 && Math.hypot(x, y - 40) <= 3.2) return teamC;
      if (z === 14) return null;
      if (Math.abs(x) >= 13 || y <= 21 || y >= 59) return (x + y) % 2 ? iron : ironD;
      if (y === 30 || y === 50) return iron;
      if (x % 7 === 0) return woodD;
      return vary(wood, x, y, z, 0.8, 0.3);
    });
  }
  paintHead(torso, P);
  torso.part('head');
  torso.fill(-4, 4, 61, 62, -4, 3, (x, y, z) => (inRR(x, z, 4, 3.6, 1.5) ? rope : null)); // the neck tie
  // arms: straw bundles tied on under the crossbar
  const bundle = (cv: Canvas, side: -1 | 1) => {
    const cx = side * ARM_X;
    cv.fill(cx - 3, cx + 3, 43, 56, -3, 2, (x, y, z) => {
      if (!inRR(x, z, 2.6, 2.6, 1.2, cx, 0)) return null;
      if (y < 45 && hash(x, y, z) < 0.5) return null;
      return y === 50 || y === 55 ? rope : vary(straw, x, y, z, 0.8, 0.4);
    });
  };
  const arm = new Canvas(-20, -8, 40, 62, -6, 6).part('armR');
  bundle(arm, -1);
  const off = new Canvas(8, 20, 40, 62, -6, 6).part('armL');
  bundle(off, 1);
  return { torso, arm, off };
}

/**
 * 祈り手 (mender): a white linen robe to the ankles under a leaf-green stole edged in gold, a team-colour
 * hood and short mantle (team reads from above), a gold sun clasp; staff of pale ash wood topped with a
 * gold ring cradling a glowing sun disc. White/green/gold keeps it apart from the fire, frost and storm casters.
 */
function paintMender(P: Pal, team: number): Paint {
  const linen = 0xf3efe2, linenD = 0xd9d2bd, leaf = 0x4e9a4a, leafD = 0x346f35;
  const white = (x: number, y: number, z: number) => vary(linen, x, y, z, 0.94, 0.3);
  const torso = new Canvas(-18, 18, 0, 92, -14, 14).part(torsoRows);
  paintLegs(torso, P);
  // the long white robe, a gold hem band, the green stole hanging down the front (and the back)
  torso.part(robeRows);
  torso.fill(-16, 16, 4, 46, -12, 11, (x, y, z) => {
    const hw = 10.5 + (46 - y) * 0.11, hd = 7 + (46 - y) * 0.05;
    if (!inRR(x, z, hw, hd, 3)) return null;
    const ax = Math.abs(x), front = z + 0.5 > hd - 1.2, back = z - 0.5 < -hd + 1.2;
    if (y <= 5) return linenD;
    if (y === 6 || y === 7) return P.gold;
    if ((front || back) && ax >= 3 && ax <= 5 && y >= 12) return y <= 13 ? P.gold : ax === 5 ? leafD : vary(leaf, x, y, z, 0.9);
    return white(x, y, z);
  });
  torso.part(torsoRows);
  torso.fill(-12, 12, 44, 46, -9, 8, (x, y, z) => (inRR(x, z, 11.5, 7.8, 3) ? P.cloth : null)); // a team-colour sash belt
  torso.box(-1, 1, 44, 46, 8, 8, P.gold);
  torso.fill(-11, 11, 47, 60, -8, 7, (x, y, z) => {
    if (!inRR(x, z, y > 53 ? 10.3 : 9.8, 7, 2.5)) return null;
    const ax = Math.abs(x);
    if ((z >= 6 || z <= -7) && ax >= 3 && ax <= 5) return ax === 5 ? leafD : vary(leaf, x, y, z, 0.9); // the stole over the chest
    return white(x, y, z);
  });
  paintEmblem(torso, team, -2, 55, -8, -1, P.white, P.clothD);
  // short team-colour mantle over the shoulders, a gold edge, the sun clasp at the throat
  torso.fill(-15, 15, 55, 62, -11, 10, (x, y, z) => {
    if (torso.get(x, y, z) && inRR(x, z, 9, 6, 2)) return null;
    if (!inRR(x, z, 13.2 - (y - 55) * 0.5, 9 - (y - 55) * 0.25, 3.5)) return null;
    return y === 55 ? P.gold : vary(P.cloth, x, y, z);
  });
  torso.fill(-2, 2, 59, 62, 7, 9, (x, y, z) => (Math.hypot(x, y - 60.5) <= 2 && z >= 8 ? (x === 0 && y === 60 ? 0xfff6c8 : P.gold) : null));
  paintEmblem(torso, team, 4, 53, 7, 1, P.gold, leafD);
  paintHead(torso, P);
  paintHair(torso, { ...P, hair: 0xe2c88a });
  // hood: white linen with a gold rim round the face, a green band at the brow, gently pointed
  torso.part('head');
  torso.fill(-11, 11, 60, 88, -14, 10, (x, y, z) => {
    const top = Math.max(0, y - 79);
    const hw = 10 - top * 1.6, hd = 9.4 - top * 1.2, cz = -top * 0.6;
    if (hw < 0.8 || !inRR(x, z, hw, hd, Math.min(4, hw), 0, cz)) return null;
    const face = z + 0.5 > 2;
    if (face && Math.abs(x) <= 6.5 && y >= 62 && y <= 76) return null; // the face opening
    if (face && Math.abs(x) <= 7.6 && y >= 61 && y <= 77) return P.gold; // the rim
    if (y === 79 || y === 80) return leaf;
    if (torso.get(x, y, z) && !(y >= 76 || z <= -5)) return null;
    return white(x, y, z);
  });
  const sleeve = (x: number, y: number, z: number) => (y <= HAND_Y + 3 ? leaf : y === HAND_Y + 4 ? P.gold : white(x, y, z));
  const arm = new Canvas(-20, -8, 30, 62, -6, 6).part(cuffRows(-1, HAND_Y + 4));
  paintArm(arm, -1, sleeve, P.skin);
  const off = new Canvas(8, 20, 30, 62, -6, 6).part(cuffRows(1, HAND_Y + 4));
  paintArm(off, 1, sleeve, P.skin);

  // staff: pale ash with green wraps and gold bands, a gold ring at the top holding the sun disc
  const sx = -ARM_X, sz = -1;
  const staff = new Canvas(-26, -2, 0, 112, -11, 9).part('weaponR');
  staff.box(sx - 1, sx + 1, 0, 94, sz - 1, sz + 1, 0xe0cfa4);
  for (let y = 0; y <= 94; y++) if (hash(sx, y, 6) < 0.22) staff.box(sx - 1, sx + 1, y, y, sz - 1, sz + 1, 0xc4b083);
  for (const wy of [14, 15, 62, 63, 64]) staff.box(sx - 2, sx + 2, wy, wy, sz - 2, sz + 2, leaf);
  // a silver socket under the ring and a steel butt cap: the metal a weapon look recolours (cosmetics tintWeapon)
  for (const wy of [92, 93, 94]) staff.box(sx - 2, sx + 2, wy, wy, sz - 2, sz + 2, wy === 93 ? 0xc9ced6 : 0xa9aeb6);
  staff.box(sx - 2, sx + 2, 0, 2, sz - 2, sz + 2, 0x8a8f99);
  const cy = 103, cz = sz + 0.5, RO = 6.4, RI = 5; // inside the staff frame's hull (x ±6)
  // the ring, in the body's plane, two grains thick
  staff.fill(sx - 7, sx + 7, cy - 7, cy + 7, sz - 1, sz, (x, y) => {
    const d = Math.hypot(x - sx, y + 0.5 - cy);
    return d <= RO && d >= RI ? vary(P.gold, x, y, 0, 0.85, 0.25) : null;
  });
  // little leaves budding front and back on the ring's shoulders
  for (const s of [-1, 1]) for (const [lx, ly] of [[4, 4], [5, 3]]) staff.box(sx + s * lx, sx + s * lx, cy + ly, cy + ly, sz - 2, sz + 1, leaf);
  const glowCv = new Canvas(-26, -2, 92, 116, -11, 9);
  glowCv.fill(sx - 5, sx + 5, cy - 5, cy + 5, sz - 2, sz + 1, (x, y, z) => {
    const d = Math.hypot(x - sx, y + 0.5 - cy);
    if (d > 3.8 || (Math.abs(z - cz + 0.5) > 1.5 && d > 2.4)) return null;
    return d < 1.8 ? 0xffffff : d < 2.9 ? 0xfff2b0 : 0xffd86a;
  });
  // rays: short gold-white spokes between the disc and the ring
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.2;
    const x = Math.round(sx + Math.cos(a) * 4.4), y = Math.round(cy + Math.sin(a) * 4.4);
    glowCv.set(x, y, sz, 0xfff6d0);
  }
  return { torso, arm, off, staff: { cv: staff, glow: { cv: glowCv, at: [sx, cy, cz], colour: '#ffe9a0' } } };
}

const PAINTERS: Record<string, (P: Pal, team: number) => Paint> = {
  guardian: paintGuardian,
  vanguard: paintVanguard,
  frostbinder: paintFrostbinder,
  ranger: paintRanger,
  pyromancer: paintPyromancer,
  stormcaller: paintStormcaller,
  infiltrator: paintInfiltrator,
  mender: paintMender,
};

/** a box of grains in artist coordinates (bounds inclusive) */
export interface GrainBox { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }

/** the body box of a painted model: every grain of the torso and both arms that is not the held weapon */
export function bodyBox(p: Paint): GrainBox {
  const b: GrainBox = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const cv of [p.torso, p.arm, p.off])
    for (const k of cv.grains().keys()) {
      if (cv.weaponKeys.has(k)) continue;
      const [x, y, z] = k.split(',').map(Number);
      b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x);
      b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
      b.z0 = Math.min(b.z0, z); b.z1 = Math.max(b.z1, z);
    }
  return b;
}

/** what a slot hook paints on: the style's painted model (torso grown by SLOT_MARGIN), its palette and its body box before any slot */
export interface SlotCtx { p: Paint; P: Pal; box: GrainBox; style: string | undefined }

/**
 * Per-slot paint hooks (cosmetics.ts): `palette` changes the colours the style paints with (the body
 * slot's dye); the slot hooks then paint on the finished style model in the order body, back, head,
 * weapon. Slot hooks add grains to the torso (it is grown by SLOT_MARGIN first) or recolour grains.
 */
export interface PaintHooks {
  palette?: (P: Pal) => Pal;
  body?: (c: SlotCtx) => void;
  back?: (c: SlotCtx) => void;
  head?: (c: SlotCtx) => void;
  weapon?: (c: SlotCtx) => void;
}
/** how far (grains) the torso canvas grows for the slot hooks: covers the silhouette budget (6 cm up, 4 cm a side, 18 cm back) */
export const SLOT_MARGIN = { up: 4, side: 3, back: 9 } as const;

/** the painted canvases of a model; each grain carries its bone mark (markAt). Not cached. Hooks never apply to the dummy. */
export function paint(style: string | undefined, team: number, dummy: boolean, hooks?: PaintHooks): Paint {
  const P0 = palette(team, dummy);
  if (dummy) return paintDummy(P0, team, style);
  const P = hooks?.palette ? hooks.palette(P0) : P0;
  const p = (PAINTERS[style ?? ''] ?? paintPlain)(P, team);
  if (!hooks || !(hooks.body || hooks.back || hooks.head || hooks.weapon)) return p;
  const box = bodyBox(p), t = p.torso, M = SLOT_MARGIN;
  p.torso = t.grown(box.x0 - M.side, box.x1 + M.side, t.y0, box.y1 + M.up, box.z0 - M.back, t.z1);
  const c: SlotCtx = { p, P, box, style };
  hooks.body?.(c);
  hooks.back?.(c);
  hooks.head?.(c);
  hooks.weapon?.(c);
  return p;
}

/**
 * The painted grains of a model in artist coordinates ("x,y,z" → colour) per part, and which
 * grains are the held weapon (staff and glow count whole). Not cached; for tests.
 */
export function charGrains(style: string | undefined, team: number, dummy: boolean, hooks?: PaintHooks) {
  const p = paint(style, team, dummy, hooks);
  const parts = {
    torso: p.torso.grains(),
    arm: p.arm.grains(),
    offArm: p.off.grains(),
    staff: p.staff ? p.staff.cv.grains() : new Map<string, number>(),
    glow: p.staff?.glow ? p.staff.glow.cv.grains() : new Map<string, number>(),
  };
  const weapon = new Set([...p.arm.weaponKeys, ...p.off.weaponKeys, ...parts.staff.keys(), ...parts.glow.keys()]);
  return { parts, weapon };
}

// ------------------------------------------------------------------ models

const cache = new Map<string, CharModel>();

/**
 * The model of one style and team (dummy: the training target), fine or coarse
 * (2×2×2 grains, for far actors), made of `grain` grains (the same size in metres at any grain).
 * Cached per style, team, dummy, coarse and grain.
 */
export function charModel(style: string | undefined, team: number, dummy: boolean, coarse: boolean, grain: number = VOX.charGrain): CharModel {
  const key = `${style}:${team}:${dummy}:${coarse}:${grain}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const p = paint(style, team, dummy);
  const armPivot = pivot(-1), offArmPivot = pivot(1);
  const torso = p.torso.mesh([0, 0, 0], coarse, 1, true, grain);
  torso.computeBoundingBox();
  const m: CharModel = {
    torso,
    arm: p.arm.mesh(armPivot, coarse, 2, false, grain),
    offArm: p.off.mesh(offArmPivot, coarse, 3, false, grain),
    armPivot,
    offArmPivot,
    height: torso.boundingBox!.max.y,
  };
  if (p.staff) {
    const handAbs = toRig([-ARM_X, HAND_Y + 0.5, -0.5]);
    m.staff = { geo: p.staff.cv.mesh(handAbs, coarse, 4, true, grain), hand: [handAbs[0] - armPivot[0], handAbs[1] - armPivot[1], handAbs[2] - armPivot[2]] };
    const g = p.staff.glow;
    if (g) {
      const at = toRig(g.at);
      m.glow = { part: 'staff', at: [at[0] - handAbs[0], at[1] - handAbs[1], at[2] - handAbs[2]], colour: g.colour, geo: g.cv.mesh(handAbs, coarse, 5, false, grain) };
    }
  }
  cache.set(key, m);
  return m;
}

let flameGeo: THREE.BufferGeometry | null = null;

/** The burning flame (shared by every rig): a voxel tongue of fire, its base centre at the origin. */
export function burnFlameGeometry(): THREE.BufferGeometry {
  if (flameGeo) return flameGeo;
  const cv = new Canvas(-7, 7, 0, 26, -7, 6);
  for (let y = 0; y <= 26; y++) {
    const t = y / 26;
    const rad = 6.5 * Math.pow(1 - t, 0.75) * (y < 3 ? 0.75 + y * 0.08 : 1);
    cv.fill(-7, 7, y, y, -7, 6, (x, yy, z) => {
      const d = Math.hypot(x, z + 0.5);
      const jag = (hash(x, yy, z) - 0.5) * 2.2;
      if (d > rad + jag * (0.4 + t)) return null;
      const k = d / Math.max(0.5, rad);
      if (t > 0.72) return k < 0.5 ? 0xffb43c : 0xe8401a;
      return k < 0.4 && t < 0.55 ? 0xfff0a0 : k < 0.75 ? 0xffa030 : 0xff5e16;
    });
  }
  flameGeo = cv.mesh([0, 0, 0], false, 6);
  return flameGeo;
}
