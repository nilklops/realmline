// Open world P2 (L): the looks the west's props carry (props.json `look`), drawn in the town's voxel style
// (12.5 cm grains, props.ts). Original designs:
//   house    sumine (the capital's houses: white plaster, dark timber, grey kawara tiles), machiya (a two-storey
//            shop: a lattice front, a pent roof, slit windows upstairs, a noren), kura (a white storehouse, a namako-tiled base), yashiki (a long low
//            residence), temple (dark planks, a deep hip-and-gable roof, copper or kawara), nationhall (the 蒼嶺 hall:
//            two storeys of plaster, a big hip-and-gable roof, a roofed porch, the azure emblem), workshop / armory / inn (the town's), wardrobe (a cloth sign),
//            onsen (dark planks, the steam sign), stable (a plank barn, a big braced door, hay), ashihara (reed
//            thatch), yunohana (dark planks, grey tiles, steam), shimosato (stone under snowy roofs), kokebashi
//            (mossy roofs and footings), takane (an alpine log lodge, snow on the eaves), icehut (an ice-block dome)
//            chaya (a thatched teahouse, its front open on a red bench) (world loop round 4: every house Japanese —
//            plaster and dark timber, kawara in a few tones, copper on temples, deep eaves, lattice fronts, noren)
//   tower    sumine (a corner turret: battered stone base, white plaster, a waist pent roof, hip-and-gable top),
//            belltower (a tall stone shaft, clock faces, a belfry; not placed in the world), ruin (broken, mossy)
//   gate     sumine (the gatehouse: stone-and-plaster piers, the upper floor over the passage under its roof), sorei (azure and silver), hoshimi (night violet), practice (vermilion posts, a crossed-blades
//            plaque), trial (dark stone, violet runes), ruins (broken, mossy) — the gate's piers and lintel
//   wall     sumine (a stone base, white plaster, a kawara cap), neribei (a plaster garden wall under a kawara cap),
//            ishigaki (a keep's battered stone base)
//   board    warboard (the 戦況図: a painted map with the nations' markers)
// Every function returns null for a look it does not know: the kind's own model draws it (props.ts townModel).
// No top-level reads of props.ts bindings (the props.ts ↔ looks.ts import cycle): colours are literals here.
import type { Heightfield, Prop } from '../terrain';
import { type Face, type TownModel, BEAM, BOARD, POST, board, frame, front, gatePart, hash, house, jroof, parapet, pick, shell, stoneAt, workshop } from './props';

const AZURE = [0x3d6fae, 0x335f98, 0x284c7c];
const AZURE_LIGHT = 0x5b8cc8;
/** kawara: the capital's grey fired tiles */
const KAWARA = [0x5a5d62, 0x4e5156, 0x383a3e];
const NAMAKO = 0x3c3f44;
// kawara tones for the capital (a little variety: smoked, blue-grey, silver, a warm grey) and copper for temples
const KAWARA_TONES = [KAWARA, [0x4c4f54, 0x43464b, 0x2f3135], [0x56606b, 0x4c555f, 0x363c44], [0x66625e, 0x5a5652, 0x403d3a], [0x5f6266, 0x55585c, 0x3c3e42]];
const COPPER = [0x5f9a86, 0x548a77, 0x3e6c5c];
const kawara = (idx: number) => pick(KAWARA_TONES, hash(idx, 4321));
const CLAY = [0xd8c29a, 0xcfb98f]; // the ochre clay plaster of some machiya
const SILVER = 0xd7dde3;
const VIOLET = [0x5a4a8a, 0x483a72];
const VIOLET_GLOW = 0xa88cff;
const VERMILION = [0xc2452f, 0xa8392a];
const THATCH = [0xc4a467, 0xb39459, 0x8d7344];
const GREY_TILE = [0x5d5a57, 0x524f4c, 0x403e3c];
const LODGE_ROOF = [0x5b4636, 0x4f3d30, 0x3c2e24];
const SNOW = [0xf3f6f8, 0xe6edf2];
const ICE = [0xcfe6f2, 0xbcdcec, 0xa9cfe3];
const MOSS = [0x5f7f3a, 0x6e8f42, 0x4f6c31];
const HAY = [0xd9bd6a, 0xc9a957];
const PLASTER_WHITE = 0xf1ece0;
const BRONZE = [0x8f6a2e, 0xa77c36, 0x7a5826];
const CLOCK = 0xf0e6cc;
const INK = 0x2a2220;
const GOLD = 0xd9b45a;
const STONE_DARK = 0x77716a;
const TIMBER = 0x5b3e29;
const WOOD_DARK = 0x4e3523;
const JADE = 0x2f9a7e;
const JADE_DARK = 0x237460;
const CREAM = 0xf2ead2;
const STEEL = 0xc9ced3;

/** recolours every grain of a colour (the town models' jade and gold → a look's) */
function recolour(m: TownModel, map: Record<number, number>): void {
  const d = m.grid.data;
  for (let i = 0; i < d.length; i++) {
    const c = map[d[i]];
    if (c !== undefined) d[i] = c;
  }
}

/** breaks a model up: drops some exposed grains above `from` and mosses the tops (ruins) */
function ruinate(m: TownModel, seed: number, drop: number, from = 0): void {
  const g = m.grid;
  for (let z = 0; z < g.sz; z++)
    for (let x = 0; x < g.sx; x++) {
      let top = true;
      for (let y = g.sy - 1; y >= from; y--) {
        const c = g.get(x, y, z);
        if (!c) continue;
        const r = hash(x * 131 + z * 7 + seed, y);
        if (r < drop && (top || !g.get(x + 1, y, z) || !g.get(x - 1, y, z) || !g.get(x, y, z + 1) || !g.get(x, y, z - 1))) {
          g.set(x, y, z, 0);
          continue;
        }
        if (top) g.set(x, y, z, r < drop + 0.45 ? pick(MOSS, hash(x, z + seed)) : c);
        top = false;
      }
    }
}

// ---------------------------------------------------------------- houses

/** roof grains under snow: the outer layer white, the eaves' underside keeps the tile */
const snowRoof = (seed: number) => (x: number, y: number, z: number, c: number, top: boolean) => (top ? (hash(x * 5 + seed, z * 3 + y) < 0.1 ? c : pick(SNOW, hash(x, z) * 0.99)) : c);
/** moss in patches on the roof's outer layer */
const mossRoof = (seed: number) => (x: number, y: number, z: number, c: number, top: boolean) => {
  if (!top) return c;
  const n = Math.sin(x * 0.31 + seed) + Math.sin(z * 0.27 - seed * 0.5) + Math.sin((x + z) * 0.13);
  return n > 0.6 ? pick(MOSS, hash(x, z)) : c;
};
/** reed thatch: streaks down the slope, a dark ridge */
const thatchRoof = (x: number, y: number, z: number, c: number, top: boolean) => (top ? (c === THATCH[2] ? WOOD_DARK : hash(x * 3 + z, y >> 1) < 0.3 ? THATCH[2] : pick(THATCH, hash(x + z * 17, 3) * 0.66)) : THATCH[2]);

/** moss climbs the footing of a house (the lowest metre round it) */
function mossFoot(m: TownModel, seed: number): void {
  const g = m.grid;
  for (let z = 0; z < g.sz; z++)
    for (let x = 0; x < g.sx; x++)
      for (let y = 0; y < m.y0 + 8; y++) {
        const c = g.get(x, y, z);
        if (!c || (g.get(x + 1, y, z) && g.get(x - 1, y, z) && g.get(x, y, z + 1) && g.get(x, y, z - 1))) continue;
        if (hash(x * 17 + seed, z * 5 + y) < 0.35 + (m.y0 - y) * 0.06) g.set(x, y, z, pick(MOSS, hash(x, y + z)));
      }
}

/** a steam sign: a bowl and three rising wisps (onsen, yunohana) */
const STEAM_ICON = {
  rows: ['.r.r.r.', '.r.r.r.', 'r.r.r..', '.r.r.r.', '.......', 'bbbbbbb', '.bwwwb.', '..bbb..'],
  pal: { r: 0xc8564a, b: 0x3f6fae, w: 0x9ecbe8 },
};
const CLOTH_ICON = { rows: ['.......', '.rrrrr.', 'rrrrrrr', '.rwrwr.', '.rrrrr.', '.rwrwr.', '.rrrrr.'], pal: { r: 0x3d6fae, w: 0xf2e6c8 } };
const EMBLEM = { rows: ['...s...', '..sas..', '.sa.as.', 'sa.s.as', '.sa.as.', '..sas..', '...s...'], pal: { s: SILVER, a: AZURE[0] } };

function houseLook(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel | null {
  switch (p.look) {
    case 'sumine':
      return house(p, hf, idx, face, { roof: kawara(idx), plaster: PLASTER_WHITE, chimney: 0, sign: '' });
    case 'machiya':
      return house(p, hf, idx, face, { storeys: 2, koshi: true, roof: kawara(idx), plaster: hash(idx, 17) < 0.3 ? pick(CLAY, hash(idx, 18)) : PLASTER_WHITE, chimney: 0, form: hash(idx, 19) < 0.8 ? 'kirizuma' : 'irimoya' });
    case 'yashiki':
      return house(p, hf, idx, face, { roof: kawara(idx), plaster: PLASTER_WHITE, chimney: 0, sign: '', koshi: false, form: hash(idx, 19) < 0.7 ? 'irimoya' : 'yosemune', eave: 7 });
    case 'temple':
      return house(p, hf, idx, face, { wall: 'plank', roof: hash(idx, 23) < 0.5 ? COPPER : KAWARA, chimney: 0, sign: '', margin: 14, form: 'irimoya', eave: 12 });
    case 'kura': {
      const m = house(p, hf, idx, face, { storeys: 2, roof: kawara(idx), plaster: PLASTER_WHITE, chimney: 0, sign: '', door: true, koshi: false, form: 'kirizuma', eave: 4 });
      namako(m);
      return m;
    }
    case 'nationhall':
      return nationHall(p, hf, idx, face);
    case 'chaya':
      return chaya(p, hf, idx, face);
    case 'workshop':
      return workshop(p, hf, idx, face);
    case 'wardrobe':
      return signed(p, hf, idx, face, CLOTH_ICON, { roof: KAWARA, plaster: PLASTER_WHITE, chimney: 0 });
    case 'onsen':
      return signed(p, hf, idx, face, STEAM_ICON, { wall: 'plank', roof: GREY_TILE, chimney: 0 });
    case 'stable':
      return stable(p, hf, idx, face);
    case 'ashihara':
      return house(p, hf, idx, face, { roof: THATCH, roofFx: thatchRoof, chimney: 0 });
    case 'yunohana':
      return house(p, hf, idx, face, { wall: 'plank', roof: GREY_TILE });
    case 'shimosato':
      return house(p, hf, idx, face, { stone: true, roof: GREY_TILE, roofFx: snowRoof(idx) });
    case 'kokebashi': {
      const m = house(p, hf, idx, face, { roof: [0x667d4a, 0x5a7042, 0x465a34], roofFx: mossRoof(idx) });
      mossFoot(m, idx);
      return m;
    }
    case 'takane':
      return house(p, hf, idx, face, { wall: 'log', roof: LODGE_ROOF, chimney: 1, roofFx: snowRoof(idx + 3) });
    case 'icehut':
      return iceHut(p, hf, idx, face);
  }
  return null;
}

/** the storehouse's base: its plaster's lowest 1.5 m in a lattice of dark tiles and white joints (namako-kabe) */
function namako(m: TownModel): void {
  const g = m.grid;
  for (let y = m.y0; y < m.y0 + 17; y++)
    for (let z = 0; z < g.sz; z++)
      for (let x = 0; x < g.sx; x++) {
        if (g.get(x, y, z) !== PLASTER_WHITE) continue;
        const u = x + z;
        g.set(x, y, z, (u + y) % 6 === 0 || (u - y + 600) % 6 === 0 ? PLASTER_WHITE : NAMAKO);
      }
}

/** a house with an icon hanging by its door */
function signed(p: Prop, hf: Heightfield, idx: number, face: Face, icon: { rows: string[]; pal: Record<string, number> }, o: Parameters<typeof house>[4]): TownModel {
  const m = house(p, hf, idx, face, { ...o, sign: '', margin: 16 });
  const f = front(m, face);
  const u = Math.max(3, Math.floor(f.L / 2) - 12);
  const y = m.y0 + 26;
  // the bracket and a board with the icon, as the town's hanging signs
  const W = icon.rows[0].length, H = icon.rows.length;
  for (let v = -W - 3; v <= 0; v++) f.set(u, y, v, 0x3f3d3c);
  for (let r = -1; r <= H; r++)
    for (let c = -1; c <= W; c++) {
      const v = -2 - W + c, yy = y - 3 - r;
      if (r < 0 || r === H || c < 0 || c === W) f.set(u, yy, v, TIMBER);
      else {
        const ch = icon.rows[r][c];
        f.set(u, yy, v, ch === '.' ? 0xe9dcbc : (icon.pal as Record<string, number>)[ch] ?? 0xe9dcbc);
      }
    }
  return m;
}

/** the nation hall: a two-storey hall of white plaster and dark timber on a stone base under a big hip-and-gable
 * roof, a deep entrance porch of dark posts under its own kawara roof, the azure emblem over the porch */
function nationHall(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = house(p, hf, idx, face, { storeys: 2, roof: KAWARA, plaster: PLASTER_WHITE, sign: '', chimney: 0, margin: 24, koshi: false, form: 'irimoya', eave: 10 });
  const f = front(m, face);
  const sill = m.y0 + 5, L = f.L;
  const porchTop = sill + 30, out = 20, c = Math.floor(L / 2), hw = Math.min(28, Math.floor(L / 2) - 6);
  // the porch floor (stone, steps down in front), its posts, a beam, its own little roof (kawara, gable to the front)
  for (let u = c - hw; u <= c + hw; u++)
    for (let v = -out; v < 0; v++) for (let y = 0; y < sill; y++) f.set(u, y, v, y === sill - 1 ? STONE_DARK : stoneAt(u, y, idx, 5));
  for (let y = 0; y < sill - 1; y++) for (let u = c - hw; u <= c + hw; u++) for (let k = 1; k <= Math.floor((sill - 1 - y) / 2); k++) f.set(u, y, -out - k, stoneAt(u, y, idx + 2, 5));
  for (const pu of [c - hw + 1, c - Math.round(hw / 3), c + Math.round(hw / 3), c + hw - 2])
    for (let y = sill; y < porchTop; y++) for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) f.set(pu + a, y, -out + 2 + b, 0x2a1f18);
  for (let u = c - hw; u <= c + hw; u++) for (let v = -out + 1; v < 0; v++) for (const y of [porchTop, porchTop + 1]) f.set(u, y, v, BEAM);
  for (let u = c - hw - 3; u <= c + hw + 3; u++)
    for (let v = -out - 3; v < 1; v++) {
      const du = Math.abs(u - c);
      const ry = porchTop + 2 + Math.max(0, Math.round((hw + 3 - du) * 0.45));
      for (let y = ry - 1; y <= ry; y++) f.set(u, y, v, du < 1.5 ? KAWARA[2] : (Math.floor((hw + 3 - du) / 3) % 2 ? KAWARA[0] : KAWARA[1]));
      if (v === -out - 3) for (let y = porchTop + 2; y < ry - 1; y++) f.set(u, y, v + 1, du < 1 || y === porchTop + 2 ? BEAM : 0xe9dcbc);
    }
  // the emblem over the porch's roof, on the hall's front
  const E = EMBLEM.rows;
  const ey = porchTop + 2 + Math.round((hw + 3) * 0.45) + 18;
  for (let r = 0; r < E.length; r++)
    for (let q = 0; q < E[r].length; q++) {
      const ch = E[r][q];
      if (ch === '.') continue;
      for (const s2 of [0, 1]) for (const t of [0, 1]) f.set(c - 7 + q * 2 + s2, ey - r * 2 - t, -1, (EMBLEM.pal as Record<string, number>)[ch]);
    }
  return m;
}

/** a teahouse (茶屋): one storey under a thatched hip-and-gable roof, its front open (a red-felt bench inside the
 * lattice posts, a big noren), a paper lantern by the door */
function chaya(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = house(p, hf, idx, face, { storeys: 1, roof: THATCH, roofFx: thatchRoof, plaster: PLASTER_WHITE, chimney: 0, sign: '', koshi: false, form: 'irimoya', eave: 9, margin: 12 });
  const f = front(m, face);
  const sill = m.y0 + 5, L = f.L;
  // the open front: the wall's middle taken out, a red bench along it, posts
  for (let u = 4; u < L - 4; u++)
    for (let y = sill; y < sill + 18; y++) for (let v = 0; v < 3; v++) f.set(u, y, v, (u - 4) % 16 < 2 ? 0x3b2a1f : 0);
  for (let u = 6; u < L - 6; u++) for (let v = 3; v < 8; v++) for (let y = sill; y < sill + 4; y++) f.set(u, y, v, y === sill + 3 ? 0xc0392b : 0x3b2a1f);
  // the noren across the top of the opening
  for (let u = 4; u < L - 4; u++) for (let y = sill + 14; y < sill + 18; y++) if ((u - 4) % 7 !== 6) f.set(u, y, -1, u % 14 < 7 ? 0x6b2f2a : 0x7a3a33);
  // a paper lantern on a post at the corner
  for (let y = 0; y < sill + 16; y++) f.set(1, y, -6, 0x3b2a1f);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let y = sill + 16; y < sill + 21; y++) f.set(1 + a, y, -6 + b, y === sill + 16 || y === sill + 20 ? 0x3b2a1f : 0xf0d9a0);
  return m;
}

/** a stable: a plank barn with a wide braced door and hay bales by it */
function stable(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = house(p, hf, idx, face, { wall: 'plank', roof: [0x9c4b33, 0x8a4230, 0x6f3424], door: false, sign: '', chimney: 0, margin: 14 });
  const f = front(m, face);
  const sill = m.y0 + 5, L = f.L;
  for (const c of [Math.floor(L * 0.3), Math.floor(L * 0.7)]) {
    const w = 12, h = 24;
    for (let u = c - w; u <= c + w; u++)
      for (let y = sill; y < sill + h; y++) {
        const du = u - c, dy = y - sill;
        const frameC = Math.abs(du) === w || dy === h - 1 || du === 0;
        const brace = Math.abs(Math.abs(du) - Math.round((dy * w) / h)) <= 0 || Math.abs(Math.abs(du) - Math.round(((h - 1 - dy) * w) / h)) <= 0;
        f.set(u, y, -1, frameC || brace ? TIMBER : pick([0x8a6040, 0x7c5537], ((u >> 1) & 1) * 0.6));
      }
    // hay bales beside the door
    for (let u = c + w + 2; u < c + w + 10; u++) for (let y = 0; y < sill + 6; y++) for (let v = -9; v < -3; v++) if (y >= sill - 1) f.set(u, y, v, pick(HAY, hash(u + v, y)));
  }
  return m;
}

/** an ice hut: a dome of ice blocks over the box, a low door on the front, a stovepipe */
function iceHut(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = frame(p, hf, 2, 8);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2;
  const rx = (x1 - x0) / 2 + 0.5, rz = (z1 - z0) / 2 + 0.5, ry = y1 - y0;
  for (let y = 0; y < y1; y++)
    for (let z = z0 - 1; z <= z1; z++)
      for (let x = x0 - 1; x <= x1; x++) {
        const dy = Math.max(0, y - y0) / ry;
        const d = ((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2 + dy * dy;
        if (d > 1) continue;
        const inner = ((x - cx) / (rx - 2)) ** 2 + ((z - cz) / (rz - 2)) ** 2 + (Math.max(0, y - y0) / (ry - 2)) ** 2;
        if (inner < 1 && y >= y0) continue;
        const row = Math.floor((y - y0) / 3), seam = (y - y0) % 3 === 2 || (x + z + (row % 2) * 2) % 5 === 0;
        grid.set(x, y, z, seam ? ICE[2] : pick(ICE, hash(x * 3 + row, z + idx) * 0.66));
      }
  // the door: a dark arch on the front
  const f = front(m, face);
  const c = Math.floor(f.L / 2);
  for (let u = c - 3; u <= c + 3; u++) for (let y = y0; y < y0 + 10 - Math.abs(u - c); y++) for (let v = -2; v < 3; v++) f.set(u, y, v, v < 2 ? 0 : 0x2c3a46);
  // a stovepipe through the dome's top
  const sx = Math.round(cx + 2), sz = Math.round(cz - 2);
  for (let y = y1 - 6; y < y1 + 6; y++) grid.set(sx, y, sz, y >= y1 + 4 ? 0x2a2a2a : 0x4a4644);
  return m;
}

// ---------------------------------------------------------------- towers

function towerLook(p: Prop, hf: Heightfield, idx: number, toward: [number, number]): TownModel | null {
  if (p.look === 'sumine') return wallTower(p, hf, idx, toward);
  if (p.look === 'belltower') return bellTower(p, hf, idx, toward);
  if (p.look === 'ruin') return ruinTower(p, hf, idx);
  return null;
}

/** the side (shell face 0 −z, 1 +z, 2 −x, 3 +x) looking toward a point */
function faceTo(p: Prop, toward: [number, number]): number {
  const cx = (p.min[0] + p.max[0]) / 2, cz = (p.min[2] + p.max[2]) / 2;
  return Math.abs(toward[0] - cx) > Math.abs(toward[1] - cz) ? (toward[0] < cx ? 2 : 3) : toward[1] < cz ? 0 : 1;
}

/** a pyramid roof from y (grains) over the box with an overhang, its apex `rise` up; a gold finial */
function pyramid(m: TownModel, y: number, over: number, rise: number, tiles: number[], finial: number): void {
  const { grid, x0, x1, z0, z1 } = m;
  const hw = Math.max(x1 - x0, z1 - z0) / 2 + over;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2;
  for (let z = z0 - over; z < z1 + over; z++)
    for (let x = x0 - over; x < x1 + over; x++) {
      const a = Math.max(Math.abs(x - cx), Math.abs(z - cz));
      const top = y + Math.floor(rise * (1 - a / hw));
      const row = Math.floor((hw - a) / 3);
      const hip = Math.abs(Math.abs(x - cx) - Math.abs(z - cz)) < 1;
      for (let yy = Math.max(y, top - 2); yy <= top; yy++) grid.set(x, yy, z, hip ? tiles[2] : row % 2 ? tiles[0] : tiles[1]);
    }
  const fx = Math.round(cx), fz = Math.round(cz);
  for (let k = 0; k < finial; k++) grid.set(fx, y + rise + 1 + k, fz, k === finial - 1 || k % 4 === 2 ? GOLD : 0x3f3d3c);
}

/** a corner turret (隅櫓) of the capital: a battered stone base, a white plaster body with a dark board wainscot and
 * slit windows, a pent roof round its waist and a hip-and-gable roof on top */
function wallTower(p: Prop, hf: Heightfield, idx: number, toward: [number, number]): TownModel {
  const m = frame(p, hf, 8, 4);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const H = y1 - y0;
  const base = y0 + Math.round(H * 0.32), mid = base + Math.round(H * 0.3), wallTop = y1 - Math.round(H * 0.2);
  const door = faceTo(p, toward);
  const W = x1 - x0;
  // the stone base: battered (one grain in every four up), from the ground
  for (let y = 0; y < base; y++) {
    const inset = Math.max(0, Math.floor((y - y0) / 4)) - 2;
    for (let z = z0 - 2; z < z1 + 2; z++)
      for (let x = x0 - 2; x < x1 + 2; x++) {
        const d = Math.min(x - (x0 - 2), x1 + 1 - x, z - (z0 - 2), z1 + 1 - z);
        if (d < inset || (d > inset + 3 && y > y0 + 4)) continue;
        grid.set(x, y, z, stoneAt(x + z, y, idx * 5, 6));
      }
  }
  shell(m, base, wallTop, 3, (u, y, f, d) => {
    const c = W / 2;
    if (f === door && Math.abs(u - c) <= 4 && y >= base && y < base + 18) return Math.abs(u - c) === 4 || y === base + 17 ? POST : d === 0 ? 0 : 0x5e3b22;
    if (u < 2 || u >= W - 2) return POST;
    const fy = y - (y < mid ? base : mid);
    if (Math.abs(u - c) <= 4 && fy >= 6 && fy <= 11) return Math.abs(u - c) === 4 || fy === 6 || fy === 11 ? POST : d === 0 ? (u % 2 ? 0 : POST) : 0x241a14;
    if (fy < 8 && y < mid) return (u % 4 === 3 ? BEAM : pick(BOARD, hash(u >> 2, f)));
    return PLASTER_WHITE;
  });
  // the waist's pent roof all round
  const tiles = kawara(idx);
  for (let z = z0 - 6; z < z1 + 6; z++)
    for (let x = x0 - 6; x < x1 + 6; x++) {
      const d = Math.min(x - x0, x1 - 1 - x, z - z0, z1 - 1 - z);
      if (d >= 0) continue;
      const y = mid + 1 - Math.floor((-d - 1) / 2);
      grid.set(x, y, z, d === -6 ? tiles[2] : ((x + z) >> 1) % 2 ? tiles[0] : tiles[1]);
      grid.set(x, y - 1, z, tiles[2]);
    }
  jroof((x, y, z, c) => grid.set(x, y, z, c), {
    x0, x1, z0, z1, wallTop, rise: y1 + 3 - wallTop, tiles, form: 'irimoya', eave: 7, alongX: true,
    gable: (a, y) => (a < 1 || (y - wallTop) % 6 === 5 ? POST : PLASTER_WHITE),
  });
  return m;
}

/** the capital's bell tower: a tall stone shaft with pilasters, clock faces, an open belfry, an azure spire */
function bellTower(p: Prop, hf: Heightfield, idx: number, toward: [number, number]): TownModel {
  const W = Math.round((p.max[0] - p.min[0]) / 0.125);
  const rise = Math.round(W * 1.1);
  const m = frame(p, hf, 4, 0);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  // the spire sits on the box's top: the box's top 20 % is the roof, the belfry below it
  const roofY = y1 - rise, belfryY = roofY - 44, clockY = belfryY - 22;
  const door = faceTo(p, toward);
  const c = W / 2;
  shell(m, 0, roofY, 5, (u, y, f, d) => {
    const pil = u < 6 || u >= W - 6;
    if (y >= belfryY && y < roofY - 4) {
      // the belfry: open arches between the corner piers, a balustrade at the floor
      if (pil) return stoneAt(u, y, idx + f, 4);
      const ay = y - belfryY;
      const archTop = 34 - Math.round(((u - c) * (u - c)) / (c * 1.2));
      if (ay < 5) return ay === 4 ? STONE_DARK : (u % 4 === 0 ? 0xd9d3c6 : 0);
      if (ay < archTop) return 0;
      return d < 2 ? stoneAt(u, y, idx + 7, 5) : 0;
    }
    if (y >= roofY - 4) return y === roofY - 4 ? STONE_DARK : y === roofY - 2 ? GOLD : SILVER;
    if (f === door && Math.abs(u - c) <= 6 && y >= y0 && y < y0 + 26) return Math.abs(u - c) === 6 || y === y0 + 25 ? STONE_DARK : d === 0 ? 0 : 0x5e3b22;
    if (pil) return (y >> 2) % 2 ? 0xc8c1b4 : 0xbdb6a9; // pale pilasters
    if ((y - y0) % 32 === 0 && y > y0) return STONE_DARK;
    if (Math.abs(u - c) <= 1 && (y - y0) % 32 >= 12 && (y - y0) % 32 < 22 && y > y0 + 30 && y < clockY - 14) return d === 0 ? 0 : 0x2f4150;
    return stoneAt(u, y, idx * 5 + f, 6);
  });
  // clock faces on the four sides, just out of the wall
  const R = Math.min(13, Math.floor(W / 2) - 8);
  for (const face of ['n', 's', 'w', 'e'] as Face[]) {
    const f = front(m, face);
    const fc = Math.floor(f.L / 2);
    for (let a = -R - 1; a <= R + 1; a++)
      for (let b = -R - 1; b <= R + 1; b++) {
        const d = Math.hypot(a, b);
        if (d > R + 1.2) continue;
        let col = d > R - 0.5 ? GOLD : CLOCK;
        if (d <= R - 0.5 && d > R - 2.5 && Math.abs(Math.atan2(b, a) / (Math.PI / 6) - Math.round(Math.atan2(b, a) / (Math.PI / 6))) < 0.12) col = INK; // hour marks
        if ((a === 0 && b >= 0 && b < R - 3) || (b === 0 && a >= 0 && a < R - 6)) col = INK; // the hands at three
        f.set(fc + a, clockY + b, -1, col);
      }
  }
  // the bell under the belfry's roof: a yoke, the bronze bell, a clapper
  const bx = Math.round((x0 + x1 - 1) / 2), bz = Math.round((z0 + z1 - 1) / 2);
  for (let x = x0 + 5; x < x1 - 5; x++) for (let y = roofY - 8; y < roofY - 5; y++) grid.set(x, y, bz, WOOD_DARK);
  const bh = 22;
  for (let y = 0; y < bh; y++) {
    const t = y / bh;
    const r = 3 + Math.round(t * t * 8);
    for (let z = -r; z <= r; z++)
      for (let x = -r; x <= r; x++) {
        const d = Math.hypot(x, z);
        if (d > r + 0.3 || (d < r - 1.5 && y > 3)) continue;
        grid.set(bx + x, roofY - 9 - y, bz + z, y === bh - 2 ? GOLD : pick(BRONZE, (y * 0.21 + d * 0.07) % 1));
      }
  }
  for (let y = roofY - 9 - bh + 3; y < roofY - 12; y++) grid.set(bx, y, bz, 0x3f3d3c);
  // the floor of the belfry and the spire
  for (let z = z0 + 4; z < z1 - 4; z++) for (let x = x0 + 4; x < x1 - 4; x++) grid.set(x, belfryY, z, STONE_DARK);
  pyramid(m, roofY, 4, rise - 10, KAWARA, 10);
  // small corner pinnacles
  for (const [px, pz] of [[x0, z0], [x1 - 3, z0], [x0, z1 - 3], [x1 - 3, z1 - 3]])
    for (let y = roofY; y < roofY + 12; y++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (y < roofY + 9 || (a === 1 && b === 1)) grid.set(px + a, y, pz + b, y >= roofY + 9 ? GOLD : SILVER);
  return m;
}

/** a ruined tower: stone, its top broken off unevenly, gaps, moss, rubble at the foot */
function ruinTower(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 8, 0);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const H = y1 - y0;
  shell(m, 0, y1, 4, (u, y, f, d) => {
    // the broken top: each 4-grain column stops at its own height (lower on one side)
    const lean = f === 0 ? 0.55 : f === 2 ? 0.7 : 1;
    const top = y0 + Math.round(H * (0.45 + 0.55 * lean * (0.6 + 0.4 * hash(idx * 7 + f, u >> 2))));
    if (y > top) return 0;
    if (Math.abs(u - (x1 - x0) / 2) <= 2 && (y - y0) % 28 >= 10 && (y - y0) % 28 < 18 && y > y0 + 20) return d === 0 ? 0 : d < 3 ? 0 : 0x2a2622; // empty slits
    return stoneAt(u, y, idx * 5 + f, 6);
  });
  ruinate(m, idx, 0.06, y0 + 10);
  // rubble round the foot
  for (let k = 0; k < 60; k++) {
    const a = hash(idx, k) * Math.PI * 2, r = (x1 - x0) / 2 + 1 + hash(k, idx) * 7;
    const x = Math.round((x0 + x1) / 2 + Math.cos(a) * r), z = Math.round((z0 + z1) / 2 + Math.sin(a) * r);
    const s = 1 + Math.floor(hash(k, 3) * 3);
    let gy = 0;
    while (gy < grid.sy && grid.get(x, gy, z)) gy++;
    for (let yy = 0; yy < s; yy++) for (let dx = 0; dx < s; dx++) for (let dz = 0; dz < s; dz++) if (yy + gy < y0 + 4) grid.set(x + dx, y0 - 2 + yy, z + dz, hash(dx + k, dz) < 0.3 ? pick(MOSS, hash(k, dz)) : stoneAt(dx, yy, k, 3));
  }
  return m;
}

// ---------------------------------------------------------------- gates, walls, boards

function gateLook(p: Prop, hf: Heightfield, idx: number): TownModel | null {
  const lk = p.look;
  const pal: Record<string, Record<number, number>> = {
    sumine: { [JADE]: TIMBER, [JADE_DARK]: WOOD_DARK, [GOLD]: BRONZE[1] },
    sorei: { [JADE]: AZURE[0], [JADE_DARK]: AZURE[2], [GOLD]: SILVER },
    hoshimi: { [JADE]: VIOLET[0], [JADE_DARK]: VIOLET[1] },
    practice: { [JADE]: VERMILION[0], [JADE_DARK]: VERMILION[1], [CREAM]: STEEL },
    trial: { [JADE]: VIOLET[1], [JADE_DARK]: 0x2c2440, [GOLD]: VIOLET_GLOW, [CREAM]: VIOLET_GLOW },
    ruins: {},
  };
  if (!lk || !(lk in pal)) return null;
  if (lk === 'sumine') return yaguraGate(p, hf, idx);
  const m = gatePart(p, hf, idx);
  recolour(m, pal[lk]);
  const g = m.grid;
  if (lk === 'practice') {
    // lacquered wood instead of stone: every stone grain vermilion, the bands black
    for (let i = 0; i < g.data.length; i++) {
      const c = g.data[i];
      if (!c || c === STEEL || c === VERMILION[0] || c === VERMILION[1]) continue;
      g.data[i] = c === STONE_DARK ? 0x2a2420 : c === GOLD ? 0x2a2420 : VERMILION[hash(i, 5) < 0.85 ? 0 : 1];
    }
  } else if (lk === 'trial') {
    // dark stone with glowing runes every few courses
    for (let i = 0; i < g.data.length; i++) {
      const c = g.data[i];
      if (!c || c === VIOLET_GLOW || c === VIOLET[1] || c === 0x2c2440) continue;
      g.data[i] = hash(i, 9) < 0.03 ? VIOLET_GLOW : c === STONE_DARK ? 0x2b2a33 : pick([0x45434f, 0x3d3b46, 0x4c4a56], hash(i, 2));
    }
  } else if (lk === 'ruins') {
    recolour(m, { [JADE]: 0x6f7a5a, [JADE_DARK]: 0x55603f, [GOLD]: 0x8b8475 });
    ruinate(m, idx, 0.12);
  }
  return m;
}

/** the capital's gatehouse (櫓門): the piers as stone-based walls of plaster and dark boards; the lintel as the
 * gatehouse's upper floor (plaster, slit windows) under a hip-and-gable kawara roof */
function yaguraGate(p: Prop, hf: Heightfield, idx: number): TownModel {
  const w = p.max[0] - p.min[0], d = p.max[2] - p.min[2];
  const lintel = Math.max(w, d) > 8;
  if (!lintel) {
    const m = frame(p, hf, 1, 0);
    const { y0, y1 } = m;
    const base = y0 + Math.round((y1 - y0) * 0.35);
    shell(m, 0, y1, 40, (u, y, _f, dd) => {
      if (dd > 3) return 0;
      if (y < base) return stoneAt(u, y, idx * 3, 6);
      if (y >= y1 - 2 || u < 2) return POST;
      if (y < base + 10) return u % 4 === 3 ? BEAM : pick(BOARD, hash(u >> 2, idx));
      return PLASTER_WHITE;
    });
    return m;
  }
  const m = frame(p, hf, 8, 30);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  for (let y = y0; y < y1; y++)
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        const dx = Math.min(x - x0, x1 - 1 - x), dz = Math.min(z - z0, z1 - 1 - z);
        const u = d > w ? z - z0 : x - x0;
        const fy = y - y0;
        let c: number = PLASTER_WHITE;
        if (fy < 2 || y >= y1 - 2) c = BEAM;
        else if (Math.min(dx, dz) < 1 && (u % 24 >= 9 && u % 24 <= 15) && fy >= 6 && fy <= 11) c = u % 2 ? 0 : POST;
        else if (Math.min(dx, dz) < 1 && u % 24 < 2) c = POST;
        grid.set(x, y, z, c);
      }
  jroof((x, y, z, c) => grid.set(x, y, z, c), {
    x0, x1, z0, z1, wallTop: y1, rise: 26, tiles: kawara(idx + 1), form: 'irimoya', eave: 8, alongX: w >= d,
    gable: (a, y) => (a < 1 || (y - y1) % 6 === 5 ? POST : PLASTER_WHITE),
  });
  return m;
}

/** the capital's wall (a coursed stone base, white plaster, a timber rail, a kawara cap) and the neribei garden wall
 * (a low stone footing, plaster, the cap) */
function wallLook(p: Prop, hf: Heightfield, idx: number): TownModel | null {
  if (p.look === 'ishigaki') return ishigaki(p, hf, idx);
  if (p.look !== 'sumine' && p.look !== 'neribei') return null;
  const m = parapet(p, hf, idx);
  const { grid, y0, y1 } = m;
  const plasterFrom = p.look === 'sumine' ? Math.max(y0 + 4, Math.round(y1 - (y1 - y0) * 0.45)) : y0 + 3;
  for (let y = plasterFrom; y < y1; y++)
    for (let z = 0; z < grid.sz; z++)
      for (let x = 0; x < grid.sx; x++) {
        if (!grid.get(x, y, z)) continue;
        grid.set(x, y, z, y >= y1 - 2 ? KAWARA[(x + z) % 3 === 0 ? 2 : y === y1 - 1 ? 0 : 1] : y === y1 - 3 ? TIMBER : PLASTER_WHITE);
      }
  return m;
}

/** a castle keep's stone base (天守台): coursed stone battered inward toward the top, a dark capping course */
function ishigaki(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 0, 0);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const H = y1 - y0;
  for (let y = 0; y < y1; y++) {
    const inset = Math.max(0, Math.floor(((y - y0) * 8) / Math.max(1, H)));
    for (let z = z0 + inset; z < z1 - inset; z++)
      for (let x = x0 + inset; x < x1 - inset; x++) {
        const d = Math.min(x - x0, x1 - 1 - x, z - z0, z1 - 1 - z) - inset;
        if (d > 4 && y < y1 - 1) continue;
        grid.set(x, y, z, y >= y1 - 1 ? STONE_DARK : stoneAt(x + z, y, idx * 11, 7));
      }
  }
  return m;
}

/** the 戦況図: the board's panel painted as a map (land, a river, the nations' markers) on both faces */
function warBoard(p: Prop, hf: Heightfield, _idx: number): TownModel {
  const m = board(p, hf);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const alongX = x1 - x0 >= z1 - z0;
  const L = alongX ? x1 - x0 : z1 - z0, T = alongX ? z1 - z0 : x1 - x0;
  const mid = Math.floor(T / 2);
  const pa = y0 + 7, pb = y1 - 5;
  const set = (a: number, y: number, b: number, c: number) => (alongX ? grid.set(x0 + a, y, z0 + b, c) : grid.set(x0 + b, y, z0 + a, c));
  const markers: [number, number, number][] = [[0.15, 0.6, AZURE[0]], [0.3, 0.3, AZURE[0]], [0.55, 0.5, 0xc8453a], [0.75, 0.25, 0xc8453a], [0.8, 0.7, JADE], [0.45, 0.8, JADE]];
  for (let y = pa + 1; y < pb - 1; y++)
    for (let a = 4; a < L - 4; a++) {
      const s = (a - 4) / (L - 8), t = (y - pa - 1) / (pb - pa - 2);
      const river = Math.abs(t - (0.5 + 0.25 * Math.sin(s * 7))) < 0.05;
      const hill = Math.sin(s * 11 + 1) * Math.sin(t * 9) > 0.55;
      let col = river ? 0x5d9fd0 : hill ? 0x9c8a62 : (Math.floor(s * 6) + Math.floor(t * 4)) % 2 ? 0xb9c98a : 0xa9bd7a;
      for (const [ms, mt, mc] of markers) if (Math.abs(s - ms) * (L - 8) < 1.6 && Math.abs(t - mt) * (pb - pa) < 1.6) col = mc;
      for (const b of [mid - 1, mid + 1]) set(a, y, b, col);
    }
  return m;
}

/** the model of a prop's look, or null (an unknown look: the kind's own model draws it) */
export function lookModel(p: Prop, hf: Heightfield, idx: number, face: Face, toward: [number, number]): TownModel | null {
  switch (p.kind) {
    case 'house':
      return houseLook(p, hf, idx, face);
    case 'tower':
      return towerLook(p, hf, idx, toward);
    case 'gate':
      return gateLook(p, hf, idx);
    case 'wall':
      return wallLook(p, hf, idx);
    case 'board':
      return p.look === 'warboard' ? warBoard(p, hf, idx) : null;
  }
  return null;
}
