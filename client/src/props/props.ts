// The town's buildings and street furniture as voxel models (12.5 cm grains, the terrain's step):
// houses (1-3 storeys, flower boxes, hanging shop signs), the inn, the armory (武具屋) and the
// workshop (工房), towers, the gate, lamp posts, parapets, the notice board, market stalls, crates,
// barrels, the fountain, the well, benches, hedges, trees, and the facilities' yard pieces (weapon
// racks, a display stand, anvils, workbenches, a trough, log and ore piles). Each model fills its
// collision box (walls on the box faces, the roof under its top); eaves, a chimney, signs, awnings,
// flower boxes, tree crowns and the foundation down to the ground may leave the box. Props with a
// `face` (props.json) turn their front (door, counter, seat) that way. Original looks:
// Japanese plaster-and-dark-timber houses under kawara roofs (kirizuma, yosemune, irimoya) with deep eaves,
// lattice shopfronts and noren, stone towers, a jade-bannered gate.
// The models are merged per 32 m tile (fine near, 2× coarse far): one draw call per tile and level.
import { shadedBasic } from '../look/sun';
import { softPuff } from '../look/soft';
import * as THREE from 'three/webgpu';
import { VOX, VoxGrid, coarsen, mergeArrays, meshVoxArrays, type MeshArrays } from '../voxlook';
import { arraysGeometry } from '../voxlook';
import type { Heightfield, Prop } from '../terrain';
import { furnitureModel } from './furniture';
import { lookModel } from './looks';
import { cookfire, tent } from './camp';
import { storehouse } from './storehouse';

export const TOWN_GRAIN = 0.125;
export const TOWN_PROP_KINDS = new Set([
  'house', 'inn', 'armory', 'workshop', 'tower', 'gate', 'pillar', 'wall', 'board', 'lamp', 'stall', 'crate', 'barrel',
  'fountain', 'well', 'bench', 'hedge', 'tree', 'rack', 'stand', 'anvil', 'workbench', 'trough', 'logpile', 'orepile',
  // M7 war maps: white birches, the bell tower's posts and belfry, windmills
  'birch', 'belfry_post', 'belfry', 'windmill',
  // W1 furniture and outdoor dressing (furniture.ts; a literal here, not furniture.ts's FURNITURE_KINDS, so
  // the props.ts ↔ furniture.ts import cycle never reads a binding before it exists; a test checks they match)
  'counter', 'bar', 'shelf', 'table', 'chair', 'stool', 'fireplace', 'forge', 'grindstone', 'cask', 'lockers',
  'planter', 'cart', 'banner', 'signpost', 'stonelantern', 'fence', 'blossom', 'gardenpine', 'bathrock', 'spout', 'tubs',
  // world loop round 4: the war camps' lines (camp.ts)
  'tent', 'cookfire',
  // base-camp: the team warehouse's storehouse at each home base (storehouse.ts)
  'storehouse',
]);
/** the side a prop's front looks to: n = −z, s = +z, w = −x, e = +x */
export type Face = 'n' | 's' | 'w' | 'e';
/** props are merged per tile of this size (m) */
export const TOWN_TILE_M = 32;

export const PLASTER = [0xe6dac0, 0xe0d3b6, 0xebe1ca];
export const TIMBER = 0x5b3e29;
export const TIMBER_LIGHT = 0x6d4b31;
export const GLASS = 0x2f4150;
export const GLASS_LIT = 0xe8c77a;
export const DOOR = [0x6a4428, 0x5e3b22];
export const STONE = [0xa9a296, 0x9d968a, 0xb3ac9f, 0x938c80];
export const STONE_DARK = 0x77716a;
export const MORTAR = 0x837d73;
export const ROOFS = [
  [0x8a4a36, 0x7c4231, 0x5c3125], // red-brown glazed kawara
  [0x56606b, 0x4c555f, 0x363c44], // blue-grey kawara
  [0x4c4f54, 0x43464b, 0x2f3135], // smoked (ibushi) kawara
  [0x6a625a, 0x5e574f, 0x45403b], // weathered brown-grey kawara
  [0x5b5e63, 0x505357, 0x3a3c40], // silver-grey kawara
];
export const JADE = 0x2f9a7e;
export const JADE_DARK = 0x237460;
export const GOLD = 0xd9b45a;
export const IRON = 0x3f3d3c;
export const PAPER = [0xf1ead8, 0xe9dfc4, 0xf4f0e4];
export const PAPER_INK = [0xc8564a, 0x4f7fb0, 0x5f9a55];
export const STEEL = 0xc9ced3;
export const STEEL_DARK = 0x8d949b;
export const LEATHER = 0x7a4a2a;
export const WOOD = [0x8a6040, 0x7c5537, 0x936947];
export const WOOD_DARK = 0x4e3523;
export const LEAF = [0x4f7f3a, 0x5d8c41, 0x46733a, 0x6a9848];
export const LEAF_DARK = 0x3a5f2e;
export const BARK = 0x5a4130;
export const FLOWERS = [0xd8494a, 0xf0c64a, 0xe58fb4, 0xf3efe6, 0x8f6fd0];
export const WATER = 0x5d9fd0;
export const WATER_LIGHT = 0xa6d4ee;
export const EMBER = [0xff7a1f, 0xffb43a, 0xff5214];
export const AWNINGS: [number, number][] = [
  [0xc9473f, 0xf1e8d6], [0x3f6fae, 0xf1e8d6], [0x4f8f4a, 0xefe3c0], [0xe0a43a, 0xb5532f], [0x8a4f9c, 0xf0e6d2],
];
export const GOODS = [0xd8493a, 0xf09a2a, 0x8fbf4a, 0xe8d36a, 0x6a8fd0, 0xb06ab0, 0xf2ead8];

export function hash(a: number, b: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}
export const pick = <T>(a: readonly T[], r: number): T => a[Math.min(a.length - 1, Math.floor(r * a.length))];

/** A model's grain frame: the grid, its world origin and where the collision box sits in it. */
export interface TownModel {
  grid: VoxGrid;
  origin: [number, number, number];
  /** box in grains: x0..x1, z0..z1 (exclusive ends), y0 = box bottom, y1 = box top (exclusive) */
  x0: number; x1: number; z0: number; z1: number; y0: number; y1: number;
}

/** The lowest ground under a box footprint (1 m samples), so foundations reach it. */
export function groundMin(p: Prop, hf: Heightfield): number {
  let m = Infinity;
  for (let x = p.min[0]; x <= p.max[0] + 1e-6; x += Math.min(1, p.max[0] - p.min[0]))
    for (let z = p.min[2]; z <= p.max[2] + 1e-6; z += Math.min(1, p.max[2] - p.min[2])) m = Math.min(m, hf.heightAt(x, z));
  return m;
}

/** a grid around box p with `side` grains of margin round it and `up` above it, down to the ground */
export function frame(p: Prop, hf: Heightfield, side: number, up: number, down = 0): TownModel {
  const g = TOWN_GRAIN;
  const base = Math.min(p.min[1], groundMin(p, hf)) - 0.25 - down;
  const W = Math.round((p.max[0] - p.min[0]) / g), D = Math.round((p.max[2] - p.min[2]) / g);
  const y0 = Math.round((p.min[1] - base) / g), y1 = Math.round((p.max[1] - base) / g);
  const grid = new VoxGrid(W + 2 * side, y1 + up, D + 2 * side);
  return { grid, origin: [p.min[0] - side * g, base, p.min[2] - side * g], x0: side, x1: side + W, z0: side, z1: side + D, y0, y1 };
}

/** stone in block courses (blocks bw×3 grains, offset rows, mortar lines) */
export function stoneAt(u: number, y: number, seed: number, bw = 5): number {
  const row = Math.floor(y / 3);
  const uu = u + (row % 2) * Math.floor(bw / 2);
  if (y % 3 === 2 || uu % bw === 0) return MORTAR;
  return pick(STONE, hash(Math.floor(uu / bw) + seed, row * 31 + seed));
}

/** a hollow rectangular shell (thickness t) from y=ya to yb (exclusive) painted by col(u, y, face) */
export function shell(m: TownModel, ya: number, yb: number, t: number, col: (u: number, y: number, face: number, depth: number) => number): void {
  const { grid, x0, x1, z0, z1 } = m;
  for (let y = ya; y < yb; y++)
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        const dx = Math.min(x - x0, x1 - 1 - x), dz = Math.min(z - z0, z1 - 1 - z);
        const d = Math.min(dx, dz);
        if (d >= t) continue;
        // face: 0 −z, 1 +z, 2 −x, 3 +x; u runs along the face
        const face = dz <= dx ? (z - z0 < z1 - 1 - z ? 0 : 1) : x - x0 < x1 - 1 - x ? 2 : 3;
        const u = face < 2 ? x - x0 : z - z0;
        const c = col(u, y, face, d);
        if (c) grid.set(x, y, z, c);
      }
}


/** a model's front: u along it (0..L), v inward from the front face (negative = in front), y up */
export interface Front { L: number; T: number; set(u: number, y: number, v: number, c: number): void; get(u: number, y: number, v: number): number }

export function front(m: TownModel, face: Face): Front {
  const { grid, x0, x1, z0, z1 } = m;
  const W = x1 - x0, D = z1 - z0;
  const at: (u: number, v: number) => [number, number] =
    face === 's' ? (u, v) => [x0 + u, z1 - 1 - v]
      : face === 'n' ? (u, v) => [x1 - 1 - u, z0 + v]
        : face === 'e' ? (u, v) => [x1 - 1 - v, z0 + u]
          : (u, v) => [x0 + v, z1 - 1 - u];
  return {
    L: face === 's' || face === 'n' ? W : D,
    T: face === 's' || face === 'n' ? D : W,
    set: (u, y, v, c) => {
      const [x, z] = at(u, v);
      grid.set(x, y, z, c);
    },
    get: (u, y, v) => {
      const [x, z] = at(u, v);
      return grid.get(x, y, z);
    },
  };
}

const FACE_INDEX: Record<Face, number> = { n: 0, s: 1, w: 2, e: 3 };

/** the face a prop's front looks to: its own `face`, else toward the point (the plaza) */
export function faceOf(p: Prop, toward: [number, number]): Face {
  const f = (p as Prop & { face?: string }).face;
  if (f === 'n' || f === 's' || f === 'w' || f === 'e') return f;
  const cx = (p.min[0] + p.max[0]) / 2, cz = (p.min[2] + p.max[2]) / 2;
  const alongX = p.max[0] - p.min[0] >= p.max[2] - p.min[2];
  return alongX ? (toward[1] < cz ? 'n' : 's') : toward[0] < cx ? 'w' : 'e';
}

/** a pixel icon: rows top first, one char per grain, '.' = board, ' ' = nothing */
export type Icon = { rows: string[]; pal: Record<string, number> };
export const ICONS: Record<string, Icon> = {
  inn: { rows: ['.......', '.wwww..', '.aaaa..', '.aaaab.', '.aaa.b.', '.aaaab.', '.aaaa..', '.......'], pal: { w: 0xf6f1e4, a: 0xd99a2b, b: 0x8a5a2a } },
  bread: { rows: ['.......', '.......', '..ttt..', '.ttttt.', 'tdtdtdt', '.ttttt.', '.......'], pal: { t: 0xd8a35a, d: 0xa8722e } },
  potion: { rows: ['...k...', '..kkk..', '...g...', '..ggg..', '.gbbbg.', '.gbbbg.', '..ggg..'], pal: { k: 0x8a5a2a, g: 0xcfe7ee, b: 0x4a7fd0 } },
  key: { rows: ['.......', '.ggg...', '.g.g...', '.gggggg', '....g.g', '....g.g', '.......'], pal: { g: 0xe2b84a } },
  cloth: { rows: ['.......', '.rrrrr.', '.rwrwr.', '.rrrrr.', '.rwrwr.', '.rrrrr.', '.......'], pal: { r: 0xb0465a, w: 0xf2e6c8 } },
  armory: {
    rows: ['s.......s', '.s.....s.', '..s...s..', '..grrrg..', '..rgrgr..', '..rrgrr..', '..grgrg..', '.h.grg.h.', 'h...g...h'],
    pal: { s: STEEL, r: 0xb63a34, g: GOLD, h: LEATHER },
  },
  workshop: {
    rows: ['.........', '.hhhh....', '.hhhh....', '...w.....', '...w.....', '..aaaaaa.', 'aaaaaaa..', '...aaa...', '..aaaaa..'],
    pal: { h: STEEL_DARK, w: 0x8a5a2a, a: IRON },
  },
};
const SHOP_ICONS = ['bread', 'potion', 'key', 'cloth'];

/** a sign hanging from an iron bracket out of the front wall at u, its board perpendicular to the wall */
export function hangSign(f: Front, u: number, y: number, icon: Icon, frame = TIMBER): void {
  const H = icon.rows.length, W = icon.rows[0].length;
  const out = W + 3;
  for (let v = -out; v <= 0; v++) f.set(u, y, v, IRON); // the bracket
  f.set(u, y - 1, 0, IRON);
  f.set(u, y - 2, -1, IRON);
  for (const v of [-2, -out + 1]) f.set(u, y - 1, v, IRON); // the hooks
  const top = y - 2;
  for (let r = -1; r <= H; r++)
    for (let c = -1; c <= W; c++) {
      const v = -2 - W + c; // the board spans out from the wall
      const yy = top - 1 - r;
      if (r < 0 || r === H || c < 0 || c === W) {
        f.set(u, yy, v, frame);
        continue;
      }
      const ch = icon.rows[r][c];
      if (ch === ' ') continue;
      f.set(u, yy, v, ch === '.' ? 0xe9dcbc : icon.pal[ch] ?? 0xe9dcbc);
    }
}

/** a pixel icon drawn flat on the front (a plaque): centred on u0, top row at y */
export function plaque(f: Front, u0: number, y: number, v: number, icon: Icon, frame = TIMBER): void {
  const H = icon.rows.length, W = icon.rows[0].length;
  const ua = u0 - Math.floor(W / 2);
  for (let r = -1; r <= H; r++)
    for (let c = -1; c <= W; c++) {
      const edge = r < 0 || r === H || c < 0 || c === W;
      const ch = edge ? '' : icon.rows[r][c];
      f.set(ua + c, y - r, v, edge ? frame : ch === '.' || ch === ' ' ? 0xe9dcbc : icon.pal[ch]);
    }
}

// ---------------------------------------------------------------- houses, the inn, the armory, the workshop

export interface HouseOpts {
  storeys?: number;
  /** stone walls (the workshop) instead of plaster in a timber frame */
  stone?: boolean;
  /** roof colours (else one of ROOFS by hash) */
  roof?: number[];
  /** a door in the front (default true) */
  door?: boolean;
  /** an icon for the hanging sign by the door ('' none; undefined: some houses get a shop sign) */
  sign?: string;
  /** chimney: 0 none, 1 small (some houses), 2 the forge's big one */
  chimney?: number;
  /** grid margin round the box (grains) */
  margin?: number;
  /** P2 looks: walls of planks or stacked logs instead of plaster in a timber frame; the plaster's colour */
  wall?: 'plank' | 'log';
  plaster?: number;
  /** P2 looks: recolours a roof grain (top: the roof's outer layer) — snow, moss, thatch */
  roofFx?: (x: number, y: number, z: number, c: number, top: boolean) => number;
  /** the roof's form (else by the house: shops kirizuma, homes irimoya / yosemune) */
  form?: RoofForm;
  /** eaves out past the walls (grains, default 6) */
  eave?: number;
  /** a lattice (koshi) shopfront on the ground storey (default: shops and two-storey plaster houses) */
  koshi?: boolean;
}

/** a Japanese tiled roof's form: kirizuma (gable), yosemune (hipped), irimoya (hip-and-gable) */
export type RoofForm = 'kirizuma' | 'yosemune' | 'irimoya';

export interface RoofSpec {
  x0: number; x1: number; z0: number; z1: number;
  /** the walls' top (grains): the eaves' line */
  wallTop: number;
  /** the ridge's height over wallTop at the box's walls (grains) */
  rise: number;
  tiles: number[];
  form: RoofForm;
  /** eaves out past the walls (grains) */
  eave: number;
  /** the ridge along x (else along z) */
  alongX: boolean;
  /** the gable's fill at a grain on the gable plane (a: from the ridge, y up) */
  gable: (a: number, y: number, ry: number) => number;
  /** recolours a roof grain (top: the outer layer) */
  fx?: (x: number, y: number, z: number, c: number, top: boolean) => number;
}

/** A Japanese roof (12.5 cm grains): kawara courses in rows, deep eaves on every side, a dark ridge with raised
 * end tiles, darker hips; the gable triangles (kirizuma, the upper gable of irimoya) filled by spec.gable; a dark
 * eave beam fills the gap between the walls' top and the roof's underside. */
export function jroof(set: (x: number, y: number, z: number, c: number) => void, s: RoofSpec): void {
  const { x0, x1, z0, z1, wallTop, tiles, form, eave, alongX } = s;
  const W = x1 - x0, D = z1 - z0;
  const hs = (alongX ? D : W) / 2 + eave; // half the short span to the eave line
  const hl = (alongX ? W : D) / 2 + eave;
  const cs = alongX ? (z0 + z1 - 1) / 2 : (x0 + x1 - 1) / 2;
  const cl = alongX ? (x0 + x1 - 1) / 2 : (z0 + z1 - 1) / 2;
  // grains up per grain in: the roof's underside meets the walls' top at the wall plane, the ridge `rise` up
  const slope = Math.max(0.3, (s.rise - 2) / Math.max(1, hs - eave - 0.5));
  const lift = 2 - Math.round(eave * slope); // the eaves droop under the walls' top past the wall plane
  const gIn = form === 'irimoya' ? Math.max(eave + 2, Math.round(hs * 0.55)) : 0; // the gable's set-back from the end eave
  const fx = s.fx;
  const put = (x: number, y: number, z: number, c: number, top: boolean) => set(x, y, z, fx ? fx(x, y, z, c, top) : c);
  for (let q = -eave; q < (alongX ? D : W) + eave; q++)
    for (let p = -eave; p < (alongX ? W : D) + eave; p++) {
      const x = alongX ? x0 + p : x0 + q, z = alongX ? z0 + q : z0 + p;
      const a = Math.abs((alongX ? z : x) - cs), b = Math.abs((alongX ? x : z) - cl);
      const ea = hs - 0.5 - a, eb = hl - 0.5 - b; // grains in from the side eave and the end eave
      let h: number, hip = false, gableEdge = false;
      if (form === 'kirizuma') h = ea;
      else if (form === 'yosemune') { h = Math.min(ea, eb); hip = Math.abs(ea - eb) < 1 && eb < ea + 1; }
      else {
        // irimoya: the gable's plane stands gIn in from the end eave; past it a hip
        if (eb >= gIn) h = ea;
        else { h = Math.min(ea, eb); hip = Math.abs(ea - eb) < 1; }
        gableEdge = eb >= gIn && eb < gIn + 1.5;
      }
      const top = wallTop + lift + Math.floor(h * slope);
      const ridge = a < 1.5 && (form === 'kirizuma' || eb >= (form === 'irimoya' ? gIn : ea) - 0.5);
      const row = Math.floor(h / 3);
      const edge = ea < 1 || (form !== 'kirizuma' && eb < 1);
      const tile = ridge || hip ? tiles[2] : edge ? tiles[2] : row % 2 ? tiles[0] : tiles[1];
      for (let y = top - 2; y <= top; y++) put(x, y, z, y === top - 2 && !ridge ? tiles[2] : tile, y === top);
      // the ridge: a dark cap, its end tiles (onigawara) one grain higher
      if (ridge) {
        const endL = form === 'kirizuma' ? eb < 2 : form === 'irimoya' ? eb < gIn + 2 : Math.abs(eb - ea) < 2;
        if (endL && a < 1) put(x, top + 1, z, tiles[2], true);
      }
      // the gables: kirizuma's ends, irimoya's upper gable standing on the hip
      const inBox = alongX ? z >= z0 && z < z1 : x >= x0 && x < x1;
      if (form === 'kirizuma' && inBox && (b > hl - eave - 2.5 && b <= hl - eave - 0.5))
        for (let y = wallTop; y < top - 2; y++) set(x, y, z, s.gable(a, y, top));
      if (gableEdge && a < hs - gIn - 0.5) {
        const yb = wallTop + lift + Math.floor(gIn * slope);
        for (let y = yb - 2; y < top - 2; y++) set(x, y, z, s.gable(a, y, top));
      }
      // the eave beam over the walls (all round), up to the roof's underside
      const onWall = x >= x0 && x < x1 && z >= z0 && z < z1 && (x - x0 < 2 || x1 - 1 - x < 2 || z - z0 < 2 || z1 - 1 - z < 2);
      if (onWall && !(form === 'kirizuma' && b > hl - eave - 2.5)) for (let y = wallTop; y < top - 2; y++) set(x, y, z, BEAM);
    }
}

/** Japanese house colours: dark timber, cream and white plaster, the dark boards of the wainscot, the lattice */
export const BEAM = 0x33261d;
export const POST = 0x3b2a1f;
export const BOARD = [0x4a3426, 0x553c2b, 0x43301f];
export const SLAT = 0x5a3f2a;
export const DIM = 0x241a14; // the dark behind a lattice
export const NOREN = [0x2e3f6b, 0x6b2f2a, 0x3f5a3a, 0x5a3a5e];

export function house(p: Prop, hf: Heightfield, idx: number, face: Face, o: HouseOpts = {}): TownModel {
  const r = (k: number) => hash(idx * 13 + k, 777);
  const EAVE = o.eave ?? 6;
  // a hanging sign by the door (shops, the inn) needs room in front
  const icon = o.sign ?? (r(6) < 0.3 ? pick(SHOP_ICONS, r(7)) : '');
  const ch = o.chimney ?? 0;
  const m = frame(p, hf, Math.max(o.margin ?? (icon ? 13 : EAVE + 1), EAVE + 1), ch === 2 ? 26 : ch ? 10 : 3);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const W = x1 - x0, D = z1 - z0, H = y1 - y0;
  const plaster = o.plaster ?? pick(PLASTER, r(1));
  const roof = o.roof ?? pick(ROOFS, r(2));
  const storeys = o.storeys ?? (H >= 54 ? 2 : 1);
  const sill = y0 + 5;
  const wallTop = storeys === 1 ? y0 + Math.max(22, Math.round(H * 0.56)) : y0 + Math.round(H * (storeys >= 3 ? 0.7 : 0.62));
  const sh = (wallTop - sill) / storeys; // storey height (grains)
  const floorAt = (k: number) => sill + Math.round(k * sh);
  const bay = 20;
  const doorFace = FACE_INDEX[face];
  const backFace = doorFace ^ 1;
  const shop = !!icon || o.koshi === true || (o.koshi !== false && storeys >= 2 && !o.stone && !o.wall);
  const noren = pick(NOREN, r(8));
  // foundation from the ground to the sill
  shell(m, 0, sill, 2, (u, y, f) => stoneAt(u, y, idx * 7 + f));
  for (let z = z0 + 2; z < z1 - 2; z++) for (let x = x0 + 2; x < x1 - 2; x++) grid.set(x, sill - 1, z, STONE_DARK);
  // walls: plaster between dark posts over a board wainscot (or stone, planks, logs); a lattice front on shops;
  // lattice windows; slit windows (mushiko) upstairs on the street side; a sliding door under a noren
  shell(m, sill, wallTop, 2, (u, y, f, d) => {
    const len = f < 2 ? W : D;
    const corner = u < 2 || u >= len - 2;
    const k = Math.min(storeys - 1, Math.floor((y - sill) / sh));
    const fy = y - floorAt(k); // height within the storey
    // the street front and the back show their posts and the floor beam; the sides are plain plaster over boards
    const side = f !== doorFace && f !== backFace;
    const top = y >= wallTop - 2 || (k > 0 && fy < 2 && !side);
    const post = corner || (!side && u % bay < 2 && u > 2 && u < len - 3);
    const bu = u % bay, nb = Math.floor(len / bay);
    const inBay = u >= 2 && Math.floor(u / bay) < Math.max(1, nb) && !corner;
    const doorU = Math.floor(len / 2);
    if (o.door !== false && f === doorFace && Math.abs(u - doorU) <= 5 && y < sill + 19) {
      if (Math.abs(u - doorU) === 5 || y === sill + 18) return POST;
      if (d === 0) return y >= sill + 12 && (u - doorU + 6) % 4 !== 0 ? noren : 0; // the noren over the doorway
      return (u + 1) % 3 === 0 ? SLAT : pick(BOARD, 0.5);
    }
    const plain = !o.stone && !o.wall;
    // the shop's lattice front: the whole ground storey between the posts
    if (shop && plain && k === 0 && f === doorFace && !corner && fy >= 3 && fy < sh - 3) {
      if (post) return POST;
      if (d === 0) return u % 3 === 0 ? SLAT : 0;
      return hash(idx + u, y >> 2) < 0.2 ? GLASS_LIT : DIM;
    }
    // windows: lattice on the ground storey, slits upstairs on the street side
    const wy0 = k === 0 ? 7 : 4, wy1 = k === 0 ? 15 : 10;
    const sideWin = !side || (Math.floor(u / bay) === Math.floor(Math.floor(len / bay) / 2) && hash(idx + f, k) < 0.6);
    if (inBay && sideWin && bu >= 6 && bu <= 14 && fy >= wy0 && fy <= wy1 && fy < sh - 2 && !(k === 0 && f === doorFace && Math.abs(u - doorU) <= 8)) {
      if (bu === 6 || bu === 14 || fy === wy0 || fy === wy1) return o.stone ? STONE_DARK : POST;
      if (d === 0) return (k > 0 && (f === doorFace || f === backFace) ? u % 3 === 0 : u % 2 === 0) ? (k > 0 ? plaster : SLAT) : 0;
      return hash(idx, u * 3 + y) < 0.3 ? GLASS_LIT : DIM;
    }
    if (o.stone) return top && (y < sill + 2 || y >= wallTop - 2) ? STONE_DARK : stoneAt(u, y, idx * 5 + f, 6);
    if (o.wall === 'log') return (y - sill) % 4 === 3 ? WOOD_DARK : corner ? TIMBER : pick(WOOD, hash(idx + f, Math.floor((y - sill) / 4)));
    if (o.wall === 'plank') return corner || top ? POST : u % 4 === 3 ? BEAM : pick(BOARD, hash(idx * 3 + f, u >> 2) * 0.99);
    if (post || top) return POST;
    if (k === 0 && fy < 9) return fy === 8 ? POST : u % 4 === 3 ? BEAM : pick(BOARD, hash(idx + f, u >> 2) * 0.99); // the wainscot
    return plaster;
  });
  // a pent roof (hisashi) between the storeys over the street side and the back, and over a one-storey shop's front
  const pent = (f: Front, y: number, from: number, to: number) => {
    for (let u = from; u < to; u++)
      for (let v = -6; v < 0; v++) {
        const yy = y - Math.floor((-v - 1) / 2);
        f.set(u, yy, v, v === -6 ? roof[2] : (u >> 1) % 2 ? roof[0] : roof[1]);
        f.set(u, yy - 1, v, roof[2]);
      }
  };
  if (!o.stone && !o.wall) {
    if (storeys >= 2) {
      for (const fc of [face, OPP[face]]) pent(front(m, fc), floorAt(1) + 1, -2, (fc === 'n' || fc === 's' ? W : D) + 2);
    } else if (shop) pent(front(m, face), sill + 22, 1, (face === 'n' || face === 's' ? W : D) - 1);
  }
  // the roof: kirizuma with the ridge along the street on shops, else hipped or hip-and-gable by the house
  const form: RoofForm = o.form ?? (shop ? (r(9) < 0.75 ? 'kirizuma' : 'irimoya') : r(9) < 0.5 ? 'irimoya' : r(9) < 0.78 ? 'yosemune' : 'kirizuma');
  const alongX = form === 'kirizuma' && shop ? face === 'n' || face === 's' : W >= D;
  const gableC = (a: number, y: number) => (o.stone ? stoneAt(Math.round(a), y, idx, 6) : y <= wallTop + 1 || a < 1 ? POST : o.wall ? pick(BOARD, 0.5) : plaster);
  jroof((x, y, z, c) => grid.set(x, y, z, c), {
    x0, x1, z0, z1, wallTop, rise: Math.max(6, y1 - 1 - wallTop), tiles: roof, form, eave: EAVE, alongX,
    gable: gableC, fx: o.roofFx,
  });
  // a chimney: the forge's big one, or a small one on request
  if (ch) {
    const sz = ch === 2 ? 9 : 5, rise = ch === 2 ? 22 : 6;
    const R = Math.max(8, y1 - 1 - wallTop);
    const hw = (alongX ? D : W) / 2;
    const mid = alongX ? (z0 + z1 - 1) / 2 : (x0 + x1 - 1) / 2;
    const ca = alongX ? x0 + Math.round(W * (ch === 2 ? 0.7 : 0.22 + 0.5 * r(4))) : z0 + Math.round(D * (ch === 2 ? 0.7 : 0.22 + 0.5 * r(4)));
    const cb = Math.round(mid + (ch === 2 ? 1 : r(5) < 0.5 ? -1 : 1) * hw * 0.35);
    for (let y = wallTop; y < wallTop + R + rise; y++)
      for (let a = 0; a < sz; a++)
        for (let b = 0; b < sz; b++) {
          const x = alongX ? ca + a : cb + b, z = alongX ? cb + b : ca + a;
          const lip = y >= wallTop + R + rise - 1;
          const hole = ch === 2 && lip && a > 1 && a < sz - 2 && b > 1 && b < sz - 2;
          grid.set(x, y, z, hole ? 0x1c1714 : lip ? STONE_DARK : stoneAt(a + b, y, idx));
        }
  }
  // the hanging sign beside the door
  if (icon && ICONS[icon]) {
    const f = front(m, face);
    const u = Math.max(3, Math.floor(f.L / 2) - 12);
    hangSign(f, u, y0 + 26 + ICONS[icon].rows.length - 7, ICONS[icon]);
  }
  return m;
}

const OPP: Record<Face, Face> = { n: 's', s: 'n', w: 'e', e: 'w' };

/** the inn: three storeys, a balcony over the door, a big mug sign */
function inn(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = house(p, hf, idx, face, { storeys: 3, roof: ROOFS[0], sign: 'inn', chimney: 1 });
  const f = front(m, face);
  const H = m.y1 - m.y0;
  const floor2 = m.y0 + 5 + Math.round((Math.round(H * 0.7) - 5) / 3);
  // the balcony: a deck one metre out with a railing, over the door
  const c = Math.floor(f.L / 2);
  for (let u = c - 14; u <= c + 14; u++)
    for (let v = -8; v < 0; v++) {
      f.set(u, floor2, v, TIMBER);
      if (v === -8 || Math.abs(u - c) === 14) for (let y = floor2 + 1; y <= floor2 + 7; y++) if (y === floor2 + 7 || (u + v) % 3 === 0 || Math.abs(u - c) === 14) f.set(u, y, v, TIMBER_LIGHT);
    }
  // brackets under it
  for (const u of [c - 13, c, c + 13]) for (let k = 1; k < 7; k++) f.set(u, floor2 - k, -8 + k, TIMBER);
  return m;
}

/** a weapon drawn upright on a front at u, standing on y (kind 0 sword, 1 spear, 2 bow, 3 axe) */
function weapon(f: Front, u: number, y: number, v: number, kind: number): void {
  if (kind === 0) {
    for (let k = 0; k < 3; k++) f.set(u, y + k, v, LEATHER); // grip
    for (let du = -2; du <= 2; du++) f.set(u + du, y + 3, v, GOLD); // guard
    for (let k = 4; k < 13; k++) f.set(u, y + k, v, k === 12 ? STEEL_DARK : STEEL);
    f.set(u, y - 1, v, GOLD);
  } else if (kind === 1) {
    for (let k = 0; k < 17; k++) f.set(u, y + k, v, WOOD_DARK);
    for (let k = 17; k < 21; k++) f.set(u, y + k, v, STEEL);
    f.set(u - 1, y + 17, v, STEEL);
    f.set(u + 1, y + 17, v, STEEL);
    f.set(u, y + 16, v, 0xb63a34);
  } else if (kind === 2) {
    for (let k = 0; k < 15; k++) {
      const bend = Math.round(2.2 * Math.sin((k / 14) * Math.PI));
      f.set(u + bend, y + k, v, WOOD[0]);
      f.set(u - 1, y + k, v, 0xe9e2cf); // the string
    }
  } else {
    for (let k = 0; k < 11; k++) f.set(u, y + k, v, WOOD_DARK);
    for (let k = 7; k < 12; k++) for (let du = 1; du <= 3 - Math.abs(k - 9) * 0.5; du++) f.set(u + du, y + k, v, STEEL);
  }
}

/** a round shield (r grains) facing out of a front, centred at u, y */
function shield(f: Front, u: number, y: number, v: number, r: number, col: number, emblem: number): void {
  for (let a = -r; a <= r; a++)
    for (let b = -r; b <= r; b++) {
      const d = Math.hypot(a, b);
      if (d > r + 0.3) continue;
      f.set(u + a, y + b, v, d > r - 0.9 ? GOLD : Math.abs(a) <= 0 || Math.abs(b) <= 0 ? emblem : col);
    }
  f.set(u, y, v - 1, GOLD); // the boss
}

/** the armory (武具屋): stone ground floor with an open shopfront (counter, racks of swords, spears,
 * bows and shields on the back wall), a striped awning, shields on the upper wall, the sign */
function armory(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = house(p, hf, idx, face, { storeys: 2, roof: ROOFS[1], door: false, sign: '', chimney: 0, margin: 20 });
  const f = front(m, face);
  const sill = m.y0 + 5;
  const L = f.L;
  const openTop = sill + 19, deep = 12;
  // the open front: hollow it, a back wall of dark boards, a floor
  for (let u = 4; u < L - 4; u++)
    for (let y = sill; y < openTop; y++)
      for (let v = 0; v <= deep; v++) f.set(u, y, v, v === deep ? (u % 6 === 0 ? TIMBER : WOOD_DARK) : y === sill ? STONE_DARK : 0);
  for (let u = 3; u < L - 3; u++) for (let v = 0; v < 2; v++) f.set(u, openTop, v, TIMBER); // the lintel
  for (const u of [3, Math.floor(L / 2), L - 4]) for (let y = sill; y < openTop; y++) for (let v = 0; v < 2; v++) f.set(u, y, v, TIMBER); // posts
  // weapons on the back wall: swords, spears, bows and axes in a row, round shields above
  const kinds = [0, 1, 2, 0, 3, 1, 0, 2];
  for (let u = 7, k = 0; u < L - 7; u += 5, k++) weapon(f, u, sill + 3, deep - 1, kinds[k % kinds.length]);
  for (let u = 10, k = 0; u < L - 9; u += 13, k++) shield(f, u, openTop - 4, deep - 1, 3, k % 2 ? 0x3f6fae : 0xb63a34, GOLD);
  // the counter across the front with a sword and helmets on it
  for (let u = 5; u < L - 5; u++)
    for (let y = sill + 1; y < sill + 8; y++) for (let v = 1; v < 4; v++) f.set(u, y, v, y === sill + 7 ? TIMBER_LIGHT : pick(WOOD, ((u >> 2) & 3) / 4));
  for (let u = Math.floor(L / 2) - 12; u < Math.floor(L / 2) - 3; u++) f.set(u, sill + 8, 2, u === Math.floor(L / 2) - 10 ? GOLD : STEEL);
  for (const u of [Math.floor(L / 2) + 6, Math.floor(L / 2) + 14])
    for (let a = -1; a <= 1; a++) for (let y = 0; y < 3; y++) for (let v = 1; v < 4; v++) f.set(u + a, sill + 8 + y, v, y === 2 && a !== 0 ? 0 : STEEL_DARK);
  // the awning over the front: striped cloth sloping out 1.5 m
  for (let u = 2; u < L - 2; u++)
    for (let v = -12; v < 0; v++) {
      const y = openTop + 2 + Math.floor((v + 12) / 4);
      f.set(u, y, v, v === -12 ? 0xf1e8d6 : Math.floor(u / 4) % 2 ? 0xb63a34 : 0xf1e8d6);
    }
  for (const u of [2, L - 3]) for (let k = 0; k < 6; k++) f.set(u, openTop + 1 - Math.floor(k / 2), -k - 1, IRON); // brackets
  // shields on the upper wall and the big sign board in the middle
  const up = openTop + 8;
  for (let u = 9; u < L - 8; u += 14) if (Math.abs(u - L / 2) > 9) shield(f, u, up + 5, -1, 4, Math.floor(u / 14) % 2 ? 0x3f6fae : 0xb63a34, GOLD);
  plaque(f, Math.floor(L / 2), up + 10, -1, ICONS.armory);
  // the hanging sign at the corner
  hangSign(f, 1, openTop + 1, ICONS.armory);
  return m;
}

/** the workshop (工房): a stone forge house with a big chimney, an open forge arch with glowing
 * embers, tools on the wall, the hammer-and-anvil sign */
export function workshop(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = house(p, hf, idx, face, { storeys: 1, stone: true, roof: [0x4b4f57, 0x3f434a, 0x2f3238], door: false, sign: '', chimney: 2, margin: 20 });
  const f = front(m, face);
  const sill = m.y0 + 5;
  const L = f.L, c = Math.floor(L / 2);
  const deep = 10, archH = 17, archW = 11;
  // the forge arch: a round-topped opening, its sides in dark stone
  for (let u = c - archW - 2; u <= c + archW + 2; u++)
    for (let y = sill; y < sill + archH + 4; y++) {
      const du = Math.abs(u - c);
      const top = sill + archH - Math.round((du * du) / (archW * 1.6));
      if (du <= archW && y < top) for (let v = 0; v <= deep; v++) f.set(u, y, v, v === deep ? stoneAt(u, y, 3, 4) : y === sill ? STONE_DARK : 0);
      else if (du <= archW + 2 && y < top + 2) for (let v = 0; v < 2; v++) f.set(u, y, v, STONE_DARK);
    }
  // the hearth inside: a stone bed with embers, a hood above
  for (let u = c - 7; u <= c + 7; u++)
    for (let v = deep - 5; v < deep; v++) {
      for (let y = sill + 1; y < sill + 6; y++) f.set(u, y, v, stoneAt(u, y, 9, 3));
      f.set(u, sill + 6, v, pick(EMBER, hash(u, v)));
      if (hash(u * 3, v) < 0.4) f.set(u, sill + 7, v, EMBER[1]);
    }
  for (let u = c - 8; u <= c + 8; u++) for (let v = deep - 6; v < deep; v++) for (let y = sill + 13; y < sill + 16; y++) f.set(u, y, v, IRON);
  // tools on the inner walls: tongs and hammers
  for (const u of [c - archW + 1, c + archW - 1])
    for (let k = 0; k < 3; k++) {
      const v = 2 + k * 2;
      for (let y = sill + 7; y < sill + 13; y++) f.set(u, y, v, y > sill + 11 ? IRON : WOOD_DARK);
      f.set(u, sill + 12, v + 1, IRON);
    }
  // windows glow from the forge
  plaque(f, c, sill + archH + 13, -1, ICONS.workshop, WOOD_DARK);
  hangSign(f, 2, sill + 26, ICONS.workshop, WOOD_DARK);
  return m;
}

// ---------------------------------------------------------------- tower

export function tower(p: Prop, hf: Heightfield, idx: number, toward: [number, number]): TownModel {
  const m = frame(p, hf, 1, 24);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const W = x1 - x0;
  const cx = (p.min[0] + p.max[0]) / 2, cz = (p.min[2] + p.max[2]) / 2;
  const doorFace = Math.abs(toward[0] - cx) > Math.abs(toward[1] - cz) ? (toward[0] < cx ? 2 : 3) : toward[1] < cz ? 0 : 1;
  shell(m, 0, y1 - 6, 3, (u, y, f, d) => {
    // slit windows, a door, a string course every 3 m
    const c = W / 2;
    if (f === doorFace && Math.abs(u - c) <= 4 && y >= y0 && y < y0 + 20) {
      if (Math.abs(u - c) === 4 || y === y0 + 19) return STONE_DARK;
      return d === 0 ? 0 : pick(DOOR, u % 3 === 0 ? 0.9 : 0.1);
    }
    if (Math.abs(u - c) <= 1 && (y - y0) % 24 >= 10 && (y - y0) % 24 < 17 && y > y0 + 22) return d === 0 ? 0 : GLASS;
    if ((y - y0) % 24 === 0 && y > y0) return STONE_DARK;
    return stoneAt(u, y, idx * 5 + f, 6);
  });
  // the battlement: a jutting band, then merlons and crenels
  for (let z = z0 - 1; z < z1 + 1; z++)
    for (let x = x0 - 1; x < x1 + 1; x++) {
      const edge = x < x0 + 2 || x >= x1 - 2 || z < z0 + 2 || z >= z1 - 2;
      for (let y = y1 - 6; y < y1 - 3; y++) if (edge || y === y1 - 6) grid.set(x, y, z, y === y1 - 6 ? STONE_DARK : stoneAt(x + z, y, idx));
      const u = x - x0 + z - z0;
      if (edge && Math.floor(u / 4) % 2 === 0) for (let y = y1 - 3; y < y1; y++) grid.set(x, y, z, stoneAt(x + z, y, idx + 3));
    }
  // a pole and a jade pennant
  const c = Math.floor((x0 + x1) / 2), d = Math.floor((z0 + z1) / 2);
  for (let y = y1 - 6; y < y1 + 22; y++) grid.set(c, y, d, IRON);
  for (let y = y1 + 12; y < y1 + 21; y++)
    for (let k = 1; k < 14 - Math.abs(y - y1 - 16) * 1.4; k++) grid.set(c + k, y, d, k > 10 ? GOLD : (y + k) % 7 === 0 ? JADE_DARK : JADE);
  return m;
}

// ---------------------------------------------------------------- the gate (two piers and a lintel)

export function gatePart(p: Prop, hf: Heightfield, idx: number): TownModel {
  // the lintel runs along x (the town's gate) or along z (the world's camp gate): the longer side over 8 m
  const alongZ = p.max[2] - p.min[2] > 8 && p.max[2] - p.min[2] > p.max[0] - p.min[0];
  const lintel = p.max[0] - p.min[0] > 8 || alongZ;
  if (!lintel) {
    const m = frame(p, hf, 1, 0);
    const { y0, y1 } = m;
    shell(m, 0, y1, 32, (u, y) => {
      if (y < y0 + 4 || y >= y1 - 3) return STONE_DARK; // plinth and capital
      if ((y - y0) % 12 === 0) return GOLD;
      return stoneAt(u, y, idx * 3, 6);
    });
    // the plinth and capital jut one grain
    const { grid, x0, x1, z0, z1 } = m;
    for (const [ya, yb] of [[y0, y0 + 3], [y1 - 3, y1]])
      for (let y = ya; y < yb; y++)
        for (let z = z0 - 1; z <= z1; z++) for (let x = x0 - 1; x <= x1; x++) if (x < x0 || x >= x1 || z < z0 || z >= z1) grid.set(x, y, z, STONE_DARK);
    return m;
  }
  // the lintel: stone beam, gold trim, a jade diamond plaque on both faces, banners hanging below
  const m = frame(p, hf, 2, 4);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  // the frame reaches down to the ground: start it at the beam (the grid stays tall but empty below)
  for (let y = y0; y < y1; y++)
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        const trim = y === y0 + 1 || y === y1 - 2;
        grid.set(x, y, z, trim ? GOLD : y === y0 || y === y1 - 1 ? STONE_DARK : stoneAt(x - x0 + z, y, 91, 7));
      }
  const cx = Math.floor((x0 + x1) / 2), cy = Math.floor((y0 + y1) / 2);
  // along z: the plaque and the banners on the x faces (the same pattern turned)
  const put = (u: number, y: number, face: number, c: number) => (alongZ ? grid.set(face, y, u, c) : grid.set(u, y, face, c));
  if (alongZ) {
    const cz = Math.floor((z0 + z1) / 2);
    for (const x of [x0 - 1, x1])
      for (let y = y0 - 2; y < y1 + 3; y++)
        for (let z = cz - 9; z <= cz + 9; z++) {
          const d = Math.abs(z - cz) + Math.abs(y - cy) * 1.6;
          if (d <= 9) put(z, y, x, d > 7.5 ? GOLD : d > 3.5 ? JADE : 0xf2ead2);
        }
    for (const bz of [z0 + 34, z1 - 40])
      for (const x of [x0 - 1, x1])
        for (let y = y0 - 26; y < y0; y++)
          for (let z = bz; z < bz + 7; z++) {
            if (y < y0 - 22 && Math.abs(z - bz - 3) < y0 - 22 - y) continue;
            put(z, y, x, z === bz || z === bz + 6 ? JADE_DARK : (y - y0) % 8 === -4 ? GOLD : JADE);
          }
    return m;
  }
  for (const z of [z0 - 1, z1])
    for (let y = y0 - 2; y < y1 + 3; y++)
      for (let x = cx - 9; x <= cx + 9; x++) {
        const d = Math.abs(x - cx) + Math.abs(y - cy) * 1.6;
        if (d <= 9) grid.set(x, y, z, d > 7.5 ? GOLD : d > 3.5 ? JADE : 0xf2ead2);
      }
  // banners inside the piers, both faces
  for (const bx of [x0 + 34, x1 - 40])
    for (const z of [z0 - 1, z1])
      for (let y = y0 - 26; y < y0; y++)
        for (let x = bx; x < bx + 7; x++) {
          const tail = y < y0 - 22 && Math.abs(x - bx - 3) < y0 - 22 - y; // a swallow-tail cut
          if (tail) continue;
          grid.set(x, y, z, x === bx || x === bx + 6 ? JADE_DARK : (y - y0) % 8 === -4 ? GOLD : JADE);
        }
  return m;
}

// ---------------------------------------------------------------- lamp post, parapet, notice board

function lamp(p: Prop, hf: Heightfield): TownModel {
  const m = frame(p, hf, 1, 0);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const c = (x0 + x1 - 1) / 2, d = (z0 + z1 - 1) / 2;
  for (let y = 0; y < y1; y++)
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        const r = Math.max(Math.abs(x - c), Math.abs(z - d));
        if (y < y0 + 3) grid.set(x, y, z, STONE_DARK); // base
        else if (y < y1 - 9 && (r <= 2 || (y < y0 + 15 && r <= 3.5))) grid.set(x, y, z, stoneAt(x + z, y, 5, 4)); // a pedestal to the box below head height
        else if (y >= y1 - 9 && y < y1 - 8) grid.set(x, y, z, IRON); // the lantern's floor
        else if (y >= y1 - 8 && y < y1 - 2) grid.set(x, y, z, r >= 4 && (Math.abs(x - c) >= 4) === (Math.abs(z - d) >= 4) ? IRON : r <= 3 ? GLASS_LIT : 0);
        else if (y >= y1 - 2) grid.set(x, y, z, r <= 4 - (y - (y1 - 2)) * 2 ? IRON : 0);
      }
  return m;
}

export function parapet(p: Prop, hf: Heightfield, idx: number): TownModel {
  if (p.look === 'palisade') return palisade(p, hf, idx);
  const m = frame(p, hf, 1, 0);
  const { grid, x0, x1, z0, z1, y1 } = m;
  for (let y = 0; y < y1; y++)
    for (let z = z0 - 1; z < z1 + 1; z++)
      for (let x = x0 - 1; x < x1 + 1; x++) {
        const out = x < x0 || x >= x1 || z < z0 || z >= z1;
        if (y >= y1 - 2) grid.set(x, y, z, STONE_DARK); // the cap juts
        else if (!out) grid.set(x, y, z, stoneAt(x + z - x0 - z0, y, idx * 11, 6));
      }
  return m;
}

/** open world P1: the camp's palisade: sharpened log stakes side by side, two lashing rails, uneven heights */
function palisade(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 1, 3);
  const { grid, x0, x1, z0, z1, y1 } = m;
  const alongX = x1 - x0 >= z1 - z0;
  const L = alongX ? x1 - x0 : z1 - z0, T = alongX ? z1 - z0 : x1 - x0;
  const set = (a: number, y: number, b: number, c: number) => (alongX ? grid.set(x0 + a, y, z0 + b, c) : grid.set(x0 + b, y, z0 + a, c));
  const LOG = 5;
  for (let a0 = 0; a0 < L; a0 += LOG) {
    const k = a0 / LOG + idx * 7;
    const top = y1 - 1 + Math.floor(((k * 37) % 5) - 2);
    const bark = k % 3 === 0 ? TIMBER : TIMBER_LIGHT;
    for (let y = 0; y <= top + 2; y++)
      for (let a = a0; a < Math.min(L, a0 + LOG); a++)
        for (let b = 0; b < T; b++) {
          const da = Math.abs(a - a0 - 2), db = Math.abs(b - (T - 1) / 2);
          if (y > top) {
            // the point: narrower each grain up
            if (Math.max(da, db * (5 / Math.max(1, T))) > 2 - (y - top)) continue;
          } else if (a === a0 + LOG - 1 && y % 4 === 0) continue; // the gap between logs
          set(a, y, b, y > top ? TIMBER_LIGHT : da === 2 ? TIMBER : bark);
        }
  }
  // two rails lashed across, on both faces
  for (const ry of [Math.round(y1 * 0.3), Math.round(y1 * 0.72)])
    for (let a = 0; a < L; a++) for (const b of [-1, T]) for (let y = ry; y < ry + 2; y++) set(a, y, b, a % 10 === 2 ? 0x6a5a3a : TIMBER);
  return m;
}

export function board(p: Prop, hf: Heightfield): TownModel {
  const m = frame(p, hf, 3, 2);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const alongX = x1 - x0 >= z1 - z0;
  const L = alongX ? x1 - x0 : z1 - z0, T = alongX ? z1 - z0 : x1 - x0;
  const set = (a: number, y: number, b: number, c: number) => (alongX ? grid.set(x0 + a, y, z0 + b, c) : grid.set(x0 + b, y, z0 + a, c));
  const mid = Math.floor(T / 2);
  // two posts
  for (const a0 of [0, L - 3]) for (let y = 0; y < y1 - 3; y++) for (let a = a0; a < a0 + 3; a++) for (let b = mid - 1; b <= mid + 1; b++) set(a, y, b, TIMBER);
  // the panel, framed, with notes pinned on both faces
  const pa = y0 + 7, pb = y1 - 5;
  for (let y = pa; y < pb; y++)
    for (let a = 3; a < L - 3; a++) {
      const edge = y === pa || y === pb - 1 || a === 3 || a === L - 4;
      set(a, y, mid, edge ? TIMBER : TIMBER_LIGHT);
      for (const b of [mid - 1, mid + 1]) {
        if (edge) {
          set(a, y, b, TIMBER);
          continue;
        }
        const nx = Math.floor((a - 4) / 6), ny = Math.floor((y - pa - 1) / 5);
        const inNote = (a - 4) % 6 < 5 && (y - pa - 1) % 5 < 4 && hash(nx * 7 + b, ny) < 0.7;
        if (!inNote) continue;
        const ink = (y - pa - 1) % 5 === 2 && (a - 4) % 6 >= 1 && (a - 4) % 6 <= 3;
        set(a, y, b, ink ? pick(PAPER_INK, hash(nx, ny + b)) : pick(PAPER, hash(nx + b, ny)));
      }
    }
  // a little shingled roof
  for (let a = -2; a < L + 2; a++)
    for (let b = -3; b < T + 3; b++) {
      const top = y1 - 1 - Math.floor(Math.abs(b - mid) / 2);
      grid.set(alongX ? x0 + a : x0 + b, top, alongX ? z0 + b : z0 + a, Math.abs(b - mid) < 1 ? JADE_DARK : JADE);
      grid.set(alongX ? x0 + a : x0 + b, top - 1, alongX ? z0 + b : z0 + a, JADE_DARK);
    }
  return m;
}

// ---------------------------------------------------------------- street furniture

/** a slim street lamp: a stone foot, an iron post, a glowing lantern with a cap */
function streetLamp(p: Prop, hf: Heightfield): TownModel {
  // a wooden post lantern (行灯): a dark post on a stone foot, a paper box lit from inside, a little tiled cap
  const m = frame(p, hf, 2, 3);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const c = Math.floor((x0 + x1 - 1) / 2), d = Math.floor((z0 + z1 - 1) / 2);
  for (let y = 0; y < y1 + 2; y++) {
    const top = y1 - y; // grains below the top
    for (let a = -3; a <= 3; a++)
      for (let b = -3; b <= 3; b++) {
        const r = Math.max(Math.abs(a), Math.abs(b));
        let col = 0;
        if (y < y0 + 2) col = r <= 1 ? STONE_DARK : 0;
        else if (top > 8) col = r === 0 || (a === 1 && b === 0) ? 0x3b2a1f : 0;
        else if (top === 8) col = r <= 2 ? 0x3b2a1f : 0;
        else if (top >= 2) col = r <= 2 ? (r === 2 && (Math.abs(a) === 2 && Math.abs(b) === 2) ? 0x3b2a1f : r === 2 ? (top % 3 === 0 ? 0x3b2a1f : 0xf3e2b8) : GLASS_LIT) : 0;
        else if (top >= 0) col = r <= 3 - top ? (r === 3 - top ? 0x3a3c40 : 0x4c4f54) : 0;
        else col = r === 0 && top === -1 ? 0x3a3c40 : 0;
        if (col) grid.set(c + a, y, d + b, col);
      }
  }
  return m;
}

/** a market stall: a counter with goods at the front, corner posts, a striped cloth awning */
function stall(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = frame(p, hf, 4, 2);
  const f = front(m, face);
  const { y0, y1 } = m;
  const [ca, cb] = pick(AWNINGS, hash(idx, 5));
  const L = f.L, T = f.T;
  // posts
  for (const u of [0, L - 2]) for (const v of [1, T - 2]) for (let y = 0; y < y1 - 2; y++) for (let a = 0; a < 2; a++) f.set(u + a, y, v, TIMBER);
  // the counter and its goods
  for (let u = 1; u < L - 1; u++)
    for (let v = 0; v < 6; v++) {
      for (let y = y0; y < y0 + 8; y++) f.set(u, y, v, y === y0 + 7 ? TIMBER_LIGHT : v === 0 ? pick(WOOD, ((u >> 1) & 3) / 4) : TIMBER);
      if (v >= 1 && v <= 4 && hash(u * 7 + idx, v) < 0.75) {
        const g = pick(GOODS, hash(Math.floor(u / 3) + idx, Math.floor(v / 2)));
        f.set(u, y0 + 8, v, g);
        if (hash(u, v * 11 + idx) < 0.35) f.set(u, y0 + 9, v, g);
      }
    }
  // side boards and a back board at counter height, so the whole collision box reads solid
  for (let v = 0; v < T; v++)
    for (const u of [0, 1, L - 2, L - 1]) for (let y = y0; y < y0 + 8; y++) f.set(u, y, v, y === y0 + 7 ? TIMBER_LIGHT : pick(WOOD, ((v >> 1) & 3) / 4));
  for (let u = 0; u < L; u++) for (let y = y0; y < y0 + 8; y++) f.set(u, y, T - 1, y === y0 + 7 ? TIMBER_LIGHT : pick(WOOD, ((u >> 1) & 3) / 4));
  // a back shelf with jars
  for (let u = 2; u < L - 2; u++) for (let y = y0; y < y0 + 12; y++) f.set(u, y, T - 2, y === y0 + 11 || y === y0 + 6 ? TIMBER_LIGHT : y > y0 + 6 && hash(u, y) < 0.5 ? pick(GOODS, hash(u + 3, y)) : 0);
  // the awning: high at the back, low at the front, overhanging two grains
  for (let u = -1; u <= L; u++)
    for (let v = -2; v < T; v++) {
      const y = y1 - 1 - Math.floor((T - 1 - v) / 5);
      f.set(u, y, v, Math.floor((u + 1) / 3) % 2 ? ca : cb);
      if (v === -2 && (u & 1)) f.set(u, y - 1, v, ca); // a scalloped edge
    }
  return m;
}

function crate(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 1, 0);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  for (let y = 0; y < y1; y++)
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        if (y < y0) {
          if (y >= y0 - 2) grid.set(x, y, z, STONE_DARK);
          continue;
        }
        const ex = x === x0 || x === x1 - 1, ez = z === z0 || z === z1 - 1, ey = y === y0 || y === y1 - 1;
        const edges = (ex ? 1 : 0) + (ez ? 1 : 0) + (ey ? 1 : 0);
        const diag = (ex || ez) && Math.abs((ex ? z - z0 : x - x0) - (y - y0)) < 1;
        grid.set(x, y, z, edges >= 2 || diag ? WOOD_DARK : pick(WOOD, hash(idx + y, (x + z) >> 1)));
      }
  return m;
}

function barrel(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 1, 0);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2, R = (x1 - x0) / 2;
  const H = y1 - y0;
  for (let y = y0 - 2; y < y1; y++) {
    const t = (y - y0) / H;
    const r = R * (0.84 + 0.16 * Math.sin(Math.PI * Math.min(1, Math.max(0, t))));
    for (let z = z0 - 1; z <= z1; z++)
      for (let x = x0 - 1; x <= x1; x++) {
        const d = Math.hypot(x - cx, z - cz);
        if (d > r) continue;
        const hoop = y === y0 + 1 || y === y1 - 2 || y === y0 + Math.floor(H / 2);
        grid.set(x, y, z, y === y1 - 1 && d < r - 1 ? WOOD_DARK : hoop ? IRON : pick(WOOD, hash(Math.floor(Math.atan2(z - cz, x - cx) * 3) + idx, 1)));
      }
  }
  return m;
}

/** the plaza fountain: a round stone basin of water, a pedestal, an upper bowl, a jade finial */
function fountain(p: Prop, hf: Heightfield): TownModel {
  // (world loop round 4) a square stone pond (a water basin of the town square): a kerb of cut stone, the water, a
  // tall stone lantern rising from a rock in the middle with water running down from its fire box
  const m = frame(p, hf, 1, 2);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2, R = (x1 - x0) / 2 - 0.5;
  const rim = y0 + 6;
  const top = y1 - 1;
  for (let z = z0; z < z1; z++)
    for (let x = x0; x < x1; x++) {
      const d = Math.max(Math.abs(x - cx), Math.abs(z - cz));
      const dr = Math.hypot(x - cx, z - cz);
      if (d > R) continue;
      for (let y = 0; y < y1 + 2; y++) {
        let c = 0;
        if (d > R - 3) c = y < rim ? stoneAt(Math.round(x + z), y, 4, 5) : y === rim ? STONE_DARK : 0;
        else if (y < rim - 2) c = y < y0 + 2 ? STONE_DARK : 0x3f6f8f;
        else if (y === rim - 2) c = hash(x, z) < 0.08 ? WATER_LIGHT : WATER;
        if (dr <= 4.5 && y >= rim - 2 && y < rim + 2) c = stoneAt(x * 3 + z, y, 7, 3); // the rock
        if (d <= 1.5 && y >= rim + 2 && y < top - 10) c = stoneAt(x + z, y, 6, 3); // the shaft
        if (d <= 3.5 && y >= top - 10 && y < top - 8) c = STONE_DARK; // the platform
        if (d <= 2.5 && y >= top - 8 && y < top - 4) c = d <= 1.5 && Math.abs(x - cx) < 1 !== Math.abs(z - cz) < 1 ? 0 : stoneAt(x + z, y, 9, 3); // the fire box
        if (y >= top - 4 && y < top - 1 && d <= 4.5 - (y - (top - 4)) * 1.2) c = 0x8d877d; // the cap
        if (d <= 0.5 && y >= top - 1) c = 0x8d877d;
        // water running down from the fire box into the pond
        if (Math.abs(x - cx) <= 0.5 && d > 1.5 && d <= 2.5 && y > rim - 2 && y < top - 10 && hash(z, y >> 1) < 0.6) c = WATER_LIGHT;
        if (c) grid.set(x, y, z, c);
      }
    }
  return m;
}

/** the market well: a round stone ring, two posts, a little roof, a winch and a bucket */
function well(p: Prop, hf: Heightfield): TownModel {
  const m = frame(p, hf, 3, 3);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2, R = (x1 - x0) / 2 - 0.5;
  const ring = y0 + 7;
  for (let z = z0; z < z1; z++)
    for (let x = x0; x < x1; x++) {
      const d = Math.hypot(x - cx, z - cz);
      if (d > R) continue;
      for (let y = 0; y <= ring; y++) {
        if (d > R - 2.2) grid.set(x, y, z, y === ring ? STONE_DARK : stoneAt(Math.round(Math.atan2(z - cz, x - cx) * 8), y, 2, 3));
        else if (y === ring - 4) grid.set(x, y, z, 0x2c4a5e);
      }
    }
  const c = Math.round(cx), d = Math.round(cz);
  for (const s of [-1, 1]) for (let y = ring; y < y1 - 3; y++) for (let a = 0; a < 2; a++) grid.set(c + s * Math.round(R - 1) + a * s, y, d, TIMBER);
  for (let x = Math.round(cx - R + 1); x <= Math.round(cx + R - 1); x++) grid.set(x, y1 - 7, d, WOOD_DARK); // the winch
  for (let y = y1 - 11; y < y1 - 7; y++) grid.set(c, y, d, 0xbca98a); // the rope
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let y = y1 - 14; y < y1 - 11; y++) grid.set(c + a, y, d + b, y === y1 - 14 ? IRON : WOOD[0]);
  for (let z = z0 - 3; z < z1 + 3; z++)
    for (let x = Math.round(cx - R - 2); x <= Math.round(cx + R + 2); x++) {
      const a = Math.abs(z - cz);
      const top = y1 - Math.floor(a / 2);
      grid.set(x, top, z, a < 1 ? ROOFS[0][2] : ROOFS[0][(Math.floor(a) >> 1) % 2]);
    }
  return m;
}

/** a bench: seat and backrest of planks on stone feet, the seat facing `face` */
function bench(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = frame(p, hf, 1, 0);
  const f = front(m, face);
  const { y0, y1 } = m;
  const seat = y0 + 5;
  for (let u = 0; u < f.L; u++) {
    const foot = u < 2 || u >= f.L - 2;
    for (let v = 0; v < f.T; v++) {
      for (let y = 0; y < seat; y++) if (foot && v < f.T - 1) f.set(u, y, v, STONE_DARK);
      if (v < f.T - 1) f.set(u, seat, v, pick(WOOD, ((v >> 1) + idx) % 3 / 3));
    }
    for (let y = seat + 1; y < y1; y++) f.set(u, y, f.T - 1, y === y1 - 1 || y === seat + 3 ? TIMBER : (foot ? TIMBER : 0));
  }
  return m;
}

/** a clipped hedge with a few flowers */
function hedge(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 1, 1);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  for (let z = z0; z < z1; z++)
    for (let x = x0; x < x1; x++) {
      const edge = Math.min(x - x0, x1 - 1 - x, z - z0, z1 - 1 - z);
      const top = y1 - (edge === 0 ? 1 : 0) - (hash(x, z) < 0.3 ? 1 : 0);
      for (let y = 0; y < top; y++) {
        if (y < y0 && edge > 0) continue;
        const c = y === top - 1 && hash(x * 3 + idx, z) < 0.06 ? pick(FLOWERS, hash(x, z + idx)) : y < y0 + 2 ? LEAF_DARK : pick(LEAF, (Math.floor(y / 3) * 0.37 + idx * 0.13) % 1);
        grid.set(x, y, z, c);
      }
    }
  return m;
}

/** a tree: a trunk in the collision box, a lumpy crown of leaves above head height */
function tree(p: Prop, hf: Heightfield, idx: number): TownModel {
  const side = 16;
  const m = frame(p, hf, side, 2);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2;
  const H = y1 - y0;
  const R = Math.min(side + 3, Math.round(H * 0.32)), RY = Math.round(H * 0.3);
  const cy = y1 - RY - 1;
  // trunk with two branches into the crown
  // the trunk flares to the collision box below head height (roots and a thick bole), so nothing invisible blocks
  const flare = Math.max(1, Math.floor(Math.min(x1 - x0, z1 - z0) / 2));
  for (let y = 0; y < cy; y++) {
    const w = y < y0 + 6 ? flare : y < y0 + 15 ? Math.max(1, flare - 1) : 1;
    for (let a = -w; a <= w; a++) for (let b = -w; b <= w; b++) {
      if (w > 1 && Math.abs(a) === w && Math.abs(b) === w) continue; // round the corners
      if (y >= y0 - 1 || (Math.abs(a) + Math.abs(b) < 2)) grid.set(Math.round(cx) + a, y, Math.round(cz) + b, BARK);
    }
  }
  const tint = hash(idx, 3);
  const lumps: [number, number, number, number][] = [[0, 0, 0, 1]];
  for (let k = 0; k < 5; k++) {
    const a = hash(idx, k) * Math.PI * 2;
    lumps.push([Math.cos(a) * R * 0.55, (hash(idx + 1, k) - 0.4) * RY * 0.8, Math.sin(a) * R * 0.55, 0.62]);
  }
  for (let y = cy - RY - 2; y < y1; y++)
    for (let z = Math.round(cz - R - 2); z <= Math.round(cz + R + 2); z++)
      for (let x = Math.round(cx - R - 2); x <= Math.round(cx + R + 2); x++) {
        let lump = -1;
        for (let k = 0; k < lumps.length; k++) {
          const [lx, ly, lz, s] = lumps[k];
          const dx = (x - cx - lx) / (R * s), dy = (y - cy - ly) / (RY * s), dz = (z - cz - lz) / (R * s);
          if (dx * dx + dy * dy + dz * dz <= 1) {
            lump = k;
            break;
          }
        }
        if (lump < 0) continue;
        // leaf colour in bands per lump (runs of one colour mesh as few quads), darker underneath
        const shade = y < cy - RY * 0.4 ? LEAF_DARK : pick(LEAF, (Math.floor(y / 3) * 0.37 + lump * 0.29 + tint) % 1);
        grid.set(x, y, z, shade);
      }
  return m;
}

// ---------------------------------------------------------------- the facilities' yards

/** a weapon rack: two posts and rails with swords and spears (or bows and axes) on the front */
function rack(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = frame(p, hf, 2, 4);
  const f = front(m, face);
  const { y0, y1 } = m;
  const v = Math.floor(f.T / 2);
  for (const u of [0, f.L - 2]) for (let y = 0; y < y1 - 1; y++) for (let a = 0; a < 2; a++) for (let w = v - 1; w <= v + 1; w++) f.set(u + a, y, w, y < y0 ? STONE_DARK : TIMBER);
  for (const y of [y0 + 2, y0 + 11, y1 - 2]) for (let u = 0; u < f.L; u++) f.set(u, y, v, TIMBER_LIGHT);
  const set = idx % 2 ? [1, 2, 1, 3, 2, 1] : [0, 1, 0, 0, 1, 0];
  for (let u = 3, k = 0; u < f.L - 3; u += 3, k++) weapon(f, u, y0 + 1, v - 1, set[k % set.length]);
  for (let u = 3, k = 0; u < f.L - 3; u += 3, k++) if (k % 2) weapon(f, u + 1, y0 + 1, v + 1, idx % 2 ? 2 : 0);
  return m;
}

/** a display stand: a dummy wearing a breastplate and a helmet, a cloak behind */
function stand(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = frame(p, hf, 3, 3);
  const f = front(m, face);
  const { y0, y1 } = m;
  const c = Math.floor(f.L / 2), v = Math.floor(f.T / 2);
  for (let u = c - 3; u <= c + 3; u++) for (let w = v - 3; w <= v + 3; w++) for (let y = 0; y < y0 + 1; y++) f.set(u, y, w, STONE_DARK);
  for (let y = y0 + 1; y < y1 - 3; y++) f.set(c, y, v, WOOD_DARK);
  const chest = y1 - 7;
  for (let u = c - 3; u <= c + 3; u++)
    for (let y = chest - 6; y <= chest; y++)
      for (let w = v - 1; w <= v + 1; w++) {
        const shoulder = y === chest && Math.abs(u - c) === 3;
        f.set(u, y, w, shoulder ? GOLD : w === v - 1 && (u === c || y === chest - 3) ? STEEL_DARK : STEEL);
      }
  for (let u = c - 2; u <= c + 2; u++) for (let y = chest + 1; y <= chest + 4; y++) for (let w = v - 2; w <= v + 2; w++) {
    const visor = w === v - 2 && y === chest + 2 && u !== c;
    if (Math.abs(u - c) + Math.max(0, y - chest - 3) <= 2 + 0) f.set(u, y, w, visor ? 0x1c1c1e : y === chest + 4 ? 0xb63a34 : STEEL);
  }
  for (let u = c - 3; u <= c + 3; u++) for (let y = chest - 8; y <= chest; y++) f.set(u, y, v + 2, idx % 2 ? 0x3f6fae : 0xb63a34);
  return m;
}

/** an anvil on a wooden stump */
function anvil(p: Prop, hf: Heightfield, _idx: number, face: Face): TownModel {
  const m = frame(p, hf, 2, 1);
  const f = front(m, face);
  const { y0, y1 } = m;
  const c = Math.floor(f.L / 2), v = Math.floor(f.T / 2);
  for (let u = c - 2; u <= c + 2; u++) for (let w = v - 2; w <= v + 2; w++) for (let y = 0; y < y0 + 3; y++) f.set(u, y, w, y >= y0 + 2 ? 0xa8835a : BARK);
  for (let y = y0 + 3; y < y1; y++) {
    const top = y >= y1 - 2, waist = y < y1 - 2 && y > y0 + 3;
    const hw = top ? Math.floor(f.L / 2) - 1 : waist ? 1 : 2;
    for (let u = c - hw; u <= c + hw; u++) for (let w = v - 1; w <= v + 1; w++) {
      if (top && u > c + 2 && (Math.abs(w - v) > 0 || y === y1 - 2 && u > c + hw - 2)) continue; // the horn tapers
      f.set(u, y, w, top && y === y1 - 1 ? STEEL_DARK : IRON);
    }
  }
  f.set(c - 1, y1, v, STEEL_DARK); // a hammer on it
  for (let u = c - 1; u <= c + 3; u++) f.set(u, y1, v + 1, u < c + 1 ? IRON : WOOD_DARK);
  return m;
}

/** a workbench: a plank top on legs, a vice, tools and a few boards */
function workbench(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = frame(p, hf, 2, 2);
  const f = front(m, face);
  const { y0, y1 } = m;
  const top = y1 - 1;
  for (const u of [1, f.L - 2]) for (const v of [1, f.T - 2]) for (let y = 0; y < top; y++) f.set(u, y, v, y < y0 ? STONE_DARK : WOOD_DARK);
  for (let u = 0; u < f.L; u++) for (let v = 0; v < f.T; v++) f.set(u, top, v, pick(WOOD, ((v >> 1) + idx) % 3 / 3));
  for (let u = 1; u < f.L - 1; u++) f.set(u, y0 + 2, Math.floor(f.T / 2), WOOD_DARK); // the stretcher
  // a vice at the left end, a saw and a hammer, a stack of boards
  for (let y = top + 1; y < top + 3; y++) for (let u = 1; u < 3; u++) f.set(u, y, 0, IRON);
  for (let u = 5; u < 11; u++) f.set(u, top + 1, 1, u < 6 ? WOOD_DARK : STEEL);
  for (let u = 12; u < 15; u++) f.set(u, top + 1, 2, u === 12 ? IRON : WOOD_DARK);
  for (let u = f.L - 9; u < f.L - 1; u++) for (let y = top + 1; y < top + 3; y++) f.set(u, y, f.T - 3, 0xc49a62);
  return m;
}

/** a water trough: a plank box full of water */
function trough(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 1, 0);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  for (let y = 0; y < y1; y++)
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        const wall = x === x0 || x === x1 - 1 || z === z0 || z === z1 - 1;
        if (y < y0 + 1) grid.set(x, y, z, y < y0 ? STONE_DARK : WOOD_DARK);
        else if (wall) grid.set(x, y, z, y === y1 - 1 ? TIMBER : pick(WOOD, hash(idx + y, x + z)));
        else if (y === y1 - 2) grid.set(x, y, z, hash(x, z) < 0.1 ? WATER_LIGHT : WATER);
      }
  return m;
}

/** a pile of logs along the long side: bark sides, pale ring ends */
function logpile(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 1, 0);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const alongX = x1 - x0 >= z1 - z0;
  const span = alongX ? z1 - z0 : x1 - x0;
  const r = 2.5; // log radius in grains
  const rows = Math.floor((y1 - y0) / (2 * r - 0.6));
  for (let row = 0; row < rows; row++) {
    const n = Math.floor((span - row * r) / (2 * r));
    for (let k = 0; k < n; k++) {
      const cb = (alongX ? z0 : x0) + r + row * r + k * 2 * r - 0.5, cy = y0 + r + row * (2 * r - 0.8);
      for (let a = alongX ? x0 : z0; a < (alongX ? x1 : z1); a++)
        for (let b = Math.floor(cb - r); b <= Math.ceil(cb + r); b++)
          for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
            const d = Math.hypot(b - cb, y - cy);
            if (d > r) continue;
            const end = a === (alongX ? x0 : z0) || a === (alongX ? x1 : z1) - 1;
            const c = end ? (d < 1 ? 0xb8915c : d < r - 0.7 ? 0xd9b77e : BARK) : hash(a + idx, b + y) < 0.2 ? WOOD_DARK : BARK;
            if (alongX) grid.set(a, y, b, c);
            else grid.set(b, y, a, c);
          }
    }
  }
  for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) for (let y = 0; y < y0; y++) grid.set(x, y, z, STONE_DARK);
  return m;
}

/** a heap of ore in a plank bin: grey stone, rusty iron ore, a few blue crystals */
function orepile(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 1, 0);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2;
  const rx = (x1 - x0) / 2, rz = (z1 - z0) / 2, H = y1 - y0;
  for (let z = z0; z < z1; z++)
    for (let x = x0; x < x1; x++) {
      const bin = x === x0 || x === x1 - 1 || z === z0 || z === z1 - 1;
      const d = Math.hypot((x - cx) / rx, (z - cz) / rz);
      const top = y0 + Math.round(H * Math.max(0, 1 - d * d) * (0.85 + 0.3 * hash(x, z)));
      for (let y = 0; y < Math.max(bin ? y0 + 4 : 0, top); y++) {
        if (bin && y >= y0 && y < y0 + 4) {
          grid.set(x, y, z, TIMBER);
          continue;
        }
        if (y < y0) {
          grid.set(x, y, z, STONE_DARK);
          continue;
        }
        const h = hash(x * 7 + y + idx, z * 3 + y);
        grid.set(x, y, z, h < 0.18 ? 0xa0522d : h < 0.26 ? 0x7c3f22 : h < 0.3 ? 0x6fb3e0 : pick(STONE, h));
      }
    }
  return m;
}

/** The model of one town prop, or null for kinds this file does not draw (bridge, railing, rock). */
// ---------------------------------------------------------------- M7 war maps

const BIRCH_BARK = [0xeeeae0, 0xe4dfd2, 0xf4f1ea];
const BIRCH_MARK = 0x3a3530;
const BIRCH_LEAF = [0x9fc25a, 0xb3cf62, 0x8db450, 0xc6d870];
const BIRCH_LEAF_DARK = 0x6f9442;
const BRONZE = [0x8f6a2e, 0xa77c36, 0x7a5826];
const ROOF_SLATE = [0x55606a, 0x4a545d, 0x3d464e];

/** a white birch: a slim pale trunk with dark marks, a tall light crown of a few lumps */
function birch(p: Prop, hf: Heightfield, idx: number): TownModel {
  const side = 12;
  const m = frame(p, hf, side, 2);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = Math.round((x0 + x1 - 1) / 2), cz = Math.round((z0 + z1 - 1) / 2);
  const H = y1 - y0;
  const R = Math.min(side + 1, Math.round(H * 0.17)), RY = Math.round(H * 0.32);
  const cy = y1 - RY - 1;
  const w = Math.max(1, Math.floor(Math.min(x1 - x0, z1 - z0) / 2) - 1);
  for (let y = 0; y < y1 - 4; y++)
    for (let a = -w; a <= w; a++)
      for (let b = -w; b <= w; b++) {
        if (w > 1 && Math.abs(a) === w && Math.abs(b) === w) continue;
        const mark = hash(idx * 7 + y, a * 3 + b) < 0.12 || (y % 9 === 4 && hash(idx, y) < 0.6);
        grid.set(cx + a, y, cz + b, mark ? BIRCH_MARK : pick(BIRCH_BARK, hash(y, idx)));
      }
  // a few thin branches up into the crown
  for (let k = 0; k < 4; k++) {
    const a = hash(idx, k + 11) * Math.PI * 2, len = 3 + Math.floor(hash(idx, k + 21) * 4);
    const ys = cy - RY * 0.3 + k * 3;
    for (let t = 1; t <= len; t++) grid.set(cx + Math.round(Math.cos(a) * t), Math.round(ys + t * 0.7), cz + Math.round(Math.sin(a) * t), BIRCH_BARK[0]);
  }
  const tint = hash(idx, 5);
  const lumps: [number, number, number, number][] = [[0, 0, 0, 1]];
  for (let k = 0; k < 4; k++) {
    const a = hash(idx, k + 30) * Math.PI * 2;
    lumps.push([Math.cos(a) * R * 0.5, (hash(idx + 2, k) - 0.5) * RY * 0.9, Math.sin(a) * R * 0.5, 0.65]);
  }
  for (let y = cy - RY - 2; y < y1; y++)
    for (let z = cz - R - 2; z <= cz + R + 2; z++)
      for (let x = cx - R - 2; x <= cx + R + 2; x++) {
        let lump = -1;
        for (let k = 0; k < lumps.length; k++) {
          const [lx, ly, lz, sc] = lumps[k];
          const dx = (x - cx - lx) / (R * sc), dy = (y - cy - ly) / (RY * sc), dz = (z - cz - lz) / (R * sc);
          if (dx * dx + dy * dy + dz * dz <= 1) {
            lump = k;
            break;
          }
        }
        if (lump < 0 || hash(x * 31 + z, y) < 0.08) continue; // airy: a few gaps in the leaves
        grid.set(x, y, z, y < cy - RY * 0.45 ? BIRCH_LEAF_DARK : pick(BIRCH_LEAF, (Math.floor(y / 3) * 0.41 + lump * 0.23 + tint) % 1));
      }
  return m;
}

/** a bell tower post: a square stone pier in courses, its top broken off unevenly */
function belfryPost(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 1, 0);
  const { grid, x0, x1, z0, z1, y1 } = m;
  for (let y = 0; y < y1; y++)
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        const edge = x === x0 || x === x1 - 1 || z === z0 || z === z1 - 1;
        if (y >= y1 - 3 && edge && hash(x * 13 + z, idx) < 0.35) continue; // the worn top
        grid.set(x, y, z, stoneAt(x + z - x0 - z0, y, idx * 3, 4));
      }
  // a jutting plinth at the foot
  for (let y = 0; y < Math.min(y1, 10); y++)
    for (let z = z0 - 1; z < z1 + 1; z++)
      for (let x = x0 - 1; x < x1 + 1; x++) if (x < x0 || x >= x1 || z < z0 || z >= z1) grid.set(x, y, z, y === 9 ? STONE_DARK : stoneAt(x + z, y, idx + 9, 5));
  return m;
}

/** the belfry: a stone slab on the four posts, a slate pyramid roof over it and the bronze bell hanging under it */
function belfry(p: Prop, _hf: Heightfield, idx: number): TownModel {
  const g = TOWN_GRAIN;
  const W = Math.round((p.max[0] - p.min[0]) / g), D = Math.round((p.max[2] - p.min[2]) / g);
  const slab = Math.round((p.max[1] - p.min[1]) / g);
  const hang = Math.round(3.2 / g), roof = Math.round(Math.min(W, D) / 2.2);
  const side = 2;
  const grid = new VoxGrid(W + 2 * side, hang + slab + roof, D + 2 * side);
  const base = p.min[1] - hang * g;
  const x0 = side, x1 = side + W, z0 = side, z1 = side + D, y0 = hang, y1 = hang + slab;
  // the slab: a cornice band, open in the middle (the bell's shaft)
  const cxg = (x0 + x1) / 2, czg = (z0 + z1) / 2;
  for (let y = y0; y < y1; y++)
    for (let z = z0 - 1; z < z1 + 1; z++)
      for (let x = x0 - 1; x < x1 + 1; x++) {
        const out = x < x0 || x >= x1 || z < z0 || z >= z1;
        if (out && y !== y0 && y !== y1 - 1) continue;
        grid.set(x, y, z, y === y0 || y === y1 - 1 ? STONE_DARK : stoneAt(x + z, y, idx, 6));
      }
  // the roof: a stepped slate pyramid, a finial
  for (let k = 0; k < roof; k++) {
    const inset = k - 1;
    for (let z = z0 + inset; z < z1 - inset; z++)
      for (let x = x0 + inset; x < x1 - inset; x++) {
        const rim = x === x0 + inset || x === x1 - inset - 1 || z === z0 + inset || z === z1 - inset - 1;
        if (rim || k === roof - 1) grid.set(x, y1 + k, z, pick(ROOF_SLATE, (k * 0.37 + (x + z) * 0.11) % 1));
      }
  }
  for (let y = y1 + roof - 1; y < y1 + roof; y++) grid.set(Math.floor(cxg), y, Math.floor(czg), GOLD);
  // the bell: a yoke beam, the bronze bell flaring down, a clapper
  for (let x = Math.floor(cxg) - 8; x <= Math.floor(cxg) + 8; x++) for (let y = y0 - 2; y < y0; y++) grid.set(x, y, Math.floor(czg), WOOD_DARK);
  const bh = hang - 6;
  for (let y = 0; y < bh; y++) {
    const t = 1 - y / bh; // 0 at the crown, 1 at the lip
    const r = 3 + Math.round(t * t * 6);
    const yy = y0 - 3 - y;
    for (let z = -r; z <= r; z++)
      for (let x = -r; x <= r; x++) {
        const d = Math.hypot(x, z);
        if (d > r + 0.3 || (d < r - 1.5 && y > 1)) continue; // hollow below the crown
        grid.set(Math.floor(cxg) + x, yy, Math.floor(czg) + z, y === bh - 1 ? BRONZE[2] : pick(BRONZE, ((y * 0.29 + x * 0.07) % 1 + 1) % 1));
      }
  }
  for (let y = y0 - 3 - bh; y < y0 - 3 - bh + 3; y++) grid.set(Math.floor(cxg), y, Math.floor(czg), IRON);
  return { grid, origin: [p.min[0] - side * g, base, p.min[2] - side * g], x0, x1, z0, z1, y0, y1 };
}

const SAIL_CLOTH = [0xeee6d2, 0xe4dac2];
const MILL_PLASTER = [0xe9e1cf, 0xe1d8c4, 0xd8cfba];

/**
 * a windmill: a tapering round plastered tower in the box, a wooden cap and four lattice sails on
 * the face toward `toward` (the sails reach out of the box, high over heads)
 */
function windmill(p: Prop, hf: Heightfield, idx: number, toward: [number, number]): TownModel {
  const H = Math.round((p.max[1] - p.min[1]) / TOWN_GRAIN);
  const sail = Math.round(H * 0.55);
  const m = frame(p, hf, sail + 2, sail + 4);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2;
  const R0 = (x1 - x0) / 2;
  // the tower: round, tapering to 70 %, a door band of timber, small windows
  for (let y = 0; y < y1; y++) {
    const t = Math.max(0, (y - y0) / (y1 - y0));
    const r = R0 * (1 - 0.3 * t);
    for (let z = Math.floor(cz - r); z <= Math.ceil(cz + r); z++)
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const d = Math.hypot(x - cx, z - cz);
        if (d > r) continue;
        if (d < r - 2) continue; // hollow
        let c = pick(MILL_PLASTER, hash(x + z * 3, Math.floor(y / 4)));
        if (y < y0 + 4) c = stoneAt(x + z, y, idx, 5);
        if ((y - y0) % 26 === 0 && y > y0) c = TIMBER;
        const a = Math.atan2(z - cz, x - cx);
        if ((y - y0) % 26 >= 10 && (y - y0) % 26 < 16 && Math.abs(Math.sin(a * 2)) < 0.15 && y > y0 + 20) c = GLASS;
        grid.set(x, y, z, c);
      }
  }
  // the cap: a wooden dome
  const capR = R0 * 0.78;
  for (let k = 0; k < 10; k++) {
    const r = capR * Math.sqrt(1 - (k / 10) ** 2);
    for (let z = Math.floor(cz - r); z <= Math.ceil(cz + r); z++)
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++)
        if (Math.hypot(x - cx, z - cz) <= r) grid.set(x, y1 + k, z, pick(WOOD, (k * 0.3 + x * 0.05) % 1));
  }
  // the sails: on the face toward `toward` (x or z axis), a hub and four lattice arms
  const pcx = (p.min[0] + p.max[0]) / 2, pcz = (p.min[2] + p.max[2]) / 2;
  const alongX = Math.abs(toward[0] - pcx) > Math.abs(toward[1] - pcz);
  const sgn = alongX ? Math.sign(toward[0] - pcx) || 1 : Math.sign(toward[1] - pcz) || 1;
  const hubY = y1 + 3;
  const out = Math.round(R0 * 0.8) + 2;
  const put = (u: number, y: number, v: number, c: number) => {
    // u: across the face, v: out of the face
    if (alongX) grid.set(Math.round(cx + sgn * v), y, Math.round(cz + u), c);
    else grid.set(Math.round(cx + u), y, Math.round(cz + sgn * v), c);
  };
  for (let v = 0; v < out + 2; v++) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) put(a, hubY + b, v, WOOD_DARK);
  const turn = hash(idx, 1) * Math.PI / 2;
  for (let arm = 0; arm < 4; arm++) {
    const ang = turn + arm * Math.PI / 2;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    for (let r = 2; r < sail; r++) {
      const u = ca * r, y = hubY + sa * r;
      put(Math.round(u), Math.round(y), out + 1, WOOD_DARK); // the stock
      if (r < sail * 0.25) continue;
      // the sail frame: a lattice of cloth beside the stock
      for (let wv = 1; wv <= 6; wv++) {
        const uu = u - sa * wv, yy = y + ca * wv;
        const lattice = r % 6 === 0 || wv === 6;
        put(Math.round(uu), Math.round(yy), out + 1, lattice ? WOOD[1] : pick(SAIL_CLOTH, hash(r, wv)));
      }
    }
  }
  return m;
}

export function townModel(p: Prop, hf: Heightfield, idx: number, toward: [number, number]): TownModel | null {
  const face = faceOf(p, toward);
  // P2 looks (looks.ts: the capital, the villages, the gates); an unknown look falls through to the kind's model
  const lm = p.look ? lookModel(p, hf, idx, face, toward) : null;
  if (lm) return lm;
  switch (p.kind) {
    case 'house':
      return house(p, hf, idx, face);
    case 'inn':
      return inn(p, hf, idx, face);
    case 'armory':
      return armory(p, hf, idx, face);
    case 'workshop':
      return workshop(p, hf, idx, face);
    case 'tower':
      return tower(p, hf, idx, toward);
    case 'gate':
      return gatePart(p, hf, idx);
    case 'pillar':
      return lamp(p, hf);
    case 'wall':
      return parapet(p, hf, idx);
    case 'board':
      return board(p, hf);
    case 'lamp':
      return streetLamp(p, hf);
    case 'stall':
      return stall(p, hf, idx, face);
    case 'crate':
      return crate(p, hf, idx);
    case 'barrel':
      return barrel(p, hf, idx);
    case 'fountain':
      return fountain(p, hf);
    case 'well':
      return well(p, hf);
    case 'bench':
      return bench(p, hf, idx, face);
    case 'hedge':
      return hedge(p, hf, idx);
    case 'tree':
      return tree(p, hf, idx);
    case 'rack':
      return rack(p, hf, idx, face);
    case 'stand':
      return stand(p, hf, idx, face);
    case 'anvil':
      return anvil(p, hf, idx, face);
    case 'workbench':
      return workbench(p, hf, idx, face);
    case 'trough':
      return trough(p, hf, idx);
    case 'logpile':
      return logpile(p, hf, idx);
    case 'orepile':
      return orepile(p, hf, idx);
    case 'birch':
      return birch(p, hf, idx);
    case 'belfry_post':
      return belfryPost(p, hf, idx);
    case 'belfry':
      return belfry(p, hf, idx);
    case 'windmill':
      return windmill(p, hf, idx, toward);
    case 'tent':
      return tent(p, hf, idx, face);
    case 'cookfire':
      return cookfire(p, hf, idx);
    case 'storehouse':
      return storehouse(p, hf, idx, face);
  }
  return furnitureModel(p, hf, idx, face);
}

/** the tile a prop is merged into: its box centre's TOWN_TILE_M cell */
export function tileOf(p: Prop): string {
  return `${Math.floor((p.min[0] + p.max[0]) / 2 / TOWN_TILE_M)},${Math.floor((p.min[2] + p.max[2]) / 2 / TOWN_TILE_M)}`;
}

/** one tile's props (indices into the map's prop list) and its centre on the ground */
export interface TileJob { key: string; c: [number, number, number]; idx: number[] }

/** the drawn props grouped into tiles */
export function townTiles(props: readonly Prop[], hf: Heightfield): TileJob[] {
  const tiles = new Map<string, TileJob>();
  props.forEach((p, idx) => {
    if (!TOWN_PROP_KINDS.has(p.kind)) return;
    const key = tileOf(p);
    let t = tiles.get(key);
    if (!t) {
      const [i, j] = key.split(',').map(Number);
      const cx = (i + 0.5) * TOWN_TILE_M, cz = (j + 0.5) * TOWN_TILE_M;
      t = { key, c: [cx, hf.heightAt(cx, cz), cz], idx: [] };
      tiles.set(key, t);
    }
    t.idx.push(idx);
  });
  return [...tiles.values()];
}

/** one tile's merged meshes, positions relative to its centre: fine grains and 2× coarse */
export function buildTile(props: readonly Prop[], hf: Heightfield, toward: [number, number], job: TileJob): { fine: MeshArrays; far: MeshArrays } {
  const fine: MeshArrays[] = [], far: MeshArrays[] = [];
  for (const idx of job.idx) {
    const m = townModel(props[idx], hf, idx, toward);
    if (!m) continue;
    const o: [number, number, number] = [m.origin[0] - job.c[0], m.origin[1] - job.c[1], m.origin[2] - job.c[2]];
    const opts = { origin: o, seed: idx, columns: true, noBottom: true, rows: true, sideRuns: true };
    fine.push(meshVoxArrays(m.grid, TOWN_GRAIN, opts));
    far.push(meshVoxArrays(coarsen(m.grid), TOWN_GRAIN * 2, opts));
  }
  return { fine: mergeArrays(fine), far: mergeArrays(far) };
}

/** the LOD of a tile: fine up close, coarse from VOX.propCoarseM (from the tile centre) */
export function tileLod(job: TileJob, fine: MeshArrays, far: MeshArrays, mat: THREE.Material): THREE.LOD {
  const lod = new THREE.LOD();
  lod.addLevel(new THREE.Mesh(arraysGeometry(fine), mat), 0);
  lod.addLevel(new THREE.Mesh(arraysGeometry(far), mat), VOX.propCoarseM);
  lod.position.set(...job.c);
  lod.name = `town-tile-${job.key}`;
  lod.userData.props = job.idx.length;
  return lod;
}

/**
 * The town props as meshes, merged per TOWN_TILE_M tile (one draw call per visible tile and level),
 * built here on the calling thread (tests; TownPropsLoader builds them in workers). toward = the
 * plaza (fronts without a `face` look to it).
 */
export function buildTownProps(props: readonly Prop[], hf: Heightfield, toward: [number, number]): THREE.Group {
  const grp = new THREE.Group();
  grp.name = 'town-props';
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true });
  for (const job of townTiles(props, hf)) {
    const { fine, far } = buildTile(props, hf, toward, job);
    grp.add(tileLod(job, fine, far, mat));
  }
  return grp;
}

/** heights a worker builds on (a whole town map, or one tile's crop of the open world's slice) */
export interface HfPart { h: Float32Array; n: number; cell: number; size: number; ox: number; oz: number }
/** a worker's job: the map's props and heights (or, on a big heightfield, one crop per tile: `crops`), the tiles
 *  to build (nearest first) */
export interface TownPropsJob { props: Prop[]; h: Float32Array; n: number; cell: number; size: number; toward: [number, number]; jobs: TileJob[]; crops?: HfPart[] }

/** a heightfield bigger than this many samples (the open world's 2049² slice) is cropped per tile for the workers */
export const CROP_ABOVE_SAMPLES = 600 * 600;
/** the margin round a tile's props in its crop (m): the models read the ground a little outside their box */
const CROP_MARGIN_M = 8;

/** the heights tile `job` is built on: the whole field, or its props' box (and the margin) cut out of a big one */
export function jobHeights(props: readonly Prop[], hf: Heightfield, job: TileJob): Heightfield {
  if (hf.n * hf.n <= CROP_ABOVE_SAMPLES) return hf;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const k of job.idx) {
    const p = props[k];
    x0 = Math.min(x0, p.min[0]); z0 = Math.min(z0, p.min[2]);
    x1 = Math.max(x1, p.max[0]); z1 = Math.max(z1, p.max[2]);
  }
  const m = CROP_MARGIN_M;
  return hf.crop(x0 - m, z0 - m, x1 + m, z1 + m, props as Prop[]);
}
/** a worker's answer per tile (arrays transferred) */
export interface TownPropsTile { key: string; fine: MeshArrays; far: MeshArrays }

/**
 * Builds the town props off the main thread: a few workers take the tiles nearest `near` first and
 * send each tile back as it is done; its LOD joins `group` then. Without Worker (tests) it builds
 * everything at once. stop() ends the workers (the scene is leaving).
 */
export class TownPropsLoader {
  readonly group = new THREE.Group();
  readonly ready: Promise<void>;
  /** the shared material (a themed war map tints it with its light, M10) */
  readonly material: THREE.MeshBasicMaterial;
  private readonly workers: Worker[] = [];
  private stopped = false;

  constructor(props: readonly Prop[], hf: Heightfield, toward: [number, number], near: [number, number], workers = 3) {
    this.group.name = 'town-props';
    const mat = (this.material = shadedBasic());
    const jobs = townTiles(props, hf).sort((a, b) => Math.hypot(a.c[0] - near[0], a.c[2] - near[1]) - Math.hypot(b.c[0] - near[0], b.c[2] - near[1]));
    if (typeof Worker === 'undefined' || !jobs.length) {
      // nothing to build (the open world draws its props tile by tile: world/worldprops.ts) or no Worker (tests)
      for (const job of jobs) {
        const { fine, far } = buildTile(props, jobHeights(props, hf, job), toward, job);
        this.group.add(tileLod(job, fine, far, mat));
      }
      this.ready = Promise.resolve();
      return;
    }
    const byKey = new Map(jobs.map((j) => [j.key, j]));
    let left = jobs.length;
    let done = () => {};
    this.ready = new Promise<void>((res) => (done = res));
    if (!left) done();
    const nw = Math.max(1, Math.min(workers, jobs.length));
    for (let w = 0; w < nw; w++) {
      const wk = new Worker(new URL('./townprops.worker.ts', import.meta.url), { type: 'module' });
      this.workers.push(wk);
      // round robin keeps every worker on near tiles first
      const mine = jobs.filter((_, k) => k % nw === w);
      const pending = new Set(mine.map((j) => j.key));
      const landed = (job: TileJob, fine: MeshArrays, far: MeshArrays) => {
        if (this.stopped || !pending.delete(job.key)) return;
        this.group.add(tileLod(job, fine, far, mat));
        if (--left === 0) {
          this.stopWorkers();
          done();
        }
      };
      wk.onmessage = (e: MessageEvent<TownPropsTile>) => {
        const job = byKey.get(e.data.key);
        if (job) landed(job, e.data.fine, e.data.far);
      };
      // a worker that fails (load error, crash) must not leave its tiles undrawn while their
      // collision is there: build what it still owes here, one tile per frame
      const fallback = (why: string) => {
        console.error('town props worker failed, building its tiles on the main thread:', why);
        wk.terminate();
        const rest = mine.filter((j) => pending.has(j.key));
        const step = () => {
          const job = rest.shift();
          if (!job || this.stopped) return;
          const { fine, far } = buildTile(props, jobHeights(props, hf, job), toward, job);
          landed(job, fine, far);
          setTimeout(step, 0);
        };
        step();
      };
      wk.onerror = (e) => {
        e.preventDefault?.();
        fallback(e.message || 'error');
      };
      wk.onmessageerror = () => fallback('messageerror');
      const big = hf.n * hf.n > CROP_ABOVE_SAMPLES;
      const crops = big ? mine.map((j) => { const c = jobHeights(props, hf, j); return { h: c.h, n: c.n, cell: c.cell, size: c.size, ox: c.ox, oz: c.oz }; }) : undefined;
      const msg: TownPropsJob = { props: props.map((p) => ({ ...p })), h: big ? new Float32Array(0) : hf.h, n: hf.n, cell: hf.cell, size: hf.size, toward, jobs: mine, crops };
      wk.postMessage(msg);
    }
  }

  private stopWorkers(): void {
    for (const w of this.workers) w.terminate();
    this.workers.length = 0;
  }

  /** ends the workers; tiles still on their way are dropped */
  stop(): void {
    this.stopped = true;
    this.stopWorkers();
  }
}

/** where the forge smoke leaves the workshop's big chimney (world, the top of its opening) */
export function forgeSmokeAt(p: Prop, hf: Heightfield, toward: [number, number]): [number, number, number] {
  void toward;
  const g = TOWN_GRAIN;
  // the same numbers as house() with the workshop's options (storeys 1, chimney 2)
  const base = Math.min(p.min[1], groundMin(p, hf)) - 0.25;
  const W = Math.round((p.max[0] - p.min[0]) / g), D = Math.round((p.max[2] - p.min[2]) / g);
  const y0 = Math.round((p.min[1] - base) / g), y1 = Math.round((p.max[1] - base) / g);
  const wallTop = y0 + Math.max(22, Math.round((y1 - y0) * 0.56));
  const R = Math.max(8, y1 - 1 - wallTop);
  const alongX = W >= D;
  const hw = (alongX ? D : W) / 2 + 3;
  const mid = (alongX ? D - 1 : W - 1) / 2; // relative to the box corner
  const ca = Math.round((alongX ? W : D) * 0.7), cb = Math.round(mid + hw * 0.35);
  const a = ca + 4.5, b = cb + 4.5; // the centre of the 9-grain chimney
  const top = wallTop + R + 22;
  return [p.min[0] + (alongX ? a : b) * g, base + top * g, p.min[2] + (alongX ? b : a) * g];
}

/** a thin column of grey cubes rising, drifting and fading over the forge chimney (one draw call) */
export class ForgeSmoke {
  static readonly N = 14;
  static readonly LIFE_S = 4.5;
  readonly mesh: THREE.InstancedMesh;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly sc = new THREE.Vector3();

  constructor(readonly at: [number, number, number]) {
    const mat = softPuff(0x8f8b86, 0.6);
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.42, 0.42, 0.42), mat, ForgeSmoke.N);
    this.mesh.name = 'forge-smoke';
    this.mesh.frustumCulled = false;
    this.update(0);
  }

  /** puff k at time t (s): its offset from the chimney top (m) and its size */
  static puff(k: number, t: number): { off: [number, number, number]; size: number } {
    const u = (t / ForgeSmoke.LIFE_S + k / ForgeSmoke.N) % 1;
    const sway = Math.sin(k * 1.7 + u * 5) * 0.35;
    const size = (0.6 + 2.6 * u) * (u < 0.75 ? 1 : (1 - u) / 0.25);
    return { off: [sway + u * 1.6, u * 6, Math.cos(k * 2.3) * 0.3 + u * 0.6], size };
  }

  update(nowMs: number): void {
    for (let k = 0; k < ForgeSmoke.N; k++) {
      const { off, size } = ForgeSmoke.puff(k, nowMs / 1000);
      this.v.set(this.at[0] + off[0], this.at[1] + off[1], this.at[2] + off[2]);
      this.q.setFromAxisAngle(this.sc.set(0, 1, 0), k * 0.7);
      this.m.compose(this.v, this.q, this.sc.set(size, size, size));
      this.mesh.setMatrixAt(k, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
