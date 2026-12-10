// W1 town furniture and outdoor dressing as fine voxel models (12.5 cm grains, TOWN_GRAIN): the shops'
// counters, the tavern bar, shelves of goods, tables, chairs, stools, the hearth, the forge, a grindstone,
// a cask, the bathhouse lockers; planters, a hand cart, banners, a signpost, stone lanterns, wooden and
// bamboo fences, blossom trees, a garden pine, bath rocks, a bamboo spout and bath tubs.
// Each model fills its collision box. What may leave it: small things on a top (mugs, helmets, a cask on
// the bar), a chair's backrest (0.5 m up), the forge's hood and flue (~1.9 m up), the banner's cloth and
// crossbar (in front of / beside the pole), the signpost's arrow boards (~1 m out), tree crowns and pine pads.
// Props with `face` turn their front that way (front(m, face): u along the front, v inward, v < 0 in front).
//
// Only literal values at module level here: props.ts imports this module, and this module imports
// props.ts, so the palette from props.ts is used inside functions only (no TDZ at init either way round).
import type { Heightfield, Prop } from '../terrain';
import {
  BARK, EMBER, FLOWERS, GLASS_LIT, GOLD, IRON, JADE, JADE_DARK, LEAF, LEAF_DARK, LEATHER, PAPER, PAPER_INK, ROOFS, STEEL, STEEL_DARK,
  STONE, STONE_DARK, TIMBER, TIMBER_LIGHT, WATER, WATER_LIGHT, WOOD, WOOD_DARK, frame, front, hash, pick, stoneAt,
  type Face, type Front, type TownModel,
} from './props';

/** the kinds this file draws (props.ts keeps the same list as a literal; a test checks they match) */
export const FURNITURE_KINDS: readonly string[] = [
  'counter', 'bar', 'shelf', 'table', 'chair', 'stool', 'fireplace', 'forge', 'grindstone', 'cask', 'lockers',
  'planter', 'cart', 'banner', 'signpost', 'stonelantern', 'fence', 'blossom', 'gardenpine', 'bathrock', 'spout', 'tubs',
];

// ---------------------------------------------------------------- palette (literals only, see above)

const HINOKI = [0xd9b77e, 0xcfa96e, 0xe2c38c];
const HINOKI_DARK = 0xa8834f;
const HOOP = 0x9a6436;
const SOOT = 0x2b2420;
const COAL = 0x2a2522;
const BAR_WOOD = [0x45301f, 0x3e2a1c];
const BAR_TOP = 0x5e3c24;
const BAR_EDGE = 0x2e1f15;
const BOTTLES = [0x3f7a4a, 0x7a4a2a, 0x6a8fa8, 0x8a3a4a, 0x4f6a2e];
const CORK = 0xb08a5a;
const CLAY = [0xb0704a, 0x9c6040, 0xc08458];
const LID = 0x7a5030;
const FOAM = 0xf2e8cc;
const MUG = 0x9a6a3e;
const BOOK = [0x8a3a2e, 0x2f5a7a, 0x4a6a3a];
const WAX = 0xf2ead8;
const FLAME = 0xffb43a;
const TOWELS = [0xf4f0e6, 0xa9c9e2, 0xeab9c4, 0xc9ddb0, 0xf0dca0];
const WICKER = [0xc9a56a, 0xb08a4e];
const ROPE = [0xbca98a, 0xa89676];
const COPPER = 0xb8683a;
const BURLAP = [0xcbb58a, 0xb8a274];
const TIE = 0x7a5a3a;
const BREAD = [0xd8a35a, 0xc08a44];
const CLOTHS = [0xb0465a, 0x3f6fae, 0x5f9a55, 0xe0a43a, 0x8a4f9c];
const SHIELDS = [0xb63a34, 0x3f6fae, 0x2f9a7e];
const VISOR = 0x2a2a2e;
const BAMBOO = [0x9bb04a, 0xb0c058, 0x8aa040, 0xa8b850];
const BAMBOO_NODE = 0x7f9440;
const BAMBOO_CUT = 0xd4d08a;
const BAMBOO_RAIL = 0xa89a58;
const CORD = 0x2e241c;
const POST_OLD = 0x5a4a36;
const BLOSSOM = [0xf6d0dc, 0xf2bfd0, 0xfae6ec, 0xeeb2c6];
const BLOSSOM_DARK = 0xc98aa0;
const BARK_DARK = 0x3a2a22;
const PINE = [0x35603a, 0x2f5634, 0x3b6a3f];
const PINE_LIGHT = [0x5a8a4a, 0x4d7f43];
const PINE_DARK = 0x24402a;
const PINE_BARK = [0x4a3a30, 0x5e5246];
const ROCK = [0x8a8172, 0x7e7566, 0x948a7a, 0x726a5d];
const ROCK_CRACK = 0x5e574c;
const MOSS = [0x5d7a3a, 0x4f6c33, 0x6a8843];
const CRIMSON = [0xa3303a, 0x7e2430];
const CREAM = 0xf2ead2;
const INK = 0x2a2220;
const SOIL = 0x5a4030;
const LANTERN_STONE = [0xa8a294, 0x9e9888, 0xb2ac9e];
const GRANITE = [0x8a857a, 0x7a756c, 0x948f84];
const APPLE = [0xc8402e, 0xd85a3a];
const CABBAGE = [0x8fbf4a, 0x7aa83e];
const PUMPKIN = [0xe08a2e, 0xd0782a];

// ---------------------------------------------------------------- helpers

type Col = number | ((u: number, y: number, v: number) => number);

/** fill u0..u1 × ya..yb × v0..v1 (exclusive ends) on a front; a colour 0 leaves the grain alone */
function fill(f: Front, u0: number, u1: number, ya: number, yb: number, v0: number, v1: number, c: Col): void {
  for (let u = u0; u < u1; u++)
    for (let y = ya; y < yb; y++)
      for (let v = v0; v < v1; v++) {
        const k = typeof c === 'number' ? c : c(u, y, v);
        if (k) f.set(u, y, v, k);
      }
}

interface Fr { m: TownModel; f: Front; L: number; T: number; y0: number; y1: number; H: number }

function setup(p: Prop, hf: Heightfield, face: Face, side: number, up: number): Fr {
  const m = frame(p, hf, side, up);
  const f = front(m, face);
  return { m, f, L: f.L, T: f.T, y0: m.y0, y1: m.y1, H: m.y1 - m.y0 };
}

/** unfaced long things run along the box's long side: u along x ('s') or along z ('e') */
const axisFace = (p: Prop): Face => (p.max[0] - p.min[0] >= p.max[2] - p.min[2] ? 's' : 'e');

const stripe = (k: number) => (k & 1 ? WOOD[2] : WOOD[0]);

// ---------------------------------------------------------------- small things (stand on y)

function mug(f: Front, u: number, y: number, v: number, foam = true): void {
  f.set(u, y, v, MUG);
  if (foam) f.set(u, y + 1, v, FOAM);
}
function bottle(f: Front, u: number, y: number, v: number, r: number): void {
  const c = pick(BOTTLES, r), h = r < 0.5 ? 2 : 3;
  for (let k = 0; k < h - 1; k++) f.set(u, y + k, v, c);
  f.set(u, y + h - 1, v, CORK);
}
function jar(f: Front, u: number, y: number, v: number, r: number): void {
  fill(f, u, u + 2, y, y + 2, v, v + 2, (_u, yy) => (yy === y + 1 ? (r < 0.5 ? LID : pick(CLAY, r)) : pick(CLAY, r)));
}
/** a helmet 3×3 (u, v) and 3 high, its visor slit to the front (−v) */
function helmet(f: Front, u: number, y: number, v: number, r: number): void {
  fill(f, u, u + 3, y, y + 1, v, v + 3, (uu, _y, vv) => (uu === u + 1 && vv === v ? VISOR : STEEL));
  fill(f, u, u + 3, y + 1, y + 2, v, v + 3, (uu, _y, vv) => (uu === u + 1 || vv === v + 1 ? STEEL : 0));
  f.set(u + 1, y + 2, v + 1, r < 0.5 ? GOLD : SHIELDS[0]);
}
function dagger(f: Front, u: number, y: number, v: number): void {
  f.set(u, y, v, LEATHER);
  f.set(u + 1, y, v, GOLD);
  f.set(u + 2, y, v, STEEL);
  f.set(u + 3, y, v, STEEL_DARK);
}
/** an open ledger 3 × 2: pages and a spine */
function ledger(f: Front, u: number, y: number, v: number, r: number): void {
  fill(f, u, u + 3, y, y + 1, v, v + 2, (uu, _y, vv) => (uu === u + 1 ? pick(BOOK, r) : uu === u && vv === v ? PAPER_INK[1] : PAPER[0]));
}
function candle(f: Front, u: number, y: number, v: number): void {
  f.set(u, y, v, WAX);
  f.set(u, y + 1, v, FLAME);
}
function smallLamp(f: Front, u: number, y: number, v: number): void {
  f.set(u, y, v, IRON);
  f.set(u, y + 1, v, GLASS_LIT);
  f.set(u, y + 2, v, IRON);
}
function ingot(f: Front, u: number, y: number, v: number, c: number): void {
  f.set(u, y, v, c);
  f.set(u + 1, y, v, c);
}
/** a hammer lying along u (4 long), its head across */
function hammer(f: Front, u: number, y: number, v: number): void {
  for (let k = 0; k < 3; k++) f.set(u + k, y, v, WOOD_DARK);
  f.set(u + 3, y, v, IRON);
  f.set(u + 3, y, v + 1, IRON);
}
function tongs(f: Front, u: number, y: number, v: number): void {
  for (let k = 0; k < 4; k++) f.set(u + k, y, v, IRON);
  f.set(u + 3, y, v + 1, IRON);
}
function towels(f: Front, u: number, y: number, v: number, n: number, r: number): void {
  for (let k = 0; k < n; k++) fill(f, u, u + 2, y + k, y + k + 1, v, v + 2, pick(TOWELS, hash(Math.floor(r * 97), k)));
}

// shelf goods: each draws one item standing on y in u..u+w-1 of a shelf vd grains deep (back board at vd),
// at most h high, and returns its width (0: does not fit)
type Good = (f: Front, u: number, y: number, vd: number, h: number, r: number) => number;

const G_HELMET: Good = (f, u, y, vd, h, r) => (h < 3 || vd < 3 ? 0 : (helmet(f, u, y, vd - 3, r), 3));
const G_SHIELD: Good = (f, u, y, vd, h, r) => {
  const R = h >= 5 ? 2 : 1;
  if (h < 3) return 0;
  const col = pick(SHIELDS, r), cy = y + R;
  for (let a = -R; a <= R; a++)
    for (let b = -R; b <= R; b++) {
      if (Math.abs(a) === R && Math.abs(b) === R) continue;
      const rim = Math.abs(a) === R || Math.abs(b) === R;
      f.set(u + R + a, cy + b, vd - 1, rim ? GOLD : col);
    }
  f.set(u + R, cy, vd - 2, GOLD); // the boss
  return 2 * R + 1;
};
const G_MAIL: Good = (f, u, y, vd, h) => {
  if (h < 2) return 0;
  fill(f, u, u + 3, y, y + 2, Math.max(0, vd - 3), vd, (uu, yy, vv) => ((uu + yy + vv) & 1 ? STEEL : STEEL_DARK));
  return 3;
};
const G_BOOTS: Good = (f, u, y, vd, h) => {
  if (h < 2 || vd < 2) return 0;
  for (const uu of [u, u + 2]) {
    f.set(uu, y, vd - 1, LEATHER);
    f.set(uu, y + 1, vd - 1, LEATHER);
    f.set(uu, y, vd - 2, 0x5e3820);
  }
  return 3;
};
const G_BOTTLES: Good = (f, u, y, vd, h, r) => {
  if (h < 3) return 0;
  for (let k = 0; k < 3; k++) bottle(f, u + k, y, vd - 1 - ((k + Math.floor(r * 4)) % Math.min(2, vd)), hash(Math.floor(r * 1000), k));
  return 3;
};
const G_JAR: Good = (f, u, y, vd, h, r) => (h < 2 || vd < 2 ? 0 : (jar(f, u, y, vd - 2, r), 2));
const G_PLATE: Good = (f, u, y, vd, h) => {
  if (h < 3) return 0;
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) f.set(u + a, y + b, vd - 1, a === 1 && b === 1 ? PAPER_INK[1] : PAPER[0]);
  return 3;
};
const G_HAMMER: Good = (f, u, y, vd) => (vd < 2 ? 0 : (hammer(f, u, y, vd - 2), 4));
const G_INGOTS: Good = (f, u, y, vd, h, r) => {
  const c = r < 0.4 ? STEEL : r < 0.7 ? COPPER : GOLD;
  for (let v = Math.max(0, vd - 3); v < vd; v++) ingot(f, u, y, v, c);
  if (h >= 2) ingot(f, u, y + 1, vd - 2, c);
  return 2;
};
const G_ROPE: Good = (f, u, y, vd, h) => {
  if (vd < 3) return 0;
  for (let k = 0; k < Math.min(2, h); k++) fill(f, u, u + 3, y + k, y + k + 1, vd - 3, vd, (uu, _y, vv) => (uu === u + 1 && vv === vd - 2 ? 0 : ROPE[k & 1]));
  return 3;
};
const G_CRATE: Good = (f, u, y, vd, h, r) => {
  if (h < 3 || vd < 3) return 0;
  fill(f, u, u + 3, y, y + 3, vd - 3, vd, (uu, yy, vv) => {
    const e = (uu === u || uu === u + 2 ? 1 : 0) + (yy === y || yy === y + 2 ? 1 : 0) + (vv === vd - 3 || vv === vd - 1 ? 1 : 0);
    return e >= 2 ? WOOD_DARK : pick(WOOD, r);
  });
  return 3;
};
const G_BASKET: Good = (f, u, y, vd, h, r) => {
  if (h < 2) return 0;
  const d = Math.min(vd, 3);
  fill(f, u, u + 3, y, y + 2, vd - d, vd, (uu, yy) => (yy === y + 1 ? WICKER[1] : WICKER[uu & 1]));
  if (r < 0.7 && h >= 3) fill(f, u, u + 3, y + 2, y + 3, vd - d, vd - (d > 2 ? 1 : 0), pick(TOWELS, r / 0.7));
  return 3;
};
const G_BUCKET: Good = (f, u, y, vd, h) => {
  if (h < 2 || vd < 3) return 0;
  fill(f, u, u + 3, y, y + 2, vd - 3, vd, (uu, yy, vv) => {
    const corner = (uu === u || uu === u + 2) && (vv === vd - 3 || vv === vd - 1);
    if (corner) return 0;
    if (yy === y + 1 && uu === u + 1 && vv === vd - 2) return HINOKI_DARK; // open
    return yy === y ? HOOP : HINOKI[0];
  });
  return 3;
};
const G_BREAD: Good = (f, u, y, vd, _h, r) => {
  for (let v = 0; v < vd; v++) if (hash(Math.floor(r * 1000), v) < 0.75) ingot(f, u, y, v, BREAD[v & 1]);
  return 2;
};
const G_CLOTH: Good = (f, u, y, vd, h, r) => {
  if (h < 2) return 0;
  fill(f, u, u + 2, y, y + 2, 0, vd, (_u, _y, v) => (v === 0 ? CREAM : pick(CLOTHS, r)));
  return 2;
};

const SHELF_GOODS: Record<string, Good[]> = {
  armory: [G_HELMET, G_SHIELD, G_MAIL, G_BOOTS],
  inn: [G_BOTTLES, G_JAR, G_PLATE, G_BOTTLES],
  workshop: [G_HAMMER, G_INGOTS, G_ROPE, G_CRATE],
  bath: [G_BASKET, G_BASKET, G_BUCKET],
  shop: [G_BREAD, G_CLOTH, G_JAR, G_CLOTH],
};

/** fill a shelf row u0..u1 with goods of a look */
function shelfRow(f: Front, goods: Good[], u0: number, u1: number, y: number, h: number, vd: number, seed: number): void {
  let u = u0 + (hash(seed, 1) < 0.5 ? 1 : 0);
  for (let k = 0; u < u1; k++) {
    const r = hash(seed, k + 7);
    const g = goods[Math.floor(hash(seed + k, 3) * goods.length)];
    // try the width on a scratch front first: only place what fits before u1
    const w = probeWidth(g, f, u, y, vd, h, r);
    if (w === 0 || u + w > u1) {
      u++;
      continue;
    }
    g(f, u, y, vd, h, r);
    u += w + (hash(seed, k + 50) < 0.55 ? 1 : 0);
  }
}

/** an item's width without drawing it */
function probeWidth(g: Good, f: Front, u: number, y: number, vd: number, h: number, r: number): number {
  const sink: Front = { L: f.L, T: f.T, set: () => {}, get: () => 0 };
  return g(sink, u, y, vd, h, r);
}

// ---------------------------------------------------------------- interior furniture

/** a shop counter: a planked top with a lip over a panelled front; things on its ends by look */
function counter(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1 } = setup(p, hf, face, 2, 4);
  const lk = p.look ?? '';
  const bath = lk === 'bath';
  const top = y1 - 1;
  const bay = 8;
  const infill = bath ? HINOKI[1] : WOOD[1];
  fill(f, 0, L, y0, top, 0, T, (u, y, v) => {
    if (y === y0) return WOOD_DARK; // the plinth
    if (u === 0 || u === L - 1) return TIMBER; // the ends
    if (v === 0) {
      const b = u % bay;
      if (b === 0 || y === top - 1) return TIMBER;
      const border = b === 1 || b === bay - 1 || u === L - 2 || y === y0 + 1 || y === top - 2;
      return border ? (bath ? HINOKI[2] : TIMBER_LIGHT) : 0; // the panel is recessed one grain
    }
    if (v === 1) return infill;
    return v === T - 1 ? stripe(u >> 2) : WOOD_DARK;
  });
  fill(f, 0, L, top, top + 1, -1, T, (_u, _y, v) => (v === -1 ? TIMBER_LIGHT : stripe(v)));
  const it = y1;
  const r = (k: number) => hash(idx * 17 + k, 4242);
  if (lk === 'armory') {
    helmet(f, 1, it, 1, r(1));
    dagger(f, 5, it, 1);
    if (T > 4) dagger(f, 5, it, 3);
    ledger(f, L - 4, it, 1, r(2));
    if (L >= 20) helmet(f, L - 9, it, 1, r(3));
  } else if (bath) {
    // 番台-like: a raised ledge along the front, a coin tray and a bell on it, folded towels behind
    fill(f, 0, L, it, it + 2, 0, 2, (u, y) => (u === 0 || u === L - 1 ? TIMBER : y === it + 1 ? HINOKI[2] : HINOKI[0]));
    const c = Math.floor(L / 2);
    fill(f, c - 3, c, it + 2, it + 3, 0, 2, (u) => (u === c - 2 ? GOLD : WOOD_DARK));
    f.set(c + 1, it + 2, 1, GOLD);
    f.set(c + 1, it + 3, 1, WOOD_DARK);
    towels(f, L - 4, it, T - 3, 3, r(4));
    if (L >= 16) towels(f, 2, it, T - 3, 2, r(5));
  } else if (lk === 'inn') {
    ledger(f, 2, it, 1, r(1));
    smallLamp(f, 1, it, T - 2);
    mug(f, L - 3, it, 1);
    mug(f, L - 5, it, 2);
    if (T > 4) mug(f, L - 3, it, 3);
  } else if (lk === 'workshop') {
    hammer(f, 1, it, 1);
    tongs(f, L - 6, it, 1);
    ingot(f, L - 4, it, T - 2, STEEL);
    ingot(f, L - 4, it, T - 3, COPPER);
    ingot(f, L - 4, it + 1, T - 2, GOLD);
  } else {
    ledger(f, 2, it, 1, r(1));
    jar(f, L - 4, it, T - 3, r(2));
  }
  return m;
}

/** the tavern bar: dark planks, a brass foot rail, bottles, mugs and a tap cask at one end */
function bar(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1 } = setup(p, hf, face, 2, 7);
  const top = y1 - 1;
  fill(f, 0, L, y0, top, 0, T, (u, y, v) => {
    if (y === y0) return BAR_EDGE;
    if (v === 0) return u % 10 === 0 || u === L - 1 || y === top - 1 ? BAR_EDGE : BAR_WOOD[(u >> 1) & 1];
    return u === 0 || u === L - 1 ? BAR_EDGE : BAR_WOOD[0];
  });
  fill(f, 0, L, top, top + 1, -1, T, (_u, _y, v) => (v === -1 || v === T - 1 ? BAR_EDGE : BAR_TOP));
  // the brass foot rail in front, on brackets
  for (let u = 1; u < L - 1; u++) f.set(u, y0 + 1, -1, GOLD);
  for (let u = 2; u < L - 1; u += 10) f.set(u, y0, -1, GOLD);
  // the tap cask lying at the right end (its axis front to back), on a cradle; the tap toward the front
  const R = 2.3, cu = L - 4, cy = y1 + 1 + 2;
  for (let v = 1; v < T - 1; v++) {
    for (const du of [-2, 2]) f.set(cu + du, y1, v, WOOD_DARK); // the cradle
    for (let du = -2; du <= 2; du++)
      for (let dy = -2; dy <= 2; dy++) {
        const d = Math.hypot(du, dy);
        if (d > R) continue;
        const end = v === 1 || v === T - 2;
        const hoop = v === 2 || v === T - 3;
        f.set(cu + du, cy + dy, v, end ? (d > 1.5 ? WOOD_DARK : WOOD[2]) : hoop ? IRON : (du & 1 ? WOOD[0] : WOOD[1]));
      }
  }
  f.set(cu, cy - 1, 0, GOLD); // the tap
  f.set(cu, cy - 2, 0, GOLD);
  f.set(cu, cy, 0, WOOD_DARK);
  // bottles beside it, mugs along the bar
  for (let k = 0; k < 5; k++) bottle(f, cu - 4 - k, y1, T - 2 - (k & 1), hash(idx * 5 + k, 61));
  for (let k = 0; k < 4; k++) {
    const u = 3 + Math.floor(hash(idx, k + 90) * Math.max(1, L - 14));
    if (hash(idx, k + 30) < 0.8) mug(f, u, y1, 1 + (k & 1), hash(idx, k + 40) < 0.7);
  }
  return m;
}

/** shelves against a wall: sides, a back board, shelf boards, goods by look */
function shelf(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1, H } = setup(p, hf, face, 1, 1);
  const goods = SHELF_GOODS[p.look ?? ''] ?? SHELF_GOODS.shop;
  const vd = T - 1;
  // the carcass
  fill(f, 0, L, y0, y1, 0, T, (u, y, v) => {
    if (u === 0 || u === L - 1 || y === y1 - 1) return TIMBER;
    if (y === y0) return v === 0 ? TIMBER : WOOD_DARK;
    if (v === T - 1) return u % 3 === 0 ? TIMBER_LIGHT : WOOD_DARK;
    return 0;
  });
  fill(f, -1, L + 1, y1 - 1, y1, -1, 0, TIMBER_LIGHT); // the crown moulding
  // boards
  const n = Math.max(3, Math.round((H - 2) / 5));
  const step = (H - 2) / n;
  const boards: number[] = [];
  for (let k = 0; k < n; k++) boards.push(y0 + 1 + Math.round(k * step));
  boards.push(y1 - 1);
  const divs: number[] = [];
  const nd = Math.max(0, Math.round(L / 14) - 1);
  for (let k = 1; k <= nd; k++) divs.push(Math.round((k * L) / (nd + 1)));
  for (const u of divs) fill(f, u, u + 1, y0, y1, 0, T - 1, TIMBER);
  for (const y of boards.slice(0, -1)) fill(f, 1, L - 1, y, y + 1, 0, T - 1, (_u, _y, v) => (v === 0 ? TIMBER_LIGHT : WOOD[1]));
  // goods on every board
  const edges = [0, ...divs, L - 1];
  for (let k = 0; k < boards.length - 1; k++) {
    const ya = boards[k] + 1, h = boards[k + 1] - ya;
    for (let s = 0; s < edges.length - 1; s++) shelfRow(f, goods, edges[s] + 1, edges[s + 1], ya, h, vd, idx * 131 + k * 17 + s);
  }
  return m;
}

/** a table: round on a pedestal if squarish, else long on four legs; mugs, plates, a candle */
function table(p: Prop, hf: Heightfield, idx: number): TownModel {
  const { m, f, L, T, y0, y1 } = setup(p, hf, axisFace(p), 1, 3);
  const top = y1 - 1;
  const round = L <= T * 1.35;
  const r = (k: number) => hash(idx * 7 + k, 991);
  const cu = (L - 1) / 2, cv = (T - 1) / 2;
  const inTop = (u: number, v: number) => !round || ((u - cu) / (L / 2)) ** 2 + ((v - cv) / (T / 2)) ** 2 <= 1.08;
  fill(f, 0, L, top, top + 1, 0, T, (u, _y, v) => {
    if (!inTop(u, v)) return 0;
    const edge = !inTop(u - 1, v) || !inTop(u + 1, v) || !inTop(u, v - 1) || !inTop(u, v + 1) || u === 0 || v === 0 || u === L - 1 || v === T - 1;
    return edge ? TIMBER_LIGHT : stripe(v >> 1);
  });
  if (round) {
    const a = Math.floor(cu), b = Math.floor(cv);
    fill(f, a, a + 2, y0 + 1, top, b, b + 2, WOOD_DARK);
    // cross feet
    fill(f, 1, L - 1, y0, y0 + 1, b, b + 2, WOOD_DARK);
    fill(f, a, a + 2, y0, y0 + 1, 1, T - 1, WOOD_DARK);
  } else {
    for (const u of [1, L - 2]) for (const v of [1, T - 2]) fill(f, u, u + 1, y0, top, v, v + 1, WOOD_DARK);
    fill(f, 1, L - 1, top - 1, top, 1, 2, TIMBER); // the aprons
    fill(f, 1, L - 1, top - 1, top, T - 2, T - 1, TIMBER);
    fill(f, 1, L - 1, y0 + 1, y0 + 2, Math.floor(cv), Math.floor(cv) + 1, WOOD_DARK); // the stretcher
  }
  // things on top: a candle in the middle, places along the long sides
  const it = y1;
  candle(f, Math.floor(cu), it, Math.floor(cv));
  const places: [number, number][] = [];
  if (round) places.push([Math.floor(cu) - 2, Math.floor(cv)], [Math.floor(cu) + 2, Math.floor(cv)], [Math.floor(cu), Math.floor(cv) - 2]);
  else for (let u = 2; u < L - 2; u += 4) places.push([u, 1], [u + 1, T - 2]);
  places.forEach(([u, v], k) => {
    const h = r(k);
    if (h < 0.35) mug(f, u, it, v, h < 0.2);
    else if (h < 0.85) {
      // a plate lies flush in the top (a grain is too thick for one), sometimes with bread on it
      f.set(u, top, v, PAPER[2]);
      if (inTop(u + 1, v)) f.set(u + 1, top, v, PAPER[2]);
      if (h > 0.6) f.set(u, it, v, pick(BREAD, h));
    }
  });
  return m;
}

/** a chair: four legs, a seat at the box top, a backrest rising 0.5 m on the back edge */
function chair(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1 } = setup(p, hf, face, 1, 5);
  const seat = y1 - 1;
  for (const u of [0, L - 1]) for (const v of [0, T - 1]) fill(f, u, u + 1, y0, seat, v, v + 1, WOOD_DARK);
  fill(f, 0, L, y0 + 1, y0 + 2, 0, 1, WOOD_DARK); // a rung
  fill(f, 0, L, seat, seat + 1, 0, T, (u) => pick(WOOD, ((u >> 1) + idx) % 3 / 3));
  const back = T - 1, bh = 4;
  fill(f, 0, L, y1, y1 + bh, back, back + 1, (u, y) => (u === 0 || u === L - 1 || y === y1 + bh - 1 ? TIMBER : y === y1 + 1 && u > 0 && u < L - 1 ? TIMBER_LIGHT : 0));
  return m;
}

/** a round-ish stool: a thick top, four splayed legs, a ring rung */
function stool(p: Prop, hf: Heightfield, idx: number): TownModel {
  const { m, f, L, T, y0, y1 } = setup(p, hf, axisFace(p), 1, 1);
  const top = y1 - 1;
  const cornerCut = (u: number, v: number) => L >= 4 && T >= 4 && (u === 0 || u === L - 1) && (v === 0 || v === T - 1);
  fill(f, 0, L, top, top + 1, 0, T, (u, _y, v) => (cornerCut(u, v) ? 0 : pick(WOOD, (idx % 3) / 3 + 0.01)));
  const a = L >= 4 ? 1 : 0, b = T >= 4 ? 1 : 0;
  for (const u of [a, L - 1 - a]) for (const v of [b, T - 1 - b]) fill(f, u, u + 1, y0, top, v, v + 1, WOOD_DARK);
  // feet splay to the corners at the floor
  for (const u of [0, L - 1]) for (const v of [0, T - 1]) if (!cornerCut(u, v) || L >= 4) f.set(u, y0, v, WOOD_DARK);
  fill(f, a, L - a, y0 + 1, y0 + 2, b, T - b, (u, _y, v) => (u === a || u === L - 1 - a || v === b || v === T - 1 - b ? WOOD_DARK : 0));
  return m;
}

/** a stone fireplace: hearth, an arched opening with logs and a fire, a mantel with things, a chimney breast */
function fireplace(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1, H } = setup(p, hf, face, 2, 2);
  const c = (L - 1) / 2;
  const ow = Math.max(6, Math.round(L * 0.5)), oh = Math.min(7, Math.max(4, Math.round(H * 0.3)));
  const ou0 = Math.round(c - ow / 2 + 0.5), ou1 = ou0 + ow; // opening u (exclusive end)
  const oy0 = y0 + 1, oy1 = oy0 + oh; // opening y
  const mantel = oy1 + 2;
  const seed = idx * 13 + 5;
  // the firebox body to the mantel
  fill(f, 0, L, y0, mantel, 0, T, (u, y) => (y === y0 ? STONE_DARK : stoneAt(u, y, seed, 4)));
  fill(f, -1, L + 1, y0, y0 + 1, -1, 0, STONE_DARK); // the hearth slab juts out
  // the opening, slightly arched, sooty inside
  const depth = T - 2;
  for (let u = ou0; u < ou1; u++) {
    const du = Math.min(u - ou0, ou1 - 1 - u);
    const tY = oy1 - (du === 0 ? 1 : 0);
    for (let y = oy0; y < tY; y++) for (let v = 0; v < depth; v++) f.set(u, y, v, 0);
    for (let v = 1; v < depth; v++) f.set(u, tY, v, SOOT);
    for (let y = oy0; y < tY; y++) f.set(u, y, depth, SOOT);
    f.set(u, tY, 0, u === Math.floor(c) || u === Math.ceil(c) ? STONE[2] : STONE_DARK); // the lintel and keystone
  }
  for (const u of [ou0 - 1, ou1]) for (let y = oy0; y < oy1; y++) for (let v = 1; v < depth; v++) f.set(u, y, v, SOOT);
  // embers, two logs and flames
  for (let u = ou0; u < ou1; u++) for (let v = 1; v < depth; v++) f.set(u, oy0, v, hash(u + seed, v) < 0.45 ? pick(EMBER, hash(u, v + seed)) : COAL);
  const lv = Math.max(1, depth - 2);
  for (let u = ou0 + 1; u < ou1 - 1; u++) {
    f.set(u, oy0 + 1, lv, u === ou0 + 1 || u === ou1 - 2 ? 0xd9b77e : BARK);
    if (lv - 1 >= 1) f.set(u, oy0 + 1, lv - 1, u === ou0 + 1 ? 0xd9b77e : WOOD_DARK);
  }
  for (let u = ou0 + 2; u < ou1 - 2; u++) {
    const t = Math.sin(((u - ou0 - 1.5) / (ow - 3)) * Math.PI);
    const fh = Math.max(1, Math.round(t * (oh - 3) * (0.6 + 0.5 * hash(u, seed))));
    for (let k = 0; k < fh; k++) {
      const col = k < fh * 0.4 ? EMBER[1] : k < fh * 0.8 ? EMBER[0] : EMBER[2];
      f.set(u, oy0 + 2 + k, lv, col);
      if (k < fh - 1 && lv - 1 >= 1) f.set(u, oy0 + 2 + k, lv - 1, k < fh * 0.5 ? FLAME : EMBER[0]);
    }
  }
  // the mantel: a timber beam jutting one grain, corbels under it
  fill(f, -1, L + 1, mantel, mantel + 1, -1, T, TIMBER);
  for (const u of [1, L - 2]) f.set(u, mantel - 1, -1, TIMBER_LIGHT);
  // the chimney breast to the box top, set back a grain, a cornice
  fill(f, 2, L - 2, mantel + 1, y1, 1, T, (u, y) => (y === y1 - 1 ? STONE_DARK : stoneAt(u, y, seed + 3, 5)));
  fill(f, 1, L - 1, y1 - 1, y1, 0, T, STONE_DARK);
  // on the mantel: candles at the ends, a jar, a plate leaning on the breast, a bottle
  const it = mantel + 1;
  candle(f, 0, it, 0);
  candle(f, L - 1, it, 0);
  jar(f, 3, it, -1, hash(idx, 2));
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) f.set(Math.floor(c) - 1 + a, it + b, 0, a === 1 && b === 1 ? PAPER_INK[1] : PAPER[0]);
  bottle(f, L - 4, it, 0, hash(idx, 3));
  return m;
}

/** a blacksmith's forge: a stone hearth with a glowing coal bed, an ash pit, bellows at one side, an iron hood and flue */
function forge(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1 } = setup(p, hf, face, 2, 17);
  const Lb = L >= 14 ? L - 5 : L - 4; // the stone body; bellows beyond
  const seed = idx * 11 + 3;
  fill(f, 0, Lb, y0, y1, 0, T, (u, y) => (y === y0 ? STONE_DARK : y === y1 - 1 ? STONE_DARK : stoneAt(u, y, seed, 4)));
  // the coal bed: glowing coals in a dark rim, a few lumps proud of it
  const bu0 = 2, bu1 = Lb - 2, bv0 = 2, bv1 = T - 2;
  fill(f, bu0, bu1, y1 - 1, y1, bv0, bv1, (u, _y, v) => {
    const h = hash(u * 7 + seed, v * 3);
    return h < 0.4 ? EMBER[0] : h < 0.62 ? EMBER[1] : h < 0.78 ? EMBER[2] : COAL;
  });
  fill(f, bu0, bu1, y1, y1 + 1, bv0, bv1, (u, _y, v) => (hash(u + seed, v * 5 + 1) < 0.14 ? FLAME : 0));
  // the ash pit in front
  const c = Math.floor(Lb / 2);
  for (let u = c - 2; u < c + 2; u++) for (let y = y0 + 1; y < y0 + 4; y++) {
    f.set(u, y, 0, 0);
    f.set(u, y, 1, y === y0 + 1 && hash(u, seed) < 0.6 ? EMBER[2] : SOOT);
  }
  fill(f, c - 3, c + 3, y0 + 4, y0 + 5, 0, 1, STONE_DARK);
  // the bellows on a trestle beside the hearth: nozzle into the forge, leather pleats, a lever
  const tb = y0 + 3;
  fill(f, Lb, L, y0, tb, 0, T, (u, y, v) => (y === tb - 1 ? TIMBER : (u === Lb || u === L - 1) && (v === 0 || v === T - 1) ? TIMBER : y === y0 ? TIMBER : 0));
  const bv = Math.floor(T / 2);
  for (let u = Lb; u < L; u++) {
    const t = (u - Lb) / Math.max(1, L - 1 - Lb);
    const half = Math.round(t * 2); // the wedge widens away from the nozzle
    const hgt = 1 + Math.round(t * 2);
    for (let v = bv - half - 1; v <= bv + half + 1; v++) {
      f.set(u, tb, v, WOOD_DARK);
      for (let y = tb + 1; y < tb + hgt; y++) f.set(u, y, v, (u & 1) ? LEATHER : 0x5e3820);
      f.set(u, tb + hgt, v, WOOD_DARK);
    }
  }
  f.set(Lb - 1, tb + 1, bv, IRON); // the nozzle
  for (let y = tb + 4; y < y1 + 3; y++) f.set(L - 1, y, bv, WOOD_DARK); // the lever
  f.set(L - 1, y1 + 3, bv - 1, WOOD_DARK);
  // the hood over the coal bed and the flue, on two iron posts at the back
  const hy = y1 + 7;
  for (const u of [bu0 - 1, bu1]) for (let y = y1; y < hy; y++) f.set(u, y, bv1, IRON);
  for (let k = 0; k < 4; k++) {
    const ua = bu0 - 1 + k, ub = bu1 + 1 - k, va = bv0 - 1 + Math.min(k, 1), vb = bv1 + 1 - Math.min(k, 1);
    if (ua >= ub - 2) break;
    fill(f, ua, ub, hy + k, hy + k + 1, va, vb, (u, _y, v) => (u === ua || u === ub - 1 || v === va || v === vb - 1 ? (k === 0 ? STEEL_DARK : IRON) : 0));
  }
  const fu = Math.floor((bu0 + bu1) / 2) - 1, fv = Math.floor((bv0 + bv1) / 2) - 1;
  fill(f, fu, fu + 3, hy + 4, y1 + 16, fv, fv + 3, (u, y, v) => (y === y1 + 15 ? STEEL_DARK : u === fu + 1 && v === fv + 1 && y > y1 + 13 ? 0 : IRON));
  fill(f, fu - 1, fu + 4, hy + 3, hy + 4, fv - 1, fv + 4, IRON);
  return m;
}

/** a grindstone: a sandstone wheel turning in the front plane on a wooden frame, a water trough, a treadle */
function grindstone(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1, H } = setup(p, hf, face, 1, 2);
  void idx;
  const R = Math.max(2, Math.min(Math.floor((L - 1) / 2), Math.floor((H - 2) / 2)));
  const cu = Math.floor((L - 1) / 2), cy = y1 - R;
  const vm = Math.max(1, Math.floor(T / 2));
  // the sledge base and the frame
  fill(f, 0, L, y0, y0 + 1, 0, T, (u, _y, v) => (v === 0 || v === T - 1 || u === 0 || u === L - 1 ? WOOD_DARK : stripe(u >> 1)));
  // the frame: rails along both sides, the post holding the axle behind the wheel (the front shows the wheel's face)
  const pv = [Math.max(0, vm - 2), Math.min(T - 1, vm + 1)];
  for (const v of pv) fill(f, 0, L, y0 + 1, y0 + 2, v, v + 1, TIMBER);
  fill(f, cu, cu + 1, y0 + 1, cy + 1, pv[1], pv[1] + 1, WOOD_DARK);
  for (let v = vm - 2; v <= pv[1]; v++) f.set(cu, cy, v, IRON); // the axle, its hub proud of the wheel
  // the trough under the wheel
  fill(f, cu - R + 1, cu + R, y0 + 1, y0 + 2, vm - 1, vm + 1, (u) => (u === cu - R + 1 || u === cu + R - 1 ? WOOD[1] : WATER));
  // the wheel: concentric bands round the hub
  for (let du = -R; du <= R; du++)
    for (let dy = -R; dy <= R; dy++) {
      const d = Math.hypot(du, dy);
      if (d > R + 0.35 || d < 0.8) continue;
      const col = d > R - 0.6 ? 0x7f7666 : Math.floor(d) % 2 ? 0x9a8f7a : 0xb4a991;
      for (let v = vm - 1; v <= vm; v++) f.set(cu + du, cy + dy, v, col);
    }
  // the crank behind and the rod down to the treadle plank at the back
  const bv = Math.min(T - 1, pv[1] + 1) === pv[1] ? pv[1] : pv[1] + 1;
  f.set(cu, cy, bv, IRON);
  f.set(cu - 1, cy - 1, bv, IRON);
  for (let y = y0 + 2; y < cy - 1; y++) f.set(cu - 1, y, bv, IRON);
  for (let u = 0; u < cu; u++) f.set(u, y0 + 1 + (u >= cu - 2 ? 1 : 0), bv, WOOD[2]);
  return m;
}

/** a big cask lying on a cradle, its tap toward the front */
function cask(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, H } = setup(p, hf, face, 2, 2);
  const R = Math.min((L - 1) / 2, (H - 2) / 2);
  const cu = (L - 1) / 2, cy = y0 + 1 + R;
  for (let v = 0; v < T; v++) {
    const rv = R * (0.88 + 0.12 * Math.sin((Math.PI * (v + 0.5)) / T));
    const end = v === 0 || v === T - 1;
    const hoop = v === 1 || v === T - 2 || v === Math.floor(T / 2);
    for (let u = 0; u < L; u++)
      for (let y = y0; y < y0 + 2 + 2 * Math.ceil(R); y++) {
        const d = Math.hypot(u - cu, y - cy);
        if (d > rv + 0.2) continue;
        let col: number;
        if (end) col = d > rv - 1 ? WOOD_DARK : (u & 1) ? WOOD[2] : WOOD[0];
        else if (hoop) col = IRON;
        else col = pick(WOOD, hash(Math.floor(Math.atan2(y - cy, u - cu) * 3) + idx, 2));
        f.set(u, y, v, col);
      }
  }
  // the cradle: two saddles under it
  for (const v of [1, T - 2])
    for (let u = 0; u < L; u++)
      for (let y = y0; y < cy; y++) if (Math.hypot(u - cu, y - cy) > R * (0.88 + 0.12 * Math.sin((Math.PI * (v + 0.5)) / T)) + 0.2) f.set(u, y, v, y === y0 ? WOOD_DARK : TIMBER);
  // the tap and the bung
  const tu = Math.round(cu), ty = Math.round(cy - R * 0.45);
  f.set(tu, ty, -1, GOLD);
  f.set(tu, ty - 1, -2, GOLD);
  f.set(tu, ty, -2, GOLD);
  f.set(tu, ty + 1, -1, WOOD_DARK);
  f.set(tu, Math.round(cy + R) + 0, Math.floor(T / 2) - 1, WOOD_DARK);
  return m;
}

/** bathhouse changing-room lockers: a grid of open cubbies with wicker baskets and folded towels */
function lockers(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1, H } = setup(p, hf, face, 1, 1);
  const nc = Math.max(1, Math.round((L - 1) / 4));
  const cols: number[] = [];
  for (let k = 0; k <= nc; k++) cols.push(Math.round((k * (L - 1)) / nc));
  const nr = Math.max(2, Math.floor((H - 2) / 4));
  const rows: number[] = [];
  for (let k = 0; k <= nr; k++) rows.push(y0 + 1 + Math.round((k * (H - 2)) / nr));
  fill(f, 0, L, y0, y1, 0, T, (u, y, v) => {
    if (y === y0) return HINOKI_DARK;
    if (v === T - 1) return HINOKI[1];
    if (cols.includes(u) || rows.includes(y) || y >= y1 - 1) return v === 0 ? HINOKI[2] : HINOKI[0];
    return 0;
  });
  for (let r = 0; r < nr; r++)
    for (let c = 0; c < nc; c++) {
      const ua = cols[c] + 1, ub = cols[c + 1], ya = rows[r] + 1, yb = rows[r + 1];
      const h = hash(idx * 31 + c, r * 7 + 1);
      if (h < 0.12) continue; // an empty cubby
      fill(f, ua, ub, ya, ya + 1, 1, T - 1, (u) => WICKER[u & 1]);
      if (h < 0.75 && ya + 1 < yb - 1) fill(f, ua + (ub - ua > 2 ? 1 : 0), ub, ya + 1, ya + 2, 1, T - 1, pick(TOWELS, hash(h * 1000, 3)));
    }
  return m;
}

// ---------------------------------------------------------------- outdoor dressing

/** a raised flower bed: stone or timber edging, soil, dense flowers in 2-3 colours with leaves */
function planter(p: Prop, hf: Heightfield, idx: number): TownModel {
  const { m, f, L, T, y0, y1 } = setup(p, hf, axisFace(p), 1, 3);
  const wood = p.look === 'wood';
  const seed = idx * 19 + 7;
  fill(f, 0, L, 0, y1, 0, T, (u, y, v) => {
    const edge = u === 0 || v === 0 || u === L - 1 || v === T - 1;
    if (!edge) return y >= y0 && y < y1 - 1 ? SOIL : 0;
    if (wood) {
      const post = (u === 0 || u === L - 1) && (v === 0 || v === T - 1);
      if (post) return TIMBER;
      if (y === y1 - 1) return TIMBER_LIGHT;
      return y % 2 ? WOOD[0] : WOOD[1];
    }
    if (y === y1 - 1) return STONE[2];
    return stoneAt(u + v, y, seed, 3);
  });
  if (wood) for (const u of [0, L - 1]) for (const v of [0, T - 1]) f.set(u, y1, v, TIMBER);
  // two or three colours for this bed
  const a = Math.floor(hash(idx, 1) * FLOWERS.length);
  const cols = [FLOWERS[a], FLOWERS[(a + 1 + Math.floor(hash(idx, 2) * 3)) % FLOWERS.length]];
  if (hash(idx, 3) < 0.5) cols.push(FLOWERS[(a + 4) % FLOWERS.length]);
  for (let u = 1; u < L - 1; u++)
    for (let v = 1; v < T - 1; v++) {
      const cl = hash(Math.floor(u / 2) + seed, Math.floor(v / 2) * 13);
      const flower = cl < 0.68;
      const fc = cols[Math.floor(hash(Math.floor(u / 2), Math.floor(v / 2) + seed) * cols.length)];
      const h = flower ? 2 + (hash(u + seed, v) < 0.4 ? 1 : 0) : 1 + (hash(u, v + seed) < 0.5 ? 1 : 0);
      for (let k = 0; k < h; k++) {
        const y = y1 - 1 + k;
        f.set(u, y, v, flower && k === h - 1 ? fc : k === 0 ? LEAF_DARK : pick(LEAF, hash(u * 3 + k, v + seed)));
      }
    }
  return m;
}

/** a two-wheeled hand cart: a plank bed between big spoked wheels, shafts to the front, goods by idx */
function cart(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, H } = setup(p, hf, face, 1, 3);
  const R = Math.max(2, Math.min(4, Math.floor((T - 1) / 2), Math.floor(H * 0.45)));
  const cv = T - 1 - R, cy = y0 + R;
  const sv = Math.max(2, Math.min(cv - 1, Math.round(T * 0.3))); // the bed starts here; shafts in front
  // the wheels at the sides: an iron tyre, a wooden felloe, eight spokes, a hub
  for (const u of [0, L - 1])
    for (let v = cv - R; v <= cv + R; v++)
      for (let y = cy - R; y <= cy + R; y++) {
        const d = Math.hypot(v - cv, y - cy);
        if (d > R + 0.4) continue;
        let col = 0;
        if (d > R - 0.5) col = IRON;
        else if (d > R - 1.3) col = WOOD_DARK;
        else if (d < 1.1) col = IRON;
        else {
          const a = Math.atan2(y - cy, v - cv);
          const k = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
          if (Math.abs(Math.sin(a - k)) * d < 0.55) col = WOOD[1];
        }
        if (col) f.set(u, y, v, col);
      }
  for (let u = 1; u < L - 1; u++) f.set(u, cy, cv, IRON); // the axle
  // the bed: planks, side boards with stakes
  const by = cy + 1;
  fill(f, 1, L - 1, by, by + 1, sv, T, (u) => stripe(u >> 1));
  fill(f, 1, L - 1, by + 1, by + 3, sv, T, (u, _y, v) => {
    const side = u === 1 || u === L - 2 || v === sv || v === T - 1;
    if (!side) return 0;
    return (u - 1) % 5 === 0 && (v === sv || v === T - 1) ? TIMBER : WOOD_DARK;
  });
  // under-frame beams down to the axle
  for (const u of [2, L - 3]) for (let v = sv; v < T; v++) f.set(u, by - 1, v, TIMBER);
  // the shafts: from the bed's front down to the ground, a crossbar handle at their tips
  const su = [Math.max(2, Math.floor(L / 2) - 3), Math.min(L - 3, Math.ceil(L / 2) + 2)];
  for (const u of su)
    for (let v = 0; v <= sv; v++) {
      const y = Math.round(y0 + 1 + ((by - y0 - 1) * v) / sv);
      f.set(u, y, v, WOOD[2]);
    }
  for (let u = su[0]; u <= su[1]; u++) f.set(u, y0 + 1, 0, WOOD[2]);
  for (const u of su) f.set(u, y0, 0, TIMBER);
  // the goods
  const kind = idx % 3;
  const gy = by + 1;
  const ua = 2, ub = L - 2, va = sv + 1, vb = T - 1;
  if (kind === 0) {
    // sacks: lumpy burlap bags with a tie
    for (let u = ua; u + 3 <= ub; u += 3)
      for (let v = va; v + 2 <= vb; v += 3) {
        const h = 2 + (hash(u + idx, v) < 0.5 ? 1 : 0);
        fill(f, u, u + 3, gy, gy + h, v, Math.min(vb, v + 3), (uu, y, vv) => ((uu === u || uu === u + 2) && (vv === v || vv === v + 2) && y === gy + h - 1 ? 0 : BURLAP[(uu + vv) & 1]));
        f.set(u + 1, gy + h, v + 1, TIE);
      }
  } else if (kind === 1) {
    // crates
    for (let u = ua; u + 3 <= ub; u += 4) {
      const v = va + (hash(u, idx) < 0.5 ? 0 : Math.max(0, vb - va - 3));
      fill(f, u, u + 3, gy, gy + 3, v, Math.min(vb, v + 3), (uu, y, vv) => {
        const e = (uu === u || uu === u + 2 ? 1 : 0) + (y === gy || y === gy + 2 ? 1 : 0) + (vv === v || vv === v + 2 ? 1 : 0);
        return e >= 2 ? WOOD_DARK : pick(WOOD, hash(u + idx, y));
      });
    }
  } else {
    // produce heaped up: apples, cabbages and pumpkins in patches
    const cu = (ua + ub - 1) / 2, cvv = (va + vb - 1) / 2;
    for (let u = ua; u < ub; u++)
      for (let v = va; v < vb; v++) {
        const d = Math.max(Math.abs(u - cu) / ((ub - ua) / 2), Math.abs(v - cvv) / ((vb - va) / 2 + 0.5));
        const h = 1 + Math.round(2 * (1 - d));
        const patch = Math.floor(((u - ua) / (ub - ua)) * 3);
        const pal = patch === 0 ? APPLE : patch === 1 ? CABBAGE : PUMPKIN;
        for (let k = 0; k < h; k++) f.set(u, gy + k, v, hash(u * 5 + k, v + idx) < 0.08 ? LEAF[0] : pal[(u + v + k) & 1]);
      }
  }
  return m;
}

/** a tall banner pole with a crossbar and a long cloth hanging on its face side (+x if unfaced) */
function banner(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1, H } = setup(p, hf, face, 6, 2);
  const crimson = p.look === 'crimson';
  // P2 looks: sorei (the azure capital), hoshimi (night violet); any other look is jade
  const cloth = crimson ? CRIMSON : p.look === 'sorei' ? [0x3d6fae, 0x284c7c] : p.look === 'hoshimi' ? [0x5a4a8a, 0x483a72] : [JADE, JADE_DARK];
  const body = cloth[0], dark = cloth[1];
  const c = Math.floor((L - 1) / 2);
  // the foot and the pole
  fill(f, 0, L, 0, y0 + 3, 0, T, (u, y) => (y === y0 + 2 ? STONE_DARK : stoneAt(u, y, idx, 3)));
  const inner = L >= 3 && T >= 3;
  fill(f, inner ? 1 : 0, inner ? L - 1 : L, y0 + 3, y1 - 2, inner ? 1 : 0, inner ? T - 1 : T, (_u, y) => ((y - y0) % 16 === 0 ? GOLD : TIMBER));
  f.set(c, y1 - 2, Math.floor((T - 1) / 2), GOLD);
  f.set(c, y1 - 1, Math.floor((T - 1) / 2), GOLD);
  // the crossbar in front of the pole, gold caps and tassels
  const cyb = y1 - 4;
  for (let u = c - 4; u <= c + 4 + (L - 1 - 2 * c); u++) f.set(u, cyb, -1, Math.abs(u - c - (L - 1 - 2 * c) / 2) >= 4 ? GOLD : WOOD_DARK);
  // the cloth: 7 grains wide, hanging from the crossbar, a swallow tail; gold trim, an emblem
  const w = 3 + (L - 1 - 2 * c) / 2; // half width round the pole's centre
  const mid = c + (L - 1 - 2 * c) / 2;
  const top = cyb - 1, len = Math.round(H * 0.55), bot = top - len + 1;
  const ey = top - 5;
  for (let y = bot; y <= top; y++)
    for (let u = Math.ceil(mid - w); u <= Math.floor(mid + w); u++) {
      const du = Math.abs(u - mid);
      const fromBot = y - bot;
      if (fromBot < 3 && du < 3 - fromBot) continue; // the swallow-tail notch
      const edge = du > w - 1 || y === top || (fromBot < 4 && du >= 2.5 - fromBot && du < 3.5 - fromBot);
      let col = edge ? GOLD : (y - bot) % 9 === 6 ? dark : body;
      // the emblem: a gold diamond with a cream heart, three cream bars under it
      const dd = Math.abs(u - mid) + Math.abs(y - ey);
      if (dd <= 2.5 && !edge) col = dd > 1.6 ? GOLD : dd > 0.6 ? CREAM : dark;
      if (!edge && (y === ey - 4 || y === ey - 6) && du <= 1.5) col = CREAM;
      f.set(u, y, -1, col);
    }
  for (const u of [Math.ceil(mid - w) - 1, Math.floor(mid + w) + 1]) {
    f.set(u, cyb - 1, -1, GOLD);
    f.set(u, cyb - 2, -1, crimson ? GOLD : CRIMSON[0]);
  }
  return m;
}

/** a signpost: a post with 2-3 arrow boards pointing different ways (ink strokes, no text) and a little cap */
function signpost(p: Prop, hf: Heightfield, idx: number): TownModel {
  const { m, y0, y1 } = setup(p, hf, 's', 9, 2);
  const { grid, x0, x1, z0, z1 } = m;
  for (let y = 0; y < y1 - 2; y++)
    for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) grid.set(x, y, z, y < y0 + 2 ? STONE_DARK : (y - y0) % 7 === 0 ? TIMBER : WOOD_DARK);
  // the cap: a tiny tiled roof
  const roof = ROOFS[0];
  for (let z = z0 - 1; z <= z1; z++) for (let x = x0 - 1; x <= x1; x++) grid.set(x, y1 - 2, z, roof[1]);
  for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) grid.set(x, y1 - 1, z, roof[0]);
  grid.set(Math.floor((x0 + x1 - 1) / 2), y1, Math.floor((z0 + z1 - 1) / 2), roof[2]);
  // the boards
  const n = 2 + (idx % 2);
  const dirs: [number, number][] = [[1, 0], [0, -1], [-1, 0], [0, 1]];
  let d0 = Math.floor(hash(idx, 1) * 4);
  const cx = Math.floor((x0 + x1 - 1) / 2), cz = Math.floor((z0 + z1 - 1) / 2);
  for (let k = 0; k < n; k++) {
    const [dx, dz] = dirs[d0 % 4];
    d0 += 1 + (hash(idx, k + 5) < 0.5 ? 1 : 0);
    const len = 6 + Math.floor(hash(idx, k + 9) * 3);
    const by = y1 - 5 - k * 4;
    const out = (x1 - x0) / 2 + 0.5;
    const col = k % 2 ? 0xc49a62 : WOOD[2];
    for (let t = 0; t < len; t++)
      for (let dy = -1; dy <= 1; dy++) {
        if (t === len - 1 && dy !== 0) continue; // the arrow tip
        const ink = dy === 0 && t >= 1 && t < len - 2 && hash(idx * 7 + k, t) < 0.6;
        const x = cx + Math.round(dx * (out + t)), z = cz + Math.round(dz * (out + t));
        // boards running along x sit on the post's z centre, and the other way round
        grid.set(x, by + dy, z, dy === -1 || t === 0 ? WOOD_DARK : ink ? INK : col);
      }
  }
  return m;
}

/** a stone lantern: a base, a shaft, a platform, a firebox with glowing paper windows, an upturned roof, a finial */
function stonelantern(p: Prop, hf: Heightfield, idx: number): TownModel {
  const { m, y0, y1, H } = setup(p, hf, 's', 1, 2);
  const { grid, x0, x1, z0, z1 } = m;
  const S = Math.min(x1 - x0, z1 - z0);
  const ax = x0 + Math.floor((x1 - x0 - S) / 2), az = z0 + Math.floor((z1 - z0 - S) / 2);
  const ring = (inset: number, y: number, col: (a: number, b: number) => number) => {
    for (let a = inset; a < S - inset; a++) for (let b = inset; b < S - inset; b++) {
      const c = col(a, b);
      if (c) grid.set(ax + a, y, az + b, c);
    }
  };
  const st = (a: number, b: number, y: number) => pick(LANTERN_STONE, hash(a + b * 7 + idx, y >> 1));
  const fb = Math.max(3, Math.round((H - 2) * 0.32));
  const roofH = 3, fin = 2;
  const shaft = Math.max(2, H - 2 - 1 - fb - roofH - fin);
  let y = 0;
  for (; y < y0 + 2; y++) ring(0, y, (a, b) => (y === y0 + 1 ? STONE_DARK : st(a, b, y)));
  const sw = S >= 6 ? 2 : Math.max(1, Math.floor((S - 2) / 2));
  for (const end = y + shaft; y < end; y++) ring(sw, y, (a, b) => st(a, b, y));
  ring(0, y, () => STONE_DARK);
  y++;
  // the firebox: corner posts and glowing paper windows on four sides
  for (const end = y + fb; y < end; y++) {
    const edgeRow = y === end - 1;
    ring(1, y, (a, b) => {
      const ea = a === 1 || a === S - 2, eb = b === 1 || b === S - 2;
      if ((ea && eb) || edgeRow) return st(a, b, y);
      return GLASS_LIT;
    });
  }
  // the roof: a wide slab with upturned corners, stepping in, a bit of moss
  ring(0, y, (a, b) => {
    const corner = (a === 0 || a === S - 1) && (b === 0 || b === S - 1);
    if (corner) grid.set(ax + a, y + 1, az + b, STONE_DARK);
    return hash(a * 5 + idx, b) < 0.15 ? MOSS[0] : STONE_DARK;
  });
  ring(1, y + 1, (a, b) => (hash(a + idx, b * 3) < 0.2 ? MOSS[1] : st(a, b, y + 1)));
  ring(Math.max(1, Math.floor(S / 2) - 1), y + 2, (a, b) => st(a, b, y + 2));
  y += roofH;
  const ca = Math.floor((S - 1) / 2);
  for (let k = 0; k < fin; k++) grid.set(ax + ca, y + k, az + ca, k === fin - 1 ? LANTERN_STONE[2] : STONE_DARK);
  return m;
}

/** a fence along the box's long side: wooden pickets on posts and rails, or a tall bamboo screen */
function fence(p: Prop, hf: Heightfield, idx: number): TownModel {
  const { m, f, L, T, y0, y1 } = setup(p, hf, axisFace(p), 1, 2);
  if (p.look === 'bamboo') {
    const r1 = y0 + Math.round((y1 - y0) * 0.3), r2 = y0 + Math.round((y1 - y0) * 0.68);
    const postAt = (u: number) => u === 0 || u === L - 1 || u % 14 === 0;
    for (let u = 0; u < L; u++) {
      const post = postAt(u);
      const cc = BAMBOO[(u & 1) * 2 + (hash(u + idx * 101, 3) < 0.25 ? 1 : 0)];
      const ph = u & 1 ? 2 : 0;
      const topY = post ? y1 : y1 - 1 - (hash(u * 3, idx) < 0.3 ? 1 : 0);
      for (let v = 0; v < T; v++)
        for (let y = 0; y < topY; y++) {
          let col = post ? POST_OLD : (y - y0 + ph) % 5 === 0 ? BAMBOO_NODE : cc;
          if (y < y0) col = post ? STONE_DARK : LEAF_DARK;
          f.set(u, y, v, col);
        }
    }
    // the rails, cord ties on them, the top rail
    for (const y of [r1, r2])
      for (let u = 0; u < L; u++) {
        if (postAt(u)) continue;
        const tie = u % 7 === 3;
        for (const v of T > 1 ? [0, T - 1] : [0]) f.set(u, y, v, tie ? CORD : BAMBOO_RAIL);
      }
    fill(f, 0, L, y1 - 1, y1, 0, T, (u) => (postAt(u) ? POST_OLD : u % 7 === 3 ? CORD : BAMBOO_RAIL));
    return m;
  }
  // wood: posts every ~1.5 m, a kick board, two rails, pickets with pointed tops
  const r1 = y0 + Math.round((y1 - y0) * 0.3), r2 = y0 + Math.round((y1 - y0) * 0.75);
  const postAt = (u: number) => u === 0 || u === L - 1 || u % 12 === 0;
  for (let u = 0; u < L; u++) {
    if (postAt(u)) {
      fill(f, u, u + 1, 0, y1, 0, T, (_u, y) => (y < y0 ? STONE_DARK : y === y1 - 1 ? TIMBER_LIGHT : TIMBER));
      continue;
    }
    fill(f, u, u + 1, 0, y0 + 1, 0, T, (_u, y) => (y < y0 ? STONE_DARK : WOOD_DARK));
    for (const y of [r1, r2]) fill(f, u, u + 1, y, y + 1, T > 1 ? T - 1 : 0, T, TIMBER);
    if (u % 2 === 0) {
      const top = y1 - 1 - (u % 4 === 0 ? 0 : 1);
      for (let y = y0 + 1; y < top; y++) f.set(u, y, 0, (u >> 1) & 1 ? WOOD[0] : WOOD[2]);
      f.set(u, top, 0, WOOD[1]);
    }
  }
  return m;
}

/** a flowering tree: a dark trunk in the box forking into branches, a crown of pale-pink blossom clusters above head height */
function blossom(p: Prop, hf: Heightfield, idx: number): TownModel {
  const side = 16;
  const m = frame(p, hf, side, 2);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2;
  const H = y1 - y0;
  const R = Math.min(side, Math.round(H * (0.3 + 0.06 * hash(idx, 9))));
  const cy = y1 - Math.round(H * 0.22) - 1; // the crown's middle
  const fork = y0 + Math.max(10, Math.round(H * 0.42)); // where the trunk splits
  const lx = (hash(idx, 1) - 0.5) * 3, lz = (hash(idx, 2) - 0.5) * 3; // a slight lean
  const flare = Math.max(1, Math.floor(Math.min(x1 - x0, z1 - z0) / 2));
  const bark = (y: number, a: number) => (hash(y >> 1, a + idx) < 0.3 ? BARK : BARK_DARK);
  const disc = (x: number, y: number, z: number, r: number, col: number) => {
    for (let a = -Math.ceil(r); a <= Math.ceil(r); a++)
      for (let b = -Math.ceil(r); b <= Math.ceil(r); b++) if (a * a + b * b <= r * r + 0.5) grid.set(Math.round(x) + a, y, Math.round(z) + b, col);
  };
  // the trunk: roots spread over the box, a bole up to the fork
  for (let y = 0; y <= fork; y++) {
    const t = Math.max(0, (y - y0) / (fork - y0));
    const r = y < y0 + 2 ? flare + 0.4 : y < y0 + 5 ? Math.max(1.2, flare - 0.6) : 1.2;
    disc(cx + lx * t, y, cz + lz * t, r, bark(y, 0));
  }
  // the clusters: one on top, the rest round it at the crown's rim, each with a branch from the fork
  const n = 5 + (idx % 3);
  const lumps: [number, number, number, number, number][] = [[cx + lx, cy + R * 0.25, cz + lz, R * 0.55, pick(BLOSSOM, hash(idx, 30))]];
  for (let k = 0; k < n; k++) {
    const a = ((k + hash(idx, k + 40) * 0.6) / n) * Math.PI * 2;
    const d = R * (0.5 + 0.2 * hash(idx, k + 50));
    lumps.push([cx + lx + Math.cos(a) * d, cy + (hash(idx, k + 60) - 0.45) * R * 0.5, cz + lz + Math.sin(a) * d, R * (0.38 + 0.14 * hash(idx, k + 70)), pick(BLOSSOM, hash(idx, k + 80))]);
  }
  for (const [px, py, pz] of lumps) {
    const fx = cx + lx, fz = cz + lz;
    const steps = Math.ceil(Math.hypot(px - fx, py - fork, pz - fz));
    for (let t = 0; t <= steps; t++) {
      const u = t / steps;
      disc(fx + (px - fx) * u, Math.round(fork + (py - fork) * u * 0.8), fz + (pz - fz) * u, u < 0.4 ? 1 : 0.5, bark(t, 1));
    }
  }
  for (const [px, py, pz, r, col] of lumps) {
    const ry = r * 0.72;
    for (let y = Math.floor(py - ry); y <= Math.ceil(py + ry); y++)
      for (let z = Math.floor(pz - r); z <= Math.ceil(pz + r); z++)
        for (let x = Math.floor(px - r); x <= Math.ceil(px + r); x++) {
          const dx = (x - px) / r, dy = (y - py) / ry, dz = (z - pz) / r;
          const d = dx * dx + dy * dy + dz * dz;
          if (d > 1 || (d > 0.7 && hash(x * 29 + z, y + idx) < 0.35)) continue; // ragged rims
          const h = hash(x * 3 + y, z + idx * 7);
          const c = dy < -0.35 ? BLOSSOM_DARK : dy > 0.55 ? BLOSSOM[2] : h < 0.015 ? LEAF[3] : col;
          if (grid.get(x, y, z) === 0 || dy > 0) grid.set(x, y, z, c);
        }
  }
  return m;
}

/** a sculpted garden pine: a leaning, twisting trunk, flat cloud-like pads of needles, a mossy root mound */
function gardenpine(p: Prop, hf: Heightfield, idx: number): TownModel {
  const side = 14;
  const m = frame(p, hf, side, 2);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2;
  const H = y1 - y0;
  const lean = hash(idx, 1) * Math.PI * 2;
  const A = 4 + hash(idx, 2) * 4;
  const topY = y1 - 3;
  const trunkAt = (y: number): [number, number] => {
    const t = Math.max(0, (y - y0) / (topY - y0));
    const o = A * Math.sin(t * Math.PI * 0.85), w = 1.5 * Math.sin(t * Math.PI * 2.2);
    return [cx + Math.cos(lean) * o - Math.sin(lean) * w, cz + Math.sin(lean) * o + Math.cos(lean) * w];
  };
  // the mound: moss and a few stones over the box footprint
  for (let z = z0; z < z1; z++)
    for (let x = x0; x < x1; x++) {
      const d = Math.hypot(x - cx, z - cz);
      const h = d < (x1 - x0) * 0.3 ? 2 : 1;
      for (let y = 0; y < y0 + h; y++) grid.set(x, y, z, y < y0 ? STONE_DARK : hash(x * 7 + idx, z) < 0.25 ? pick(STONE, hash(x, z)) : pick(MOSS, hash(x + z, idx)));
    }
  // the trunk
  for (let y = y0; y <= topY; y++) {
    const t = (y - y0) / (topY - y0);
    const r = t < 0.12 ? 2 : t < 0.55 ? 1.5 : 1;
    const [tx, tz] = trunkAt(y);
    for (let a = -2; a <= 2; a++)
      for (let b = -2; b <= 2; b++) if (Math.hypot(a, b) <= r) grid.set(Math.round(tx) + a, y, Math.round(tz) + b, pick(PINE_BARK, hash(a + y, b * 3 + idx)));
  }
  // the pads: alternating sides up the trunk, the lowest above head height, a crown pad on top
  const n = 4 + (idx % 2);
  const low = y0 + Math.max(17, Math.round(H * 0.45));
  for (let k = 0; k < n; k++) {
    const last = k === n - 1;
    const py = last ? topY + 1 : Math.round(low + (k * (topY - 2 - low)) / Math.max(1, n - 2));
    const [tx, tz] = trunkAt(Math.min(py, topY));
    const a = lean + k * 2.4 + (hash(idx, k + 10) - 0.5) * 0.8; // the pads fan round the trunk
    const dist = last ? 1 : 4.5 + hash(idx, k + 20) * 3;
    const px = tx + Math.cos(a) * dist, pz = tz + Math.sin(a) * dist;
    const rx = last ? 3.4 : 3.8 + hash(idx, k + 30) * 1.4 - k * 0.2;
    // the branch out to it
    for (let t = 0; t <= dist; t++) grid.set(Math.round(tx + Math.cos(a) * t), py - 1, Math.round(tz + Math.sin(a) * t), PINE_BARK[0]);
    // a pad is a cloud of three blobs along its branch, the middle one a grain higher
    const blobs: [number, number, number, number][] = [-0.55, 0, 0.55].map((o, j) => [
      px + Math.cos(a) * o * rx + Math.sin(a) * (hash(idx + j, k) - 0.5) * 1.5,
      pz + Math.sin(a) * o * rx - Math.cos(a) * (hash(idx + j, k) - 0.5) * 1.5,
      py + (j === 1 ? 1 : 0),
      rx * (j === 1 ? 0.75 : 0.6),
    ]);
    const span = Math.ceil(rx * 1.4) + 1;
    for (let z = Math.round(pz - span); z <= Math.round(pz + span); z++)
      for (let x = Math.round(px - span); x <= Math.round(px + span); x++) {
        const cells = new Map<number, number>(); // y -> 1 body, 2 underside
        for (const [bx, bz, by, br] of blobs) {
          const d = Math.hypot(x - bx, z - bz) * (1 + 0.3 * (hash(x * 3 + k, z + idx) - 0.5));
          if (d > br) continue;
          cells.set(by, 1);
          if (d < br * 0.65) cells.set(by + 1, 1);
          if (d < br * 0.8) cells.set(by - 1, cells.get(by - 1) ?? 2);
        }
        const ys = [...cells.keys()];
        if (!ys.length) continue;
        const topY = Math.max(...ys);
        for (const [y, kind] of cells) grid.set(x, y, z, y === topY ? pick(PINE_LIGHT, hash(x, z + k)) : kind === 2 && y === Math.min(...ys) ? PINE_DARK : pick(PINE, hash(x + y, z * 3)));
      }
  }
  return m;
}

/** a natural rounded boulder filling its box: grey-brown strata, cracks, moss on its top */
function bathrock(p: Prop, hf: Heightfield, idx: number): TownModel {
  const { m } = setup(p, hf, 's', 1, 1);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const W = x1 - x0, D = z1 - z0, H = y1 - y0;
  const pw = 2.3 + hash(idx, 1) * 1.2;
  const bumps: [number, number, number][] = [];
  for (let k = 0; k < 3; k++) bumps.push([(hash(idx, k + 2) - 0.5) * 1.2, (hash(idx, k + 5) - 0.5) * 1.2, 0.15 + 0.2 * hash(idx, k + 8)]);
  const slope = (hash(idx, 11) - 0.5) * 0.5;
  for (let z = z0; z < z1; z++)
    for (let x = x0; x < x1; x++) {
      const nx = (x + 0.5 - x0 - W / 2) / (W / 2), nz = (z + 0.5 - z0 - D / 2) / (D / 2);
      const e = Math.abs(nx) ** pw + Math.abs(nz) ** pw;
      if (e > 1) continue;
      let h = Math.pow(1 - e, 0.38) * (0.82 + slope * nx);
      for (const [bx, bz, s] of bumps) h += s * Math.exp(-((nx - bx) ** 2 + (nz - bz) ** 2) * 3);
      h *= 0.9 + 0.12 * hash(x >> 1, z >> 1);
      const top = Math.max(1, Math.min(H, Math.round(h * H * 0.92)));
      for (let y = 0; y < y0 + top; y++) {
        const atTop = y === y0 + top - 1;
        let col = pick(ROCK, hash(Math.floor((y + hash(x >> 1, z >> 1) * 3) / 2) + idx, 3));
        if (hash(x * 13 + y, z * 7 + idx) < 0.05) col = ROCK_CRACK;
        if (atTop && e < 0.75 && hash((x >> 1) + idx * 3, z >> 1) < 0.5) col = pick(MOSS, hash(x, z));
        grid.set(x, y, z, col);
      }
    }
  return m;
}

/** a bamboo water spout over a small stone basin: the spout points to the front, water falls into the basin */
function spout(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const { m, f, L, T, y0, y1 } = setup(p, hf, face, 1, 2);
  // pebbles over the footprint
  fill(f, 0, L, 0, y0 + 1, 0, T, (u, y, v) => (y < y0 ? STONE_DARK : pick(STONE, hash(u * 3 + idx, v))));
  // the basin in front: rounded stone with water
  const bt = Math.max(3, T - 2), bh = 3;
  const c = (L - 1) / 2;
  const inB = (u: number, v: number) => !((u === 0 || u === L - 1) && (v === 0 || v === bt - 1));
  fill(f, 0, L, y0 + 1, y0 + 1 + bh, 0, bt, (u, y, v) => {
    if (!inB(u, v)) return 0;
    const rim = u === 0 || u === L - 1 || v === 0 || v === bt - 1;
    if (!rim && y === y0 + bh) return 0;
    if (!rim && y === y0 + bh - 1) return hash(u, v + idx) < 0.2 ? WATER_LIGHT : WATER;
    return y === y0 + bh && hash(u + idx, v) < 0.3 ? MOSS[0] : pick(GRANITE, hash(u + v * 3, y));
  });
  // the bamboo post at the back with a shorter one beside it, the spout pipe to the front
  const pu = Math.round(c), pv = T - 1;
  const py = y1 - 2;
  for (let y = y0 + 1; y <= py; y++) f.set(pu, y, pv, (y - y0) % 4 === 0 ? BAMBOO_NODE : BAMBOO[0]);
  f.set(pu, py + 1, pv, BAMBOO_CUT);
  const pu2 = pu + 1 < L ? pu + 1 : pu - 1;
  for (let y = y0 + 1; y < py - 3; y++) f.set(pu2, y, pv, (y - y0) % 4 === 2 ? BAMBOO_NODE : BAMBOO[2]);
  f.set(pu, y0 + 4, pv - 1, CORD);
  const tipV = Math.max(1, Math.floor(bt / 2));
  for (let v = pv - 1; v >= tipV; v--) f.set(pu, py - (v < (pv + tipV) / 2 ? 1 : 0), v, v === tipV ? BAMBOO_CUT : BAMBOO[1]);
  // the falling water
  for (let y = y0 + bh; y < py - 1; y++) f.set(pu, y, tipV, (y + idx) % 3 ? WATER_LIGHT : WATER);
  // a ladle resting on the basin's back rim, a mossy stone at a back corner
  for (let u = 1; u < L - 1; u++) f.set(u, y0 + 1 + bh, bt - 1, u === 1 ? HINOKI[0] : BAMBOO[3]);
  for (let u = 0; u < 2; u++) for (let v = bt; v < T; v++) for (let y = y0 + 1; y < y0 + 3; y++) if (!(u === pu && v === pv)) f.set(L - 1 - u, y, v, y === y0 + 2 ? MOSS[1] : pick(ROCK, hash(u, v + y)));
  return m;
}

/** a duckboard with a stack of small wooden bath buckets and a low stool with a folded towel */
function tubs(p: Prop, hf: Heightfield, idx: number): TownModel {
  const { m, f, L, T, y0, H } = setup(p, hf, axisFace(p), 1, 2);
  fill(f, 0, L, 0, y0 + 1, 0, T, (_u, y, v) => (y < y0 ? STONE_DARK : v % 2 ? HINOKI_DARK : HINOKI[1]));
  // the stool at the far end along u
  const sa = Math.max(2, L - 3);
  const sy = y0 + Math.min(2, H - 1);
  fill(f, sa, L, y0 + 1, sy, 0, T, (u) => (u === sa || u === L - 1 ? HINOKI_DARK : 0));
  fill(f, sa, L, sy, sy + 1, 0, T, HINOKI[2]);
  if (T >= 2) fill(f, sa, Math.min(L, sa + 2), sy + 1, sy + 2, 0, 2, hash(idx, 4) < 0.6 ? TOWELS[0] : pick(TOWELS, hash(idx, 5)));
  // the buckets: one or two stacked, round, hooped, open
  const n = H >= 4 ? 2 + (idx % 2) : 2;
  const bucket = (u: number, v: number, y: number, open: boolean) => {
    fill(f, u, u + 3, y, y + 2, v, v + 3, (uu, yy, vv) => {
      if ((uu === u || uu === u + 2) && (vv === v || vv === v + 2)) return 0;
      if (open && yy === y + 1 && uu === u + 1 && vv === v + 1) return HINOKI_DARK;
      return yy === y + 1 ? HINOKI[2] : HINOKI[0];
    });
  };
  const bv = Math.max(0, Math.floor((T - 3) / 2));
  for (let k = 0; k < Math.min(n, 2); k++) bucket(0, bv, y0 + 1 + k, k === Math.min(n, 2) - 1);
  // a third bucket beside the stack when there is room
  if (n > 2 && sa >= 6) bucket(3, bv, y0 + 1, true);
  return m;
}

/** the model of a W1 furniture kind, or null for a kind this file does not draw */
export function furnitureModel(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel | null {
  switch (p.kind) {
    case 'counter': return counter(p, hf, idx, face);
    case 'bar': return bar(p, hf, idx, face);
    case 'shelf': return shelf(p, hf, idx, face);
    case 'table': return table(p, hf, idx);
    case 'chair': return chair(p, hf, idx, face);
    case 'stool': return stool(p, hf, idx);
    case 'fireplace': return fireplace(p, hf, idx, face);
    case 'forge': return forge(p, hf, idx, face);
    case 'grindstone': return grindstone(p, hf, idx, face);
    case 'cask': return cask(p, hf, idx, face);
    case 'lockers': return lockers(p, hf, idx, face);
    case 'planter': return planter(p, hf, idx);
    case 'cart': return cart(p, hf, idx, face);
    case 'banner': return banner(p, hf, idx, p.face ? face : 'e');
    case 'signpost': return signpost(p, hf, idx);
    case 'stonelantern': return stonelantern(p, hf, idx);
    case 'fence': return fence(p, hf, idx);
    case 'blossom': return blossom(p, hf, idx);
    case 'gardenpine': return gardenpine(p, hf, idx);
    case 'bathrock': return bathrock(p, hf, idx);
    case 'spout': return spout(p, hf, idx, face);
    case 'tubs': return tubs(p, hf, idx);
  }
  return null;
}
