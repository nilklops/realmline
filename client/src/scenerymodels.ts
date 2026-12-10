// Decorative "set dressing" models for the per-map biome themes: trees, rocks, ruins, huts and
// landmarks as fine voxel grids (0.125 m grains; the floating rock and the lighthouse 0.25 m).
// Plain procedural shapes, deterministic from kind / variant / look. Free of three.js (worker-safe,
// like voxcore.ts): the caller meshes `grid` (and `glow`) and instances them.
//
// Colour runs in horizontal bands (and vertical stripes on upright shapes) so the mesher's
// columns / rows / sideRuns merging keeps the triangle counts low.

import { VoxGrid } from './voxcore';

export type SceneryKind =
  | 'pine' | 'oak' | 'birch' | 'deadtree' | 'cypress' | 'olive' | 'blossom' | 'bush' | 'boulder' | 'hoodoo'
  | 'basalt' | 'icespire' | 'crystal' | 'menhir' | 'cairn' | 'cactus' | 'reeds' | 'log' | 'fence' | 'banner'
  | 'lantern' | 'hut' | 'stilthut' | 'shrine' | 'column' | 'ruinwall' | 'cinder' | 'floatrock' | 'lighthouse' | 'boat'
  // M11: low walk-through decor (at most ~0.5 m tall) for the battlefield floor
  | 'flowerbed' | 'rubble' | 'flagstones' | 'mushrooms' | 'litter'
  // P2b: the outskirts of the open world's towns and villages
  | 'crops' | 'hedge' | 'windmill' | 'waterwheel' | 'stall' | 'rack' | 'woodpile' | 'steamvent' | 'arch' | 'namepost'
  | 'guardtower' | 'shed' | 'roadlamp' | 'scarecrow' | 'fruittree'
  // W: the open world's landscape set pieces (groves, waysides, water, landmarks, ruins, gathering spots)
  | 'bamboo' | 'willow' | 'waystone' | 'shrinegate' | 'watchtower' | 'dock' | 'cavemouth' | 'waterfall' | 'stonebridge' | 'signpost'
  | 'pagoda' | 'ruinkeep' | 'orevein'
  // the town round: the capital's keep
  | 'castle';
export type SceneryLook = 'plain' | 'snow' | 'autumn' | 'charred' | 'desert' | 'dusk';

export const SCENERY_KINDS: readonly SceneryKind[] = [
  'pine', 'oak', 'birch', 'deadtree', 'cypress', 'olive', 'blossom', 'bush', 'boulder', 'hoodoo',
  'basalt', 'icespire', 'crystal', 'menhir', 'cairn', 'cactus', 'reeds', 'log', 'fence', 'banner',
  'lantern', 'hut', 'stilthut', 'shrine', 'column', 'ruinwall', 'cinder', 'floatrock', 'lighthouse', 'boat',
  'flowerbed', 'rubble', 'flagstones', 'mushrooms', 'litter',
  'crops', 'hedge', 'windmill', 'waterwheel', 'stall', 'rack', 'woodpile', 'steamvent', 'arch', 'namepost',
  'guardtower', 'shed', 'roadlamp', 'scarecrow', 'fruittree',
  'bamboo', 'willow', 'waystone', 'shrinegate', 'watchtower', 'dock', 'cavemouth', 'waterfall', 'stonebridge', 'signpost',
  'pagoda', 'ruinkeep', 'orevein',
  'castle',
];
/** P2b: the outskirts' kinds (the open world's towns and villages; the war maps don't use them) */
export const OUTSKIRTS_KINDS: readonly SceneryKind[] = SCENERY_KINDS.slice(SCENERY_KINDS.indexOf('crops'), SCENERY_KINDS.indexOf('fruittree') + 1);
/** W: the open world's landscape set pieces (groves, waysides, water, landmarks, ruins, gathering spots) */
export const LANDSCAPE_KINDS: readonly SceneryKind[] = SCENERY_KINDS.slice(SCENERY_KINDS.indexOf('bamboo'));
/** P2b: walk-through kinds (the generator's box sits at the ground: no collision) */
export const WALK_KINDS: ReadonlySet<SceneryKind> = new Set<SceneryKind>(['crops']);

/** M11: the walk-through decor kinds: low, drawn on walkable floor, never collision boxes */
export const DECOR_KINDS: ReadonlySet<SceneryKind> = new Set<SceneryKind>(['flowerbed', 'rubble', 'flagstones', 'mushrooms', 'litter']);

/** variants per kind (2..4; big landmarks like lighthouse may have 1) */
export const SCENERY_VARIANTS: Record<SceneryKind, number> = {
  pine: 3, oak: 3, birch: 3, deadtree: 3, cypress: 3, olive: 2, blossom: 3, bush: 3, boulder: 3, hoodoo: 3,
  basalt: 3, icespire: 3, crystal: 3, menhir: 3, cairn: 3, cactus: 3, reeds: 2, log: 3, fence: 2, banner: 4,
  lantern: 2, hut: 3, stilthut: 2, shrine: 2, column: 3, ruinwall: 3, cinder: 3, floatrock: 3, lighthouse: 1, boat: 2,
  flowerbed: 3, rubble: 3, flagstones: 3, mushrooms: 3, litter: 3,
  crops: 4, hedge: 4, windmill: 2, waterwheel: 2, stall: 3, rack: 3, woodpile: 2, steamvent: 2, arch: 4, namepost: 2,
  guardtower: 2, shed: 3, roadlamp: 2, scarecrow: 2, fruittree: 2,
  bamboo: 3, willow: 3, waystone: 2, shrinegate: 3, watchtower: 2, dock: 2, cavemouth: 3, waterfall: 3, stonebridge: 2, signpost: 2,
  pagoda: 2, ruinkeep: 2, orevein: 3,
  castle: 2,
};

export interface SceneryModel {
  /** lit voxels, 0xRRGGBB, 0 = empty */
  grid: VoxGrid;
  /** emissive voxels, same dims / frame as grid, never overlapping its filled cells */
  glow?: VoxGrid;
  /** metres per grain */
  grain: number;
  /** world offset (m) of grain (0,0,0) relative to the anchor (centre of the footprint at ground level) */
  origin: [number, number, number];
  /** radius (m) of the solid part at ground level */
  footprint: number;
  /** total height above the anchor (m) */
  height: number;
  /** 0 = rigid; 1 = tree crown sways */
  sway: number;
}

// ---------------------------------------------------------------- hashing and noise

function hi(a: number, b: number, c = 0, d = 0): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35) ^ Math.imul(d | 0, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
const pick = <T>(a: readonly T[], r: number): T => a[Math.min(a.length - 1, Math.max(0, Math.floor(r * a.length)))];
const frac = (v: number) => v - Math.floor(v);
const sm = (t: number) => t * t * (3 - 2 * t);
const TAU = Math.PI * 2;

/** smooth value noise in [0, 1) */
function vnoise(x: number, y: number, z: number, s: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = sm(x - ix), fy = sm(y - iy), fz = sm(z - iz);
  let v = 0;
  for (let d = 0; d < 8; d++) {
    const dx = d & 1, dy = (d >> 1) & 1, dz = d >> 2;
    v += hi(ix + dx, iy + dy, iz + dz, s) * (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
  }
  return v;
}

/** a colour from a list in horizontal bands `rows` grains high */
const band = (list: readonly number[], y: number, s: number, rows = 3) => pick(list, frac(Math.floor(y / rows) * 0.37 + s));

// ---------------------------------------------------------------- sparse builder

const KK = 2048, OO = 1024;
const key = (x: number, y: number, z: number) => ((x + OO) * KK + (y + OO)) * KK + (z + OO);

/** Grain-space builder: x, z centred on the anchor (grain 0 straddles it), y = 0 the first grain above ground. */
class Build {
  readonly m = new Map<number, number>();
  readonly gl = new Map<number, number>();
  rooted = false;
  set(x: number, y: number, z: number, c: number): void {
    const k = key(Math.round(x), Math.round(y), Math.round(z));
    if (!c) {
      this.m.delete(k);
      return;
    }
    this.m.set(k, c);
    this.gl.delete(k);
  }
  glow(x: number, y: number, z: number, c: number): void {
    const k = key(Math.round(x), Math.round(y), Math.round(z));
    this.gl.set(k, c);
    this.m.delete(k);
  }
  get(x: number, y: number, z: number): number {
    return this.m.get(key(x, y, z)) ?? 0;
  }
  any(x: number, y: number, z: number): boolean {
    const k = key(x, y, z);
    return this.m.has(k) || this.gl.has(k);
  }
  cells(map = this.m): [number, number, number, number][] {
    const out: [number, number, number, number][] = [];
    for (const [k, c] of map) {
      const z = (k % KK) - OO;
      const t = (k - (z + OO)) / KK;
      const y = (t % KK) - OO;
      const x = (t - (y + OO)) / KK - OO;
      out.push([x, y, z, c]);
    }
    return out;
  }
  /** extend everything standing on the ground down `d` grains (a foundation for slopes) */
  root(d: number): void {
    for (const [x, y, z, c] of this.cells()) if (y === 0) for (let k = 1; k <= d; k++) if (!this.any(x, -k, z)) this.set(x, -k, z, c);
    this.rooted = true;
  }
  /** recolour grains with nothing above (and y >= from) by col(x, y, z, c); 0 keeps it */
  tops(from: number, col: (x: number, y: number, z: number, c: number) => number): void {
    for (const [x, y, z, c] of this.cells()) {
      if (y < from || this.any(x, y + 1, z)) continue;
      const n = col(x, y, z, c);
      if (n) this.set(x, y, z, n);
    }
  }
}

/** a horizontal disc of radius r at height y */
function disc(b: Build, cx: number, cz: number, y: number, r: number, col: (x: number, z: number) => number): void {
  const ri = Math.ceil(r);
  for (let a = -ri; a <= ri; a++)
    for (let c = -ri; c <= ri; c++) if (a * a + c * c <= r * r + 0.3) b.set(Math.round(cx) + a, y, Math.round(cz) + c, col(Math.round(cx) + a, Math.round(cz) + c));
}

/** an ellipsoid, its surface optionally displaced by smooth noise (amp in units of radius) */
function ell(b: Build, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, col: (x: number, y: number, z: number) => number, amp = 0, ns = 0, nf = 4): void {
  const ex = Math.ceil(rx * (1 + amp)) + 1, ey = Math.ceil(ry * (1 + amp)) + 1, ez = Math.ceil(rz * (1 + amp)) + 1;
  for (let y = Math.floor(cy - ey); y <= Math.ceil(cy + ey); y++)
    for (let z = Math.floor(cz - ez); z <= Math.ceil(cz + ez); z++)
      for (let x = Math.floor(cx - ex); x <= Math.ceil(cx + ex); x++) {
        const dx = (x - cx) / rx, dy = (y - cy) / ry, dz = (z - cz) / rz;
        let lim = 1;
        if (amp) lim += amp * (vnoise(x / nf, y / nf, z / nf, ns) * 2 - 1);
        if (dx * dx + dy * dy + dz * dz <= lim * lim) {
          const c = col(x, y, z);
          if (c) b.set(x, y, z, c);
        }
      }
}

/** a thick line from a to c (radius r grains; 0 = one grain wide) */
function seg(b: Build, a: number[], c: number[], r: number, col: (t: number) => number): void {
  const len = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
  const n = Math.max(1, Math.ceil(len * 2));
  const ri = Math.ceil(r);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const px = Math.round(a[0] + (c[0] - a[0]) * t), py = Math.round(a[1] + (c[1] - a[1]) * t), pz = Math.round(a[2] + (c[2] - a[2]) * t);
    for (let dy = -ri; dy <= ri; dy++)
      for (let dz = -ri; dz <= ri; dz++)
        for (let dx = -ri; dx <= ri; dx++) if (dx * dx + dy * dy + dz * dz <= r * r + 0.3) b.set(px + dx, py + dy, pz + dz, col(t));
  }
}

/** a vertical round stem from y0 to y1 (exclusive): radius and centre offset per height */
function stem(b: Build, y0: number, y1: number, rad: (y: number) => number, col: (y: number) => number, off?: (y: number) => [number, number]): void {
  for (let y = y0; y < y1; y++) {
    const r = rad(y);
    const [ox, oz] = off ? off(y) : [0, 0];
    disc(b, ox, oz, y, r, () => col(y));
  }
}

/**
 * a shard / prism from `base` along `dir` (normalised inside): straight for the first part, then a
 * point; col(x, y, z, t, edge) with t along the axis (0..1) and edge = distance / radius there.
 */
function shard(b: Build, base: number[], dir: number[], len: number, r0: number, tip: number, col: (x: number, y: number, z: number, t: number, edge: number) => number, glow?: (x: number, y: number, z: number, t: number, edge: number) => number): void {
  const dl = Math.hypot(dir[0], dir[1], dir[2]);
  const d = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
  const e = [base[0] + d[0] * len, base[1] + d[1] * len, base[2] + d[2] * len];
  const lo = [0, 1, 2].map((i) => Math.floor(Math.min(base[i], e[i]) - r0 - 1));
  const up = [0, 1, 2].map((i) => Math.ceil(Math.max(base[i], e[i]) + r0 + 1));
  for (let y = lo[1]; y <= up[1]; y++)
    for (let z = lo[2]; z <= up[2]; z++)
      for (let x = lo[0]; x <= up[0]; x++) {
        const vx = x - base[0], vy = y - base[1], vz = z - base[2];
        const t = vx * d[0] + vy * d[1] + vz * d[2];
        if (t < -r0 || t > len) continue;
        const px = vx - t * d[0], py = vy - t * d[1], pz = vz - t * d[2];
        const dist = Math.hypot(px, py, pz);
        const tt = Math.max(0, t) / len;
        const rt = r0 * Math.min(1, (1 - tt) / tip) + 0.35;
        if (dist > rt) continue;
        const edge = dist / rt;
        if (glow) {
          const g = glow(x, y, z, tt, edge);
          if (g) {
            b.glow(x, y, z, g);
            continue;
          }
        }
        b.set(x, y, z, col(x, y, z, tt, edge));
      }
}

/**
 * a lumpy leaf crown: a main ellipsoid and n smaller lumps round it; col(x, y, z, lump).
 * spread: how far out the lumps sit (fraction of R).
 */
function crown(b: Build, cx: number, cy: number, cz: number, R: number, RY: number, n: number, seed: number, spread: number, col: (x: number, y: number, z: number, lump: number) => number, scale = 0.62, qx = 1): void {
  const lumps: [number, number, number, number][] = [[0, 0, 0, 1]];
  for (let k = 0; k < n; k++) {
    const a = hi(seed, k, 1) * TAU;
    lumps.push([Math.cos(a) * R * spread, (hi(seed, k, 2) - 0.4) * RY * 0.8, Math.sin(a) * R * spread, scale + hi(seed, k, 3) * 0.12]);
  }
  const ex = Math.ceil(R * (spread + 0.8)) + 1, ey = Math.ceil(RY * 1.5) + 1;
  for (let y = Math.floor(cy - ey); y <= cy + ey; y++)
    for (let z = Math.floor(cz - ex); z <= cz + ex; z++)
      for (let x = Math.floor(cx - ex); x <= cx + ex; x++) {
        const yq = Math.floor(y / 2) * 2 + 0.5; // leaves in 2-grain layers (side faces merge in pairs)
        for (let k = 0; k < lumps.length; k++) {
          const [lx, ly, lz, s] = lumps[k];
          // big crowns: leaves in 2x2 grain tufts across too (half the outline steps)
          const xq = qx > 1 ? Math.floor(x / 2) * 2 + 0.5 : x, zq = qx > 1 ? Math.floor(z / 2) * 2 + 0.5 : z;
          const dx = (xq - cx - lx) / (R * s), dy = (yq - cy - ly) / (RY * s), dz = (zq - cz - lz) / (R * s);
          if (dx * dx + dy * dy + dz * dz <= 1) {
            b.set(x, y, z, col(x, y, z, k));
            break;
          }
        }
      }
}

// ---------------------------------------------------------------- palettes per look

interface Pal {
  look: SceneryLook;
  leaf: number[] | null;
  leafDark: number;
  needle: number[] | null;
  needleDark: number;
  bark: number;
  barkDark: number;
  stone: number[];
  stoneDark: number;
  mortar: number;
  moss: number;
  wood: number[];
  woodDark: number;
  thatch: number[];
  shingle: number[];
  grass: number[];
  ivy: number[] | null;
  cloth: number; // 1 = full colour, < 1 darkened
}

function palette(look: SceneryLook): Pal {
  const p: Pal = {
    look,
    leaf: [0x4f7f3a, 0x5d8c41, 0x46733a, 0x6a9848],
    leafDark: 0x3a5f2e,
    needle: [0x2f5a3a, 0x356344, 0x2a5034],
    needleDark: 0x1f3d2a,
    bark: 0x5a4130,
    barkDark: 0x46321f,
    stone: [0x8e8b84, 0x9a968d, 0x837f78, 0xa39f95],
    stoneDark: 0x6c6862,
    mortar: 0x77736c,
    moss: 0x6b8a3a,
    wood: [0x8a6040, 0x7c5537, 0x936947],
    woodDark: 0x4e3523,
    thatch: [0xc9a85a, 0xbf9c4e, 0xd4b468],
    shingle: [0x6e4a36, 0x7d5640, 0x5e3e2e],
    grass: [0x5f9a44, 0x6aa64c, 0x578f3e],
    ivy: [0x3f6f2e, 0x4f7f36],
    cloth: 1,
  };
  if (look === 'snow') {
    p.leaf = [0x3f6a3a, 0x4a7444, 0x365e33];
    p.leafDark = 0x2c4a2b;
    p.stone = [0x8f949a, 0x9ea3a8, 0x80868c, 0xa8adb2];
    p.stoneDark = 0x6a7076;
    p.mortar = 0x777c82;
    p.ivy = null;
  } else if (look === 'autumn') {
    p.leaf = [0xd9822b, 0xe8a83a, 0xc4532a, 0xb83a26, 0xe6c04a];
    p.leafDark = 0x8a3a1e;
    p.needle = [0x3a5a34, 0x46633a, 0x34502f];
    p.moss = 0x8a7a3a;
    p.grass = [0x9a9a44, 0xa88f3e, 0x8f8a40];
    p.ivy = [0xa8321e, 0xc4522a];
  } else if (look === 'desert') {
    p.leaf = [0x8a8a4a, 0x9c9655, 0x7d7a44, 0xa9a066];
    p.leafDark = 0x66633a;
    p.needle = [0x4f6640, 0x5a6f48, 0x485e3c];
    p.bark = 0x8a7864;
    p.barkDark = 0x6e604e;
    p.stone = [0xc9b48a, 0xbfa77c, 0xd4c29a, 0xb59c72];
    p.stoneDark = 0x9c8662;
    p.mortar = 0xb8a47e;
    p.moss = 0xd8c79a;
    p.wood = [0xb59c7c, 0xa88f70, 0xc2aa88];
    p.woodDark = 0x7e6a54;
    p.thatch = [0xdcc489, 0xd2b97a, 0xe4d09a];
    p.shingle = [0xa08466, 0xb09474, 0x92785c];
    p.grass = [0xb8a56a, 0xa89a5e, 0xc4b277];
    p.ivy = null;
    p.cloth = 0.85;
  } else if (look === 'charred') {
    p.leaf = null;
    p.needle = null;
    p.bark = 0x1e1b1a;
    p.barkDark = 0x2b2725;
    p.stone = [0x4a4644, 0x3e3b39, 0x55504c, 0x45413e];
    p.stoneDark = 0x2f2c2a;
    p.mortar = 0x2e2b29;
    p.moss = 0x5a5653;
    p.wood = [0x3a322c, 0x2e2824, 0x433a33];
    p.woodDark = 0x1e1a17;
    p.thatch = [0x3a3430, 0x2e2a26, 0x45403a];
    p.shingle = [0x2a2522, 0x34302c, 0x221e1c];
    p.grass = [0x3a3a32, 0x44423a];
    p.ivy = null;
    p.cloth = 0.45;
  }
  return p;
}

const dim = (c: number, k: number) =>
  (Math.round(((c >> 16) & 255) * k) << 16) | (Math.round(((c >> 8) & 255) * k) << 8) | Math.round((c & 255) * k);

const SNOW = [0xeef3f6, 0xdfe7ee];
const EMBER = [0xff7a1f, 0xffb43a, 0xff5214];
const WARM = [0xffd27a, 0xffb84a];
const LAVA = [0xff6a1a, 0xffa53a];
const DOOR = [0x6a4428, 0x5e3b22];

/** stone in courses: blocks bw x 3 grains (offset rows, mortar lines) */
function course(p: Pal, u: number, y: number, seed: number, bw = 5): number {
  const row = Math.floor(y / 3);
  const uu = u + (((row % 2) + 2) % 2) * Math.floor(bw / 2);
  if (((y % 3) + 3) % 3 === 2 || ((uu % bw) + bw) % bw === 0) return p.mortar;
  return pick(p.stone, hi(Math.floor(uu / bw) + seed, row * 31 + seed));
}

// ---------------------------------------------------------------- kinds

interface Ctx {
  b: Build;
  v: number;
  p: Pal;
  /** deterministic random in [0, 1) from kind, variant and i */
  r: (i: number) => number;
  seed: number;
}

/** bare crooked branches (dead or charred trees) from the trunk between y0 and y1 */
function bareBranches(c: Ctx, n: number, y0: number, y1: number, len: number, col: number, off?: (y: number) => [number, number]): void {
  const { b, r } = c;
  for (let k = 0; k < n; k++) {
    const y = Math.round(y0 + (y1 - y0) * (n === 1 ? 0.5 : k / (n - 1)));
    const [ox, oz] = off ? off(y) : [0, 0];
    let a = r(100 + k) * TAU;
    let p = [ox, y, oz];
    const l = len * (0.7 + r(110 + k) * 0.5);
    for (let s = 0; s < 3; s++) {
      a += (r(120 + k * 3 + s) - 0.5) * 1.4;
      const sl = l / 3;
      const q = [p[0] + Math.cos(a) * sl, p[1] + sl * (0.5 + r(130 + k * 3 + s) * 0.8), p[2] + Math.sin(a) * sl];
      seg(b, p, q, s === 0 ? 1 : 0, () => col);
      // a twig off the middle segment
      if (s === 1) {
        const ta = a + (r(140 + k) > 0.5 ? 1 : -1) * 0.9;
        seg(b, q, [q[0] + Math.cos(ta) * sl * 0.6, q[1] + sl * 0.6, q[2] + Math.sin(ta) * sl * 0.6], 0, () => col);
      }
      p = q;
    }
  }
}

function pine(c: Ctx): void {
  const { b, p, v, r } = c;
  const H = [64, 76, 86][v];
  const n = v === 0 ? 3 : 4;
  const trunkTop = Math.round(H * (p.needle ? 0.8 : 0.9));
  stem(b, 0, trunkTop, (y) => (y < 4 ? 2.3 : y < trunkTop * 0.45 ? 1.6 : 1), () => p.bark);
  if (!p.needle) {
    for (let k = 0; k < 8; k++) {
      const y = Math.round(H * 0.25 + k * H * 0.08);
      const a = r(k) * TAU, len = Math.round((1 - k / 9) * H * 0.14) + 2;
      seg(b, [0, y, 0], [Math.cos(a) * len, y - 1 + len * 0.2, Math.sin(a) * len], 0, () => p.barkDark);
    }
    return;
  }
  const base0 = Math.round(H * 0.15);
  const span = (H - base0) / n;
  const tint = r(9);
  for (let k = 0; k < n; k++) {
    const yb = Math.round(base0 + k * span * 0.88);
    const top = k === n - 1 ? H : Math.round(yb + span * 1.5);
    const Rk = H * 0.21 * (1 - k * (0.8 / n));
    const ph = r(20 + k) * TAU;
    const ri = Math.ceil(Rk * 1.12) + 1;
    for (let y = yb; y < top; y++) {
      const t = (Math.floor((y - yb) / 3) * 3) / (top - yb); // skirts in 3-grain steps
      const rr = Rk * Math.pow(Math.max(0, 1 - t), 1.15) + 0.6;
      for (let z = -ri; z <= ri; z++)
        for (let x = -ri; x <= ri; x++) {
          const xq = Math.floor(x / 2) * 2 + 0.5, zq = Math.floor(z / 2) * 2 + 0.5; // 2x2 tufts: half the outline steps
          const d = Math.hypot(xq, zq);
          if (d > rr * 1.12) continue;
          if (d > rr * (1 + 0.1 * Math.sin(5 * Math.atan2(zq, xq) + ph))) continue;
          b.set(x, y, z, y - yb < 2 ? p.needleDark : band(p.needle, y - yb, k * 0.31 + tint, 3));
        }
    }
  }
}

/** a broadleaf tree (oak, blossom): trunk, a few limbs and a lumpy crown */
function broadleaf(c: Ctx, H: number, R: number, RY: number, lumps: number, trunkR: number, leaf: number[] | null, leafDark: number, spread = 0.55, qx = 1): { cy: number } {
  const { b, p, r } = c;
  const cy = H - RY - 1;
  const lean: [number, number] = [(r(1) - 0.5) * 3, (r(2) - 0.5) * 3];
  const off = (y: number): [number, number] => [lean[0] * Math.min(1, y / cy), lean[1] * Math.min(1, y / cy)];
  stem(b, 0, Math.round(cy), (y) => (y < 3 ? trunkR + 1 : y < cy * 0.5 ? trunkR : Math.max(1, trunkR - 1)), (y) => (y % 7 === 3 ? p.barkDark : p.bark), off);
  // limbs into the crown
  const top = off(cy);
  for (let k = 0; k < 3; k++) {
    const a = r(30 + k) * TAU;
    const y0 = Math.round(cy - RY * 0.6 + k * 2);
    seg(b, [off(y0)[0], y0, off(y0)[1]], [top[0] + Math.cos(a) * R * 0.5, cy + RY * 0.2, top[1] + Math.sin(a) * R * 0.5], 1, () => p.bark);
  }
  if (!leaf) {
    bareBranches(c, 4, cy - RY * 0.5, cy + RY * 0.3, R * 0.9, p.barkDark, off);
    return { cy };
  }
  const tint = r(5);
  crown(b, top[0], cy, top[1], R, RY, lumps, c.seed, spread, (_x, y, _z, k) => (y < cy - RY * 0.4 ? leafDark : band(leaf, y, k * 0.29 + tint, 4)), 0.62, qx);
  return { cy };
}

function oak(c: Ctx): void {
  const { v, p } = c;
  const H = [54, 62, 66][v];
  const R = Math.round(H * [0.38, 0.34, 0.31][v]), RY = Math.round(H * 0.26);
  broadleaf(c, H, R, RY, 6, 2.6, p.leaf, p.leafDark, 0.55, 2);
}

function blossom(c: Ctx): void {
  const { b, v, p, r } = c;
  const H = [34, 42, 48][v];
  const R = Math.round(H * 0.4), RY = Math.round(H * 0.28);
  const BLOOM = [0xf2b6c8, 0xeaa0b8, 0xf7d4de, 0xfbeef0];
  const leaf = p.look === 'charred' ? null : p.look === 'autumn' ? p.leaf : BLOOM;
  broadleaf(c, H, R, RY, 5, 1.6, leaf, p.look === 'autumn' ? p.leafDark : 0xc77f98, 0.5);
  b.root(6);
  if (leaf === BLOOM) {
    // petals on the ground round the trunk
    for (let k = 0; k < 14; k++) {
      const a = r(200 + k) * TAU, d = 3 + r(220 + k) * R;
      b.set(Math.cos(a) * d, 0, Math.sin(a) * d, k % 3 ? 0xf2b6c8 : 0xfbeef0);
    }
  }
}

function birch(c: Ctx): void {
  const { b, v, p, r } = c;
  const H = [58, 70, 80][v];
  const R = Math.round(H * 0.17), RY = Math.round(H * 0.3);
  const cy = H - RY - 1;
  const BARK = p.look === 'charred' ? [0x2a2725, 0x34302d] : p.look === 'desert' ? [0xe8dcc4, 0xddd0b6] : [0xeeeae0, 0xe4dfd2, 0xf4f1ea];
  const MARK = p.look === 'charred' ? 0x121110 : 0x3a3530;
  const lean = (r(3) - 0.5) * 4;
  const off = (y: number): [number, number] => [Math.round(lean * (y / H) * (y / H)), 0];
  for (let y = 0; y < H - 5; y++) {
    const w = y < 3 ? 1.6 : 1;
    const [ox] = off(y);
    const markRow = y % 6 === 2 || y % 11 === 7;
    const markSide = r(300 + y) * TAU;
    disc(b, ox, 0, y, w, (x, z) => (markRow && Math.cos(Math.atan2(z, x - ox) - markSide) > 0.2 ? MARK : pick(BARK, frac(Math.floor(y / 4) * 0.37))));
  }
  // thin branches into the crown
  for (let k = 0; k < 4; k++) {
    const a = r(10 + k) * TAU, len = 3 + Math.floor(r(20 + k) * 4);
    const ys = Math.round(cy - RY * 0.3 + k * 3);
    const [ox] = off(ys);
    seg(b, [ox, ys, 0], [ox + Math.cos(a) * len, ys + len * 0.7, Math.sin(a) * len], 0, () => BARK[0]);
  }
  if (!p.leaf) {
    bareBranches(c, 3, cy - RY * 0.3, cy + RY * 0.4, R * 1.2, BARK[1] ?? BARK[0]);
    return;
  }
  const LEAF = p.look === 'plain' || p.look === 'dusk' ? [0x9fc25a, 0xb3cf62, 0x8db450, 0xc6d870] : p.look === 'autumn' ? [0xe8c03a, 0xf0d050, 0xd9a52a] : p.leaf;
  const dark = p.look === 'plain' || p.look === 'dusk' ? 0x6f9442 : p.look === 'autumn' ? 0xb07a22 : p.leafDark;
  const [tx] = off(cy);
  const tint = r(5);
  crown(b, tx, cy, 0, R, RY, 4, c.seed, 0.5, (_x, y, _z, k) => (y < cy - RY * 0.45 ? dark : band(LEAF, y, k * 0.23 + tint, 4)), 0.65);
}

function deadtree(c: Ctx): void {
  const { b, v, p, r } = c;
  const H = [36, 46, 54][v];
  const col = p.look === 'charred' ? p.bark : p.look === 'desert' ? 0x9a8c78 : 0x6e6256;
  const dark = p.look === 'charred' ? p.barkDark : p.look === 'desert' ? 0x857864 : 0x5a5047;
  const ph = r(1) * TAU, amp = 1.5 + r(2) * 2;
  const top = Math.round(H * 0.72);
  const off = (y: number): [number, number] => [Math.sin(y * 0.09 + ph) * amp, Math.cos(y * 0.07 + ph * 1.3) * amp * 0.8];
  stem(b, 0, top, (y) => (y < 3 ? 2.6 : y < top * 0.4 ? 1.8 : y < top * 0.8 ? 1.2 : 0.6), (y) => (y % 9 < 2 ? dark : col), off);
  const n = 3 + (v % 3);
  bareBranches(c, n, H * 0.35, top - 2, H * 0.4, dark, off);
  // a snapped top stub
  const [tx, tz] = off(top);
  seg(b, [tx, top, tz], [tx + (r(7) - 0.5) * 4, H - 1, tz + (r(8) - 0.5) * 4], 0, () => col);
}

function cypress(c: Ctx): void {
  const { b, v, p, r } = c;
  const H = [52, 62, 72][v];
  const Rm = H * 0.1;
  stem(b, 0, Math.round(H * 0.3), (y) => (y < 3 ? 2 : 1.2), () => p.bark);
  if (!p.needle) {
    stem(b, 0, Math.round(H * 0.85), () => 1, () => p.bark);
    bareBranches(c, 5, H * 0.2, H * 0.75, Rm * 1.6, p.barkDark);
    return;
  }
  const y0 = Math.round(H * 0.06);
  const ph = r(4) * TAU;
  const tint = r(5);
  const col = p.look === 'autumn' ? [0x3e5a34, 0x46653a, 0x37512f] : p.needle;
  for (let y = y0; y < H; y++) {
    const t = (y - y0) / (H - y0);
    const rr = Rm * Math.pow(1 - t, 0.85) * Math.min(1, 0.45 + t / 0.22) + 0.5;
    const ri = Math.ceil(rr * 1.15) + 1;
    const sway = Math.sin(t * 3 + ph) * 0.8; // a gentle flame wiggle
    for (let z = -ri; z <= ri; z++)
      for (let x = -ri; x <= ri; x++) {
        const d = Math.hypot(x - sway, z);
        if (d > rr * (1 + 0.12 * Math.sin(4 * Math.atan2(z, x - sway) + y * 0.15 + ph))) continue;
        b.set(x, y, z, band(col, y, tint, 4));
      }
  }
}

function olive(c: Ctx): void {
  const { b, v, p, r } = c;
  const H = [26, 32][v];
  const R = Math.round(H * 0.62), RY = Math.round(H * 0.2);
  const cy = H - RY - 1;
  const bark = p.look === 'charred' ? p.bark : 0x6a5a48;
  // two twisting stems
  for (let k = 0; k < 2; k++) {
    const s = k ? 1 : -1;
    const a = r(10 + k) * TAU;
    seg(b, [s * 2, 0, 0], [s * 1 + Math.cos(a) * 3, cy * 0.5, Math.sin(a) * 3], 1.6, () => bark);
    seg(b, [s * 1 + Math.cos(a) * 3, cy * 0.5, Math.sin(a) * 3], [s * 5 * Math.cos(a + 1), cy + 1, s * 5 * Math.sin(a + 1)], 1, () => bark);
  }
  stem(b, 0, 3, () => 3.3, () => bark);
  if (!p.leaf) {
    bareBranches(c, 4, cy - 2, cy + 2, R * 0.7, p.barkDark);
    return;
  }
  const LEAF = p.look === 'plain' || p.look === 'dusk' || p.look === 'snow' ? [0x8a9a78, 0x9aa88a, 0x7b8c6a] : p.leaf;
  const dark = p.look === 'plain' || p.look === 'dusk' || p.look === 'snow' ? 0x5f6e52 : p.leafDark;
  const tint = r(6);
  crown(b, 0, cy, 0, R, RY, 6, c.seed, 0.55, (_x, y, _z, k) => (y < cy - RY * 0.3 ? dark : band(LEAF, y, k * 0.31 + tint, 2)), 0.55);
}

function bush(c: Ctx): void {
  const { b, v, p, r } = c;
  const H = [9, 12, 14][v];
  const R = [6, 7, 5][v], RY = Math.round(H / 2);
  const LEAF = p.look === 'desert' ? [0x8a8a4a, 0x9c9655, 0x7d7a44] : p.look === 'autumn' ? [0xa8502a, 0xb8602e, 0x96442a] : p.leaf;
  const dark = p.look === 'desert' ? 0x66633a : p.look === 'autumn' ? 0x7a3420 : p.leafDark;
  if (!LEAF) {
    // a charred tangle of twigs
    for (let k = 0; k < 7; k++) {
      const a = r(k) * TAU;
      seg(b, [0, 0, 0], [Math.cos(a) * R * 0.8, H * (0.6 + r(10 + k) * 0.4), Math.sin(a) * R * 0.8], 0, () => p.bark);
    }
    stem(b, 0, 2, () => 1.5, () => p.bark);
    return;
  }
  const tint = r(5);
  crown(b, 0, RY - 1, 0, R, RY, 4, c.seed, 0.45, (_x, y, _z, k) => (y < 2 ? dark : band(LEAF, y, k * 0.27 + tint, 2)), 0.6);
  stem(b, 0, 2, () => 1.5, () => p.bark);
}

function boulder(c: Ctx): void {
  const { b, v, p, r } = c;
  const lumps: [number, number, number, number, number, number][] =
    v === 0 ? [[0, 0, 0, 12, 10, 10], [8, 0, 4, 7, 6, 6]] : v === 1 ? [[0, 0, 0, 8, 7, 7], [-7, 0, 3, 5, 4, 5], [4, 0, -6, 5, 3.5, 4]] : [[0, 0, 0, 6, 5, 5.5]];
  for (let k = 0; k < lumps.length; k++) {
    const [x, , z, rx, ry, rz] = lumps[k];
    const cy = ry * 0.6;
    ell(b, x, cy, z, rx, ry, rz, (_x, y) => band(p.stone, y, r(k) + k * 0.33, 2), 0.25, c.seed + k, 4);
  }
  // a moss / lichen patch on top
  b.tops(3, (x, y, z) => (vnoise(x / 5, y / 5, z / 5, c.seed + 9) > 0.55 ? p.moss : 0));
}

function hoodoo(c: Ctx): void {
  const { b, v, p, r } = c;
  const H = [40, 56, 70][v];
  const r0 = 6 + v;
  const STRATA = p.look === 'charred' ? [0x4a2a22, 0x3a2420, 0x55332a] : p.look === 'snow' ? [0xa0563a, 0xb5704a, 0xc9a080, 0x8e4a32] : [0xb5532f, 0xc96a3a, 0xd98a4a, 0xe8c9a0, 0xa8462a, 0xd4a070];
  const CAP = p.look === 'charred' ? [0x2a2522, 0x34302c] : [0x6e5a4a, 0x7d6a58];
  // strata: bands 2..5 grains thick
  const bandAt: number[] = [];
  for (let y = -10, k = 0; y < H + 2; k++) {
    const t = 2 + Math.floor(r(500 + k) * 4);
    const col = pick(STRATA, r(600 + k));
    for (let i = 0; i < t; i++) bandAt[y + 10 + i] = col;
    y += t;
  }
  const capH = 5;
  const pillar = (ox: number, oz: number, h: number, rb: number, s: number) => {
    for (let y = 0; y < h; y++) {
      const t = y / h;
      const rr = rb * (1 - 0.35 * Math.sin(Math.PI * Math.min(1, t * 1.1)) ** 2 - 0.25 * t) + (y < 3 ? 1.5 : 0);
      const ri = Math.ceil(rr * 1.2) + 1;
      for (let z = -ri; z <= ri; z++)
        for (let x = -ri; x <= ri; x++) {
          const d = Math.hypot(x, z);
          if (d > rr * (1 + 0.15 * (vnoise(x / 4, y / 6, z / 4, s) - 0.5))) continue;
          b.set(ox + x, y, oz + z, bandAt[y + 10]);
        }
    }
    // the caprock, wider than the neck
    ell(b, ox, h + 1, oz, rb * 0.95, capH / 2 + 0.5, rb * 0.85, (_x, y) => band(CAP, y, 0.1, 2), 0.2, s + 1, 3);
  };
  pillar(0, 0, H - capH, r0, c.seed);
  if (v === 2) pillar(r0 + 6, 3, Math.round(H * 0.5), r0 * 0.7, c.seed + 5);
}

function basalt(c: Ctx): void {
  const { b, v, p, r } = c;
  const COLS = p.look === 'desert' ? [0x4a4540, 0x524c46, 0x433f3a] : [0x2f3033, 0x36373a, 0x3d3e42, 0x2a2b2e];
  const TOP = p.look === 'desert' ? 0x6a625a : 0x4a4b4f;
  const rh = 3.6, sp = 7;
  const reach = [9, 14, 18][v];
  const maxH = [32, 44, 50][v];
  let k = 0;
  for (let j = -3; j <= 3; j++)
    for (let i = -3; i <= 3; i++) {
      const cx = i * sp + j * sp * 0.5, cz = j * sp * 0.866;
      const d = Math.hypot(cx, cz);
      if (d > reach) continue;
      k++;
      if (r(700 + k) < 0.15 && d > 0) continue; // a gap in the cluster
      const h = Math.max(10, Math.round(maxH * (1 - (d / (reach + 6)) * 0.8) * (0.6 + r(800 + k) * 0.4)));
      const col = pick(COLS, r(900 + k));
      for (let z = Math.floor(cz - rh - 1); z <= cz + rh + 1; z++)
        for (let x = Math.floor(cx - rh - 1); x <= cx + rh + 1; x++) {
          const ax = Math.abs(x - cx), az = Math.abs(z - cz);
          if (Math.max(az, az * 0.5 + ax * 0.866) > rh) continue; // a hexagon
          for (let y = 0; y < h; y++) b.set(x, y, z, y === h - 1 ? TOP : col);
        }
    }
}

function icespire(c: Ctx): void {
  const { b, v, r } = c;
  const ICE = [0xd8f0f7, 0xbfe6f2, 0x9fd4ea, 0xeef8fb, 0x86c3e0];
  const n = [4, 5, 6][v];
  const H = [28, 42, 56][v];
  for (let k = 0; k < n; k++) {
    const main = k === 0;
    const a = r(10 + k) * TAU;
    const tilt = main ? 0.08 : 0.25 + r(20 + k) * 0.35;
    const L = main ? H : H * (0.35 + r(30 + k) * 0.45);
    const base = main ? [0, -3, 0] : [Math.cos(a) * 5, -3, Math.sin(a) * 5];
    const r0 = main ? 5 : 2.5 + r(40 + k) * 2;
    const s = r(50 + k);
    shard(b, base, [Math.cos(a) * tilt, 1, Math.sin(a) * tilt], L + 3, r0, 0.45, (_x, y, _z, _t, edge) => (edge > 0.8 ? band(ICE, y, s, 3) : band(ICE, y, s + 0.5, 3)));
  }
}

function crystal(c: Ctx): void {
  const { b, v, p, r } = c;
  const VIOLET = [0x8e5fd0, 0xa87ae0, 0x7446b8], TEAL = [0x2fb3a8, 0x4fd0c0, 0x23877f];
  const GV = [0xd9b8ff, 0xc89cff], GT = [0x9ffff0, 0x7af2e2];
  ell(b, 0, 0, 0, 6, 3, 5, (_x, y) => band(p.stone, y, 0.2, 2), 0.2, c.seed, 3);
  const n = 3 + v + (v === 2 ? 1 : 0);
  for (let k = 0; k < n; k++) {
    const teal = v === 1 || (v === 2 && k % 2 === 1);
    const col = teal ? TEAL : VIOLET, gc = teal ? GT : GV;
    const main = k === 0;
    const a = r(10 + k) * TAU;
    const tilt = main ? 0.15 : 0.35 + r(20 + k) * 0.5;
    const L = main ? 18 : 8 + r(30 + k) * 8;
    const base = main ? [0, 1, 0] : [Math.cos(a) * 2.5, 1, Math.sin(a) * 2.5];
    const r0 = main ? 2.6 : 1.6 + r(40 + k);
    const s = r(50 + k);
    shard(b, base, [Math.cos(a) * tilt, 1, Math.sin(a) * tilt], L, r0, 0.35, (_x, y) => band(col, y, s, 3), (_x, y, _z, t, edge) => (edge < 0.45 || t > 0.82 ? band(gc, y, s, 4) : 0));
  }
}

function menhir(c: Ctx): void {
  const { b, v, p, r } = c;
  const LICHEN = p.look === 'desert' ? 0xb8a070 : p.look === 'charred' ? 0x5a5653 : [0xa8aa62, 0xc2b85a][v % 2];
  const stone = (ox: number, H: number, rx: number, rz: number, lean: number, s: number) => {
    for (let y = 0; y < H; y++) {
      const t = y / H;
      const cap = t > 0.8 ? Math.sqrt(Math.max(0, 1 - ((t - 0.8) / 0.2) ** 2)) : 1;
      const ax = rx * (1 - 0.25 * t) * cap + (y < 2 ? 1 : 0), az = rz * (1 - 0.15 * t) * Math.max(cap, 0.5);
      const cx = ox + lean * y;
      for (let z = -Math.ceil(az) - 1; z <= az + 1; z++)
        for (let x = Math.floor(cx - ax) - 1; x <= cx + ax + 1; x++) {
          const dx = (x - cx) / Math.max(0.6, ax), dz = z / Math.max(0.6, az);
          if (dx * dx + dz * dz > 1 + 0.25 * (vnoise(x / 3, y / 4, z / 3, s) - 0.5)) continue;
          const lich = vnoise(x / 2.5, y / 3, z / 2.5, s + 7) > 0.68;
          b.set(x, y, z, lich ? LICHEN : band(p.stone, y, s * 0.01, 3));
        }
    }
  };
  if (v < 2) {
    stone(0, v ? 34 : 24, v ? 5 : 4, 3, (r(1) - 0.5) * 0.2, c.seed);
    return;
  }
  // a trilithon: two uprights and a lintel
  stone(-9, 28, 3.5, 3, 0.02, c.seed);
  stone(9, 27, 3.5, 3, -0.03, c.seed + 3);
  for (let y = 28; y < 32; y++)
    for (let z = -3; z <= 3; z++)
      for (let x = -14; x <= 14; x++) {
        if ((Math.abs(x) === 14 || Math.abs(z) === 3) && (y === 31 || y === 28)) continue; // rounded edges
        if (Math.abs(x) === 14 && Math.abs(z) === 3) continue;
        b.set(x, y, z, vnoise(x / 2.5, y / 3, z / 2.5, c.seed + 11) > 0.7 ? LICHEN : band(p.stone, y, 0.4, 2));
      }
  // fill under the lintel down to the uprights' tops
  for (const ox of [-9, 9]) for (let y = 25; y < 28; y++) disc(b, ox + (ox < 0 ? 0.5 : -0.8), 0, y, 2.5, () => pick(p.stone, 0.3));
}

function cairn(c: Ctx): void {
  const { b, v, p, r } = c;
  const n = [4, 5, 6][v];
  let y = -1; // the bottom stone sits sunk in the ground
  for (let k = 0; k < n; k++) {
    const rr = Math.max(1.6, 6 - k * (4.2 / n) + (r(k) - 0.5));
    const th = 1 + (r(10 + k) > 0.6 ? 0.6 : 0.3);
    const ox = k ? (r(20 + k) - 0.5) * 1.5 : 0, oz = k ? (r(30 + k) - 0.5) * 1.5 : 0;
    const col = pick(p.stone, r(40 + k));
    ell(b, ox, y + th, oz, rr, th, rr * (0.8 + r(50 + k) * 0.25), () => col);
    y += 2;
  }
}

function cactus(c: Ctx): void {
  const { b, v, p, r } = c;
  const G = p.look === 'charred' ? 0x2e2a24 : p.look === 'autumn' ? 0x5f8a44 : 0x4f8a4a;
  const RIB = p.look === 'charred' ? 0x3a352e : 0x7fae6a;
  const ribbed = (x: number, z: number) => (Math.floor(((Math.atan2(z, x) + Math.PI) / TAU) * 10 + 0.5) % 2 ? RIB : G);
  if (v === 2) {
    // a barrel cactus with a flower
    ell(b, 0, 3, 0, 4.5, 4.5, 4.5, (x, _y, z) => ribbed(x, z));
    if (p.look !== 'charred') {
      for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) b.set(x, 8, z, 0xe85a8a);
      b.set(0, 8, 0, 0xf0c64a);
      b.set(0, 9, 0, 0xe85a8a);
    }
    return;
  }
  const H = v ? 30 : 22;
  const col = (y: number, ox: number, oz: number, h: number, r0: number) => {
    for (let yy = y; yy < y + h; yy++) {
      const top = y + h - yy;
      const rr = top <= 2 ? r0 - (3 - top) * 0.7 : r0;
      disc(b, ox, oz, yy, rr, (x, z) => ribbed(x - ox, z - oz));
    }
  };
  col(0, 0, 0, H, 2.6);
  const arms = v ? 3 : 2;
  for (let k = 0; k < arms; k++) {
    const a = (k / arms) * TAU + r(k) * 1.2;
    const ya = Math.round(H * (0.3 + r(10 + k) * 0.3));
    const out = 4 + Math.round(r(20 + k) * 2);
    const ex = Math.cos(a) * out, ez = Math.sin(a) * out;
    seg(b, [0, ya, 0], [ex, ya + 1, ez], 1.6, () => G);
    col(ya + 1, ex, ez, Math.round(H * (0.25 + r(30 + k) * 0.25)), 1.8);
  }
}

function reeds(c: Ctx): void {
  const { b, v, p, r } = c;
  const MUD = p.look === 'desert' ? 0x8a7454 : 0x4a3f30;
  const STALK = p.look === 'autumn' ? [0xb59a5a, 0xc9b070] : p.look === 'charred' ? [0x2e2a26, 0x3a3530] : p.look === 'desert' ? [0x9c9655, 0xb0a464] : [0x6f8f3e, 0x8fa84e];
  const HEAD = p.look === 'charred' ? 0x1c1a19 : 0x5a3a22;
  disc(b, 0, 0, 0, 6, () => MUD);
  const n = v ? 34 : 26;
  for (let k = 0; k < n; k++) {
    const a = r(k) * TAU, d = Math.sqrt(r(100 + k)) * 6;
    const x0 = Math.round(Math.cos(a) * d), z0 = Math.round(Math.sin(a) * d);
    const h = 10 + Math.floor(r(200 + k) * 4);
    const lx = Math.cos(a) * (0.1 + r(300 + k) * 0.2), lz = Math.sin(a) * (0.1 + r(300 + k) * 0.2);
    let x = x0, z = z0;
    for (let y = 1; y < h; y++) {
      x = Math.round(x0 + lx * y);
      z = Math.round(z0 + lz * y);
      b.set(x, y, z, y < h * 0.5 ? STALK[0] : STALK[1]);
    }
    if (r(400 + k) < 0.4)
      for (let y = h; y < h + 3; y++) {
        b.set(x, y, z, HEAD);
        b.set(x + 1, y, z, HEAD);
      }
  }
}

function log(c: Ctx): void {
  const { b, v, p, r } = c;
  const RING = p.look === 'charred' ? [0x2a2522, 0x3a332e] : [0xb8915c, 0xd9b77e];
  if (v === 2) {
    // a stump with roots and a ringed top
    const R = 4.5, H = 6;
    for (let y = 0; y < H; y++) disc(b, 0, 0, y, R, (x, z) => (y === H - 1 ? (Math.hypot(x, z) < 1.5 ? RING[0] : Math.hypot(x, z) < R - 0.8 ? RING[1] : p.bark) : p.bark));
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * TAU + r(k);
      seg(b, [Math.cos(a) * 3, 3, Math.sin(a) * 3], [Math.cos(a) * 8, -1, Math.sin(a) * 8], 1, () => p.bark);
    }
    b.tops(1, (x, y, z) => (y < H - 1 && vnoise(x / 3, y, z / 3, c.seed) > 0.5 ? p.moss : 0));
    return;
  }
  const L = v ? 20 : 16, R = v ? 3 : 3.6;
  const cy = R - 1.5;
  const tilt = (r(1) - 0.5) * 0.15;
  for (let x = -L; x <= L; x++)
    for (let y = Math.floor(cy - R); y <= cy + R; y++)
      for (let z = -Math.ceil(R) - 3; z <= R + 3; z++) {
        const zz = z - tilt * x;
        const d = Math.hypot(y - cy, zz);
        if (d > R) continue;
        const end = Math.abs(x) === L;
        b.set(x, y, z, end ? (d < 1 ? RING[0] : d < R - 0.8 ? RING[1] : p.bark) : Math.round(zz + 10) % 3 === 0 ? p.barkDark : p.bark);
      }
  // a broken-off branch stub
  seg(b, [L * 0.3, cy, 0], [L * 0.3 + 2, cy + 4, 3], 0.8, () => p.bark);
  b.tops(2, (x, y, z) => (vnoise(x / 4, y, z / 2, c.seed) > 0.42 ? p.moss : 0));
}

function fence(c: Ctx): void {
  const { b, v, p, r } = c;
  for (const px of [-16, 0, 16]) {
    const lean = (r(px + 20) - 0.5) * 0.12;
    for (let y = 0; y < 10; y++) for (let a = 0; a < 2; a++) for (let z = -1; z < 1; z++) b.set(px - 1 + a + Math.round(lean * y), y, z, y === 9 ? p.woodDark : p.wood[0]);
  }
  for (const [y, z] of [[4, 0], [8, -1]] as const)
    for (let x = -18; x <= 18; x++) {
      if (v === 1 && y === 8 && x > 1 && x < 15) {
        // the broken rail: the far half hangs down to the ground
        if (x < 9) b.set(x, y - Math.round((x - 1) * 0.9), z, p.wood[2]);
        continue;
      }
      b.set(x, y, z, pick(p.wood, frac(Math.floor((x + 18) / 9) * 0.37 + y * 0.1)));
    }
}

function banner(c: Ctx): void {
  const { b, v, p } = c;
  const H = [44, 40, 45, 42][v];
  const CLOTH = [0x8e1f24, 0x1f7a78, 0xb8862a, 0x2e3478].map((x) => dim(x, p.cloth));
  const EMB = [0xe8d9a8, 0xf0e6c8, 0x3a2a1a, 0xd9b45a].map((x) => dim(x, p.cloth));
  const GOLD = p.look === 'charred' ? 0x5a4a2a : 0xd9b45a;
  const cloth = CLOTH[v], emb = EMB[v];
  // a stone base, the pole and the crossbar
  for (let y = 0; y < 3; y++) for (let z = -2; z <= 2; z++) for (let x = -2; x <= 2; x++) b.set(x, y, z, y === 2 ? p.stoneDark : pick(p.stone, 0.4));
  for (let y = 3; y < H; y++) for (let z = 0; z < 2; z++) for (let x = 0; x < 2; x++) b.set(x - 1, y, z - 1, p.woodDark);
  for (let y = H; y < H + 2; y++) for (let z = -1; z < 1; z++) for (let x = -1; x < 1; x++) b.set(x, y, z, GOLD);
  b.set(0, H + 2, 0, GOLD);
  for (let x = 1; x <= 12; x++) b.set(x, H - 3, 0, p.woodDark);
  // the cloth: 10 wide, hanging 26, a forked tail
  const W = 10, top = H - 4, len = 26;
  for (let y = top - len; y <= top; y++)
    for (let x = 2; x < 2 + W; x++) {
      const u = x - 2 - (W - 1) / 2, dn = top - y; // u across, dn down from the bar
      if (dn > len - 4 && Math.abs(u) < (dn - (len - 4)) * 1.2) continue; // the fork
      if (p.look === 'charred' && dn > len - 9 && hi(x, y, c.seed) < 0.35) continue; // tattered
      const ey = dn - 11; // emblem centre 11 down
      let e = false;
      if (v === 0) e = Math.abs(u) + Math.abs(ey) <= 3.5;
      else if (v === 1) e = Math.hypot(u, ey) <= 3.2 && Math.hypot(u, ey) >= 1.6;
      else if (v === 2) e = Math.abs(ey - Math.abs(u)) < 1.2 && Math.abs(u) < 4.2;
      else e = (Math.abs(u) < 1.1 && Math.abs(ey) < 4) || (Math.abs(ey) < 1 && Math.abs(u) < 3.6);
      const edge = dn === 1 || dn === 2;
      b.set(x, y, 0, e || edge ? emb : cloth);
    }
}

/** a stone post lantern (shrines reuse it smaller) */
function stoneLantern(b: Build, p: Pal, ox: number, oz: number, s: number): void {
  const w = s, h = 3 * s + 4;
  for (let y = 0; y < 2; y++) disc(b, ox, oz, y, w + 1, () => p.stoneDark);
  for (let y = 2; y < h; y++) disc(b, ox, oz, y, Math.max(1, w - 1), () => pick(p.stone, 0.3));
  for (let z = -w; z <= w; z++) for (let x = -w; x <= w; x++) b.set(ox + x, h, oz + z, p.stoneDark);
  for (let y = h + 1; y <= h + 3; y++)
    for (let z = -w; z <= w; z++)
      for (let x = -w; x <= w; x++) {
        const corner = Math.abs(x) === w && Math.abs(z) === w;
        if (corner) b.set(ox + x, y, oz + z, pick(p.stone, 0.6));
        else b.glow(ox + x, y, oz + z, Math.abs(x) < w && Math.abs(z) < w ? WARM[1] : WARM[0]);
      }
  for (let k = 0; k <= w + 1; k++)
    for (let z = -(w + 1 - k); z <= w + 1 - k; z++) for (let x = -(w + 1 - k); x <= w + 1 - k; x++) b.set(ox + x, h + 4 + k, oz + z, k === 0 ? p.stoneDark : pick(p.stone, 0.1));
}

function lantern(c: Ctx): void {
  const { b, v, p } = c;
  if (v === 0) {
    stoneLantern(b, p, 0, 0, 2);
    return;
  }
  // a wooden post with an arm and a hanging lantern box
  for (let y = 0; y < 19; y++) for (let z = -1; z < 1; z++) for (let x = -1; x < 1; x++) b.set(x, y, z, y < 2 ? p.stoneDark : p.wood[1]);
  for (let x = 1; x <= 6; x++) b.set(x, 17, -1, p.woodDark);
  seg(b, [0, 13, -1], [3, 16, -1], 0, () => p.woodDark);
  b.set(5, 16, -1, 0x3f3d3c);
  for (let z = -2; z <= 0; z++)
    for (let x = 4; x <= 6; x++) {
      b.set(x, 15, z, p.woodDark);
      b.set(x, 11, z, p.woodDark);
      for (let y = 12; y <= 14; y++) {
        const corner = (x === 4 || x === 6) && (z === -2 || z === 0);
        if (corner) b.set(x, y, z, p.woodDark);
        else b.glow(x, y, z, x === 5 && z === -1 ? WARM[1] : WARM[0]);
      }
    }
}

interface CottageOpts {
  y0: number;
  hw: number;
  wallH: number;
  stone: boolean;
  thatch: boolean;
  chimney: boolean;
  rise: number;
}

/** a cottage: solid walls (plank or stone), a door and windows (glow), a steep gable roof along x */
function cottage(c: Ctx, o: CottageOpts): number {
  const { b, p } = c;
  const { y0, hw, wallH, stone } = o;
  const yTop = y0 + wallH;
  for (let y = y0; y < yTop; y++)
    for (let z = -hw; z <= hw; z++)
      for (let x = -hw; x <= hw; x++) {
        const corner = Math.abs(x) === hw && Math.abs(z) === hw;
        const u = Math.abs(z) === hw ? x : z;
        let col: number;
        if (stone) col = course(p, u + hw, y - y0, c.seed);
        else if (corner || y === y0 || y === yTop - 1) col = p.woodDark;
        else col = pick(p.wood, hi(Math.floor((u + 100) / 2), c.seed));
        b.set(x, y, z, col);
      }
  // the door (front, +z) and its frame
  for (let y = y0; y < y0 + 12; y++)
    for (let x = -3; x <= 3; x++) b.set(x, y, hw, Math.abs(x) === 3 || y === y0 + 11 ? p.woodDark : pick(DOOR, ((x + 3) >> 1) % 2 ? 0.9 : 0.1));
  // windows: one in front, one on the +x side
  const win = (put: (a: number, y: number, frame: boolean) => void) => {
    for (let y = y0 + 6; y <= y0 + 10; y++) for (let a = -2; a <= 2; a++) put(a, y, Math.abs(a) === 2 || y === y0 + 6 || y === y0 + 10);
  };
  const wl = (a: number) => (Math.abs(a) === 0 ? WARM[1] : WARM[0]);
  win((a, y, f) => (f ? b.set(hw - 5 + a, y, hw, p.woodDark) : b.glow(hw - 5 + a, y, hw, wl(a))));
  win((a, y, f) => (f ? b.set(hw, y, a, p.woodDark) : b.glow(hw, y, a, wl(a))));
  // the roof
  const ov = 2;
  const roofCol = (k: number) => (o.thatch ? band(p.thatch, k, 0.2, 2) : pick(p.shingle, frac(Math.floor(k / 2) * 0.37)));
  let ridge = yTop;
  for (let y = yTop - 1; ; y++) {
    const k = y - (yTop - 1);
    const zh = hw + ov - Math.floor(k / o.rise);
    if (zh < 0) break;
    ridge = y;
    for (let z = -zh; z <= zh; z++)
      for (let x = -hw - ov; x <= hw + ov; x++) {
        if (Math.abs(z) >= zh - 1) b.set(x, y, z, k === 0 ? p.woodDark : zh <= 1 ? (o.thatch ? p.thatch[2] : p.woodDark) : roofCol(k));
        else if (Math.abs(x) <= hw) b.set(x, y, z, stone ? course(p, z + hw, y - y0, c.seed) : p.wood[(Math.floor((z + 100) / 2)) % 3]);
      }
  }
  if (o.chimney) {
    const top = ridge + 3;
    for (let y = yTop - 2; y <= top; y++)
      for (let z = -5; z <= -3; z++) for (let x = -hw + 3; x <= -hw + 5; x++) b.set(x, y, z, y === top ? p.stoneDark : course(p, x + z, y, c.seed + 1, 3));
  }
  return ridge;
}

function hut(c: Ctx): void {
  const { b, v, p } = c;
  // a low stone plinth
  for (let y = 0; y < 2; y++) for (let z = -16; z <= 16; z++) for (let x = -16; x <= 16; x++) b.set(x, y, z, p.stoneDark);
  cottage(c, { y0: 2, hw: 15, wallH: 14, stone: v === 1, thatch: v === 0, chimney: v !== 0, rise: 1.1 });
  // a step at the door
  for (let x = -3; x <= 3; x++) for (let z = 17; z <= 18; z++) b.set(x, 0, z, p.stoneDark);
}

function stilthut(c: Ctx): void {
  const { b, v, p } = c;
  const deck = 12;
  // stilts and the deck
  for (const sx of [-13, 0, 13])
    for (const sz of [-13, 0, 13])
      for (let y = 0; y < deck; y++) for (let a = 0; a < 2; a++) for (let d = 0; d < 2; d++) b.set(sx + a - 1, y, sz + d - 1, p.woodDark);
  for (let y = deck; y < deck + 2; y++)
    for (let z = -15; z <= 16; z++) for (let x = -15; x <= 15; x++) b.set(x, y, z, y === deck + 1 ? pick(p.wood, frac(Math.floor((x + 15) / 3) * 0.37)) : p.woodDark);
  cottage(c, { y0: deck + 2, hw: 11, wallH: 12, stone: false, thatch: true, chimney: v === 1, rise: 1.3 });
  // a ladder down from the front
  for (let y = 0; y < deck + 2; y++) {
    const z = 17 + Math.floor((deck + 1 - y) / 4);
    for (const x of [-3, 3]) b.set(x, y, z, p.woodDark);
    if (y % 3 === 1) for (let x = -2; x <= 2; x++) b.set(x, y, z, p.wood[2]);
  }
}

function shrine(c: Ctx): void {
  const { b, v, p } = c;
  const RED = p.look === 'charred' ? 0x3a1e18 : p.look === 'desert' ? 0xb8604a : 0xc8452c;
  const BLACK = p.look === 'charred' ? 0x141210 : 0x2a2624;
  const post = v === 0 ? RED : p.wood[1];
  const beam = v === 0 ? RED : p.wood[0];
  const capC = v === 0 ? BLACK : p.woodDark;
  // stone steps and post bases
  for (let y = 0; y < 2; y++) for (let z = -5; z <= 5; z++) for (let x = -14 + y; x <= 14 - y; x++) b.set(x, y, z, y ? pick(p.stone, 0.5) : p.stoneDark);
  for (const px of [-10, 10]) {
    for (let y = 2; y < 4; y++) disc(b, px, 0, y, 2.2, () => p.stoneDark);
    for (let y = 4; y < 27; y++) disc(b, px, 0, y, 1.5, () => post);
  }
  // the tie beam between the posts and the double top beam with lifted ends
  for (let x = -12; x <= 12; x++) for (let y = 20; y < 22; y++) b.set(x, y, 0, beam);
  for (let y = 20; y < 26; y++) b.set(0, y, 0, capC); // the centre strut
  for (let x = -16; x <= 16; x++) {
    const lift = Math.abs(x) >= 14 ? 1 : 0;
    for (let z = -1; z <= 1; z++) {
      b.set(x, 25 + lift, z, beam);
      b.set(x, 26 + lift, z, beam);
      b.set(x, 27 + lift, z, capC);
      if (Math.abs(x) >= 15) b.set(x, 28, z, capC);
    }
  }
  stoneLantern(b, p, 17, 7, 1);
}

function column(c: Ctx): void {
  const { b, v, p, r } = c;
  const MARBLE = p.look === 'desert' ? [0xd8c8a4, 0xc8b690] : p.look === 'charred' ? [0x55504c, 0x4a4644] : p.look === 'snow' ? [0xc4c8cc, 0xb4b9be] : [0xd8d2c4, 0xc4bcac];
  const H = [18, 30, 40][v];
  const R = 4.6;
  for (let y = 0; y < 3; y++) for (let z = -7; z <= 7; z++) for (let x = -7; x <= 7; x++) b.set(x, y, z, y === 2 ? MARBLE[1] : p.stoneDark);
  for (let y = 3; y < 5; y++) disc(b, 0, 0, y, 6 - (y - 3), () => MARBLE[1]);
  const flute = (x: number, z: number) => MARBLE[Math.floor(((Math.atan2(z, x) + Math.PI) / TAU) * 12) % 2];
  for (let y = 5; y < H; y++)
    disc(b, 0, 0, y, R, (x, z) => {
      const h = H - Math.floor(vnoise(x / 3, 0, z / 3, c.seed) * 6); // the broken top
      return y < h ? flute(x, z) : 0;
    });
  // fallen drums beside it
  const drums = v === 0 ? 1 : 2;
  for (let k = 0; k < drums; k++) {
    const dz = k ? -7 : 6, dx = 11 + k * 3;
    const a = r(k) - 0.5;
    for (let t = -3; t <= 3; t++)
      for (let y = 0; y <= 2 * R; y++)
        for (let w = -Math.ceil(R); w <= R; w++) {
          if (Math.hypot(y - R + 1, w) > R) continue;
          const x = dx + Math.round(t * Math.cos(a) - w * Math.sin(a)), z = dz + Math.round(t * Math.sin(a) + w * Math.cos(a));
          b.set(x, y - 1, z, Math.abs(t) === 3 ? MARBLE[1] : flute(w, y - R + 1));
        }
  }
  if (p.ivy) {
    const ivy = p.ivy;
    for (const [x, y, z] of b.cells())
      if (y > 2 && y < H * 0.7 && Math.hypot(x, z) > R - 0.8 && Math.hypot(x, z) < R + 0.5 && vnoise(x / 2, y / 4, z / 2, c.seed + 3) > 0.62)
        b.set(x, y, z, band(ivy, y, 0.1, 3));
  }
}

function ruinwall(c: Ctx): void {
  const { b, v, p } = c;
  const L = [22, 24, 18][v];
  const H = [24, 30, 18][v];
  for (let x = -L; x <= L; x++) {
    const endFall = Math.min(1, (L - Math.abs(x)) / 8);
    const h = Math.max(3, Math.round(H * (0.45 + 0.55 * vnoise(x / 6, 0, 0, c.seed)) * (0.35 + 0.65 * endFall)));
    for (let y = 0; y < h; y++)
      for (let z = -2; z <= 2; z++) {
        if (v === 1) {
          // an arched window gap
          const ax = Math.abs(x - 3);
          if (y >= 8 && (y < 16 ? ax <= 4 : Math.hypot(ax, y - 16) <= 4.3)) continue;
        }
        b.set(x, y, z, course(p, x + z * 0, y, c.seed));
      }
  }
  // rubble at the foot
  for (let k = 0; k < 6; k++) {
    const x = Math.round((c.r(k) - 0.5) * 2 * L), z = (c.r(10 + k) > 0.5 ? 1 : -1) * (4 + Math.round(c.r(20 + k) * 3));
    const col = pick(p.stone, c.r(30 + k));
    for (let y = 0; y < 2; y++) for (let a = 0; a < 2; a++) for (let d = 0; d < 2; d++) b.set(x + a, y, z + d, col);
  }
  if (p.ivy) {
    const ivy = p.ivy;
    for (const [x, y, z] of b.cells()) if (z === 2 && y > 0 && vnoise(x / 4, y / 5, 0, c.seed + 5) > 0.62 - y * 0.004) b.set(x, y, z + 0, band(ivy, y, 0.2, 3));
  }
}

function cinder(c: Ctx): void {
  const { b, v, p } = c;
  const R = [16, 22, 26][v], H = [18, 24, 28][v];
  const Rc = R * 0.36;
  const hf = Math.round(H * 0.55);
  const ROCK = p.look === 'snow' ? [0x3a2a26, 0x4a322c, 0x2c2220] : [0x4a2a22, 0x3a2420, 0x2a1d1a, 0x5a3328];
  for (let z = -R - 3; z <= R + 3; z++)
    for (let x = -R - 3; x <= R + 3; x++) {
      const d = Math.hypot(x, z) * (1 + 0.08 * (vnoise(x / 8, 0, z / 8, c.seed) - 0.5));
      if (d > R) continue;
      let h: number;
      if (d >= Rc) h = H * Math.pow(Math.min(1, (R - d) / (R - Rc)), 0.85);
      else h = Math.max(hf, H - (Rc - d) * 2.2);
      const top = Math.max(3, Math.round(h / 3) * 3); // terraces 3 grains high
      for (let y = 0; y < top; y++) b.set(x, y, z, band(ROCK, y, 0.3, 3));
      if (d < Rc && top <= hf) b.glow(x, top, z, vnoise(x / 2.5, 0, z / 2.5, c.seed + 2) > 0.5 ? LAVA[1] : LAVA[0]);
    }
}

function floatrock(c: Ctx): void {
  const { b, v, p, r } = c;
  const R = [14, 18, 22][v];
  const D = Math.round(R * 1.6);
  const GRASS = p.grass;
  const ROCK = p.look === 'desert' ? [0xb59c72, 0xc9b48a, 0xa88f68] : p.look === 'charred' ? [0x3e3b39, 0x4a4644, 0x34312f] : [0x7a756d, 0x8a857c, 0x6a655e, 0x5d5853];
  const DIRT = p.look === 'charred' ? 0x2a2522 : 0x6b4a32;
  for (let z = -R - 4; z <= R + 4; z++)
    for (let x = -R - 4; x <= R + 4; x++) {
      const re = R * (0.85 + 0.3 * vnoise(x / 5, 0, z / 5, c.seed));
      const d = Math.hypot(x, z);
      if (d > re) continue;
      b.set(x, -1, z, band(GRASS, z, 0.1, 5));
      b.set(x, -2, z, d > re - 1.5 ? band(GRASS, z, 0.4, 5) : DIRT);
      // the rock cone underneath
      const depth = D * Math.pow(Math.max(0, 1 - d / re), 0.7) * (0.8 + 0.4 * vnoise(x / 4, 1, z / 4, c.seed + 1));
      const dq = Math.round(depth / 3) * 3;
      for (let y = -3; y > -3 - dq; y--) b.set(x, y, z, y > -5 ? DIRT : band(ROCK, y, 0.2, 3));
    }
  // little trees and bushes on top
  const LEAF = p.leaf;
  const n = v === 1 ? 3 : 2;
  for (let k = 0; k < n; k++) {
    const a = r(10 + k) * TAU, d = R * 0.15 + r(20 + k) * R * 0.45;
    const x = Math.round(Math.cos(a) * d), z = Math.round(Math.sin(a) * d);
    const tree = k === 0 || r(30 + k) > 0.5;
    if (tree) {
      const h = 6 + Math.round(r(40 + k) * 6);
      for (let y = 0; y < h; y++) b.set(x, y, z, p.bark);
      if (LEAF) crown(b, x, h, z, 3 + r(50 + k) * 1.5, 3, 2, c.seed + k, 0.4, (_x, y) => (y < h - 1 ? p.leafDark : band(LEAF, y, k * 0.3, 2)));
      else seg(b, [x, h - 3, z], [x + 2, h + 1, z + 1], 0, () => p.bark);
    } else if (LEAF) crown(b, x, 1, z, 2.2, 1.6, 1, c.seed + k, 0.3, () => band(LEAF, k, 0.5));
  }
}

function lighthouse(c: Ctx): void {
  const { b, p } = c;
  const TH = 60;
  const RED = p.look === 'charred' ? 0x3a1e18 : 0xc23a2e, WHITE = p.look === 'charred' ? 0x55504c : p.look === 'desert' ? 0xe8dcc0 : 0xefeae0;
  const IRON = 0x2f2d2c;
  // the rocky base
  for (let z = -16; z <= 16; z++)
    for (let x = -16; x <= 16; x++) {
      const d = Math.hypot(x, z) * (1 + 0.25 * (vnoise(x / 4, 0, z / 4, c.seed) - 0.5));
      if (d > 15) continue;
      const h = Math.round(6 * Math.min(1, (15 - d) / 6) + 1.5 * vnoise(x / 3, 2, z / 3, c.seed + 1));
      for (let y = 0; y < h; y++) b.set(x, y, z, band(p.stone, y, 0.3, 2));
    }
  // the tapered banded tower
  for (let y = 0; y < TH; y++) {
    const rr = 7.5 - 2.5 * (y / TH);
    disc(b, 0, 0, y, rr, () => (Math.floor(y / 8) % 2 ? RED : WHITE));
  }
  // a door and a couple of small windows on the front (+z)
  for (let y = 7; y < 12; y++) for (let x = -1; x <= 1; x++) b.set(x, y, Math.round(7.5 - 2.5 * (y / TH)), y === 11 ? IRON : 0x4e3523);
  for (const y of [24, 40]) for (let yy = y; yy < y + 2; yy++) b.set(0, yy, Math.floor(7.5 - 2.5 * (yy / TH) + 0.2), 0x2a3440);
  // gallery deck, railing
  for (let y = TH; y < TH + 2; y++) disc(b, 0, 0, y, 7.2, () => IRON);
  for (let k = 0; k < 20; k++) {
    const a = (k / 20) * TAU;
    for (let y = TH + 2; y < TH + 4; y++) b.set(Math.round(Math.cos(a) * 6.6), y, Math.round(Math.sin(a) * 6.6), IRON);
  }
  for (let k = 0; k < 64; k++) {
    const a = (k / 64) * TAU;
    b.set(Math.round(Math.cos(a) * 6.6), TH + 4, Math.round(Math.sin(a) * 6.6), IRON);
  }
  // the lamp room: mullions, the lamp glowing through the glass
  for (let y = TH + 2; y < TH + 9; y++)
    for (let z = -4; z <= 4; z++)
      for (let x = -4; x <= 4; x++) {
        const d = Math.hypot(x, z);
        if (d > 3.6 + 0.55) continue;
        const ang = (Math.atan2(z, x) + Math.PI) / TAU * 8;
        const mull = d > 2.6 && Math.abs(ang - Math.round(ang)) < 0.12;
        if (y === TH + 2 || mull) b.set(x, y, z, IRON);
        else b.glow(x, y, z, d < 1.5 ? 0xffe9a8 : WARM[0]);
      }
  // the domed roof and a finial
  for (let k = 0; k < 5; k++) disc(b, 0, 0, TH + 9 + k, 4.6 - k * 1.0, () => (k === 0 ? IRON : RED));
  for (let y = TH + 14; y < TH + 16; y++) b.set(0, y, 0, IRON);
}

function boat(c: Ctx): void {
  const { b, v, p, r } = c;
  const L = 14, W = 5, D = 5;
  const hw = (x: number, y: number) => {
    const t = Math.abs(x) / (L + 0.5);
    const e = x > 0 ? Math.pow(Math.max(0, 1 - Math.pow(t, 1.4)), 0.6) : Math.sqrt(Math.max(0, 1 - t * t * t));
    return W * e * (0.5 + 0.5 * (y / (D - 1)));
  };
  const flip = v === 1;
  const tilt = (r(1) - 0.5) * 0.12;
  for (let x = -L; x <= L; x++)
    for (let y = 0; y < D; y++)
      for (let z = -W - 1; z <= W + 1; z++) {
        const yy = flip ? D - 1 - y : y; // hull height (0 = keel)
        const w = hw(x, yy) + 0.4;
        if (Math.abs(z) > w || (yy === 0 && Math.abs(x) > L - 2)) continue;
        const shell = flip || yy === 0 || Math.abs(z) > w - 1.2 || Math.abs(x) >= L - 1;
        if (!shell) continue;
        const col = yy === D - 1 ? p.woodDark : pick(p.wood, frac(yy * 0.37));
        b.set(x, y + Math.round(tilt * x), z, col);
      }
  if (!flip) {
    // seats and an oar
    for (const sx of [-5, 4]) for (let z = -W + 1; z <= W - 1; z++) if (Math.abs(z) < hw(sx, 3)) b.set(sx, 3 + Math.round(tilt * sx), z, p.wood[2]);
    seg(b, [-9, 2, -2], [8, 4, 2], 0, () => p.woodDark);
  }
}


// ---------------------------------------------------------------- M11: walk-through decor (low, at most 4-5 grains)

/** flower colours per look (dusk: glowing petals) */
function flowerCols(look: SceneryLook): number[] {
  return look === 'autumn' ? [0xe8a83a, 0xd8682a, 0xc8402a, 0xf2f0e6]
    : look === 'desert' ? [0xf0c93a, 0xe86a3a, 0xf2e0a0, 0xe8a03a]
      : look === 'snow' ? [0xf2f0e6, 0xc8d8f0, 0xe8eef8]
        : look === 'charred' ? EMBER
          : look === 'dusk' ? [0xc8c0f8, 0x90b8f8, 0xf2f0e6, 0xa8f0e0]
            : [0xf2f0e6, 0xf0c93a, 0xe5688c, 0x9b8cf0];
}

/** a clump of flowers on a leafy mat */
function flowerbed(c: Ctx): void {
  const { b, v, p, r } = c;
  const R = [6, 8, 5][v];
  const leaf = p.look === 'charred' ? [0x3a3632, 0x45403a] : p.look === 'snow' ? [0x4a6a44, 0x56744c] : p.grass;
  const heads = flowerCols(p.look);
  for (let z = -R; z <= R; z++)
    for (let x = -R; x <= R; x++) {
      const d = Math.hypot(x, z) / R;
      if (d > 1 || vnoise(x / 2.5, 0, z / 2.5, c.seed) < 0.25 + d * 0.35) continue;
      b.set(x, 0, z, pick(leaf, vnoise(x / 3, 1, z / 3, c.seed + 1)));
    }
  const n = Math.round(R * R * 0.55);
  for (let k = 0; k < n; k++) {
    const a = r(k) * TAU, d = Math.sqrt(r(100 + k)) * (R - 0.5);
    const x = Math.round(Math.cos(a) * d), z = Math.round(Math.sin(a) * d);
    const h = 1 + Math.floor(r(200 + k) * 3);
    for (let y = 1; y < h; y++) b.set(x, y, z, leaf[0]);
    const col = pick(heads, r(300 + k));
    if (p.look === 'charred' || p.look === 'dusk') {
      if (p.look === 'charred' && r(400 + k) > 0.3) continue; // a few embers in the ash
      b.glow(x, h, z, col);
    } else b.set(x, h, z, col);
  }
  if (p.look === 'charred') for (const [x, y, z] of b.cells()) if (y === 0) b.set(x, 0, z, pick([0x5a5652, 0x6a6662, 0x4a4644], hi(x, z, c.seed)));
  b.root(3);
}

/** scattered stone chips round a broken block */
function rubble(c: Ctx): void {
  const { b, v, p, r } = c;
  const R = [8, 10, 7][v];
  const blocks = v === 1 ? 2 : 1;
  for (let k = 0; k < blocks; k++) {
    const ox = k ? Math.round((r(1) - 0.5) * R) : 0, oz = k ? Math.round((r(2) - 0.5) * R) : 0;
    const w = 2 + Math.floor(r(3 + k) * 2), h = 2 + Math.floor(r(5 + k) * 2), dd = 2 + Math.floor(r(7 + k) * 2);
    const col = pick(p.stone, r(9 + k));
    for (let y = 0; y < h; y++)
      for (let z = 0; z < dd; z++)
        for (let x = 0; x < w; x++) {
          if (y === h - 1 && hi(x, z, k, c.seed) > 0.6) continue; // a broken top
          b.set(ox + x - 1, y, oz + z - 1, y === h - 1 ? col : dim(col, 0.92));
        }
  }
  const n = Math.round(R * R * 0.3);
  for (let k = 0; k < n; k++) {
    const a = r(20 + k) * TAU, d = 2 + Math.sqrt(r(200 + k)) * (R - 2);
    const x = Math.round(Math.cos(a) * d), z = Math.round(Math.sin(a) * d);
    const col = pick(p.stone, r(400 + k));
    b.set(x, 0, z, col);
    if (r(500 + k) > 0.6) b.set(x + 1, 0, z, col);
    if (r(600 + k) > 0.8) b.set(x, 1, z, p.stoneDark);
    if (p.look === 'charred' && r(700 + k) > 0.85) b.glow(x, 1, z, pick(EMBER, r(800 + k)));
  }
  if (p.look === 'plain' || p.look === 'autumn') b.tops(1, (x, y, z) => (vnoise(x / 3, y, z / 3, c.seed + 3) > 0.62 ? p.moss : 0));
  b.root(3);
}

/** old paving: square slabs with gaps, some missing, one or two tilted up (dusk: a glowing inlay) */
function flagstones(c: Ctx): void {
  const { b, v, p, r } = c;
  const R = [10, 12, 8][v];
  const T = 3; // slab side (grains), with a one-grain joint
  for (let tz = -Math.ceil(R / 4); tz <= Math.ceil(R / 4); tz++)
    for (let tx = -Math.ceil(R / 4); tx <= Math.ceil(R / 4); tx++) {
      const cx = tx * (T + 1), cz = tz * (T + 1);
      const d = Math.hypot(cx, cz) / R;
      const q = hi(tx, tz, c.seed);
      if (d > 1 || q < 0.12 + d * 0.45) continue; // worn away toward the edge
      const col = pick(p.stone, hi(tz, tx, c.seed + 1));
      const up = q > 0.94 ? 1 : 0; // a heaved slab
      for (let z = 0; z < T; z++)
        for (let x = 0; x < T; x++) {
          const y = up && x === T - 1 ? 1 : 0;
          b.set(cx + x - 1, y, cz + z - 1, (x + z) % 4 === 3 ? dim(col, 0.9) : col);
        }
      if (p.look === 'dusk' && q > 0.8) b.glow(cx, 1, cz, pick([0x9ad8ff, 0xc8b8ff], q));
    }
  if (p.look === 'plain' || p.look === 'autumn') b.tops(0, (x, y, z) => (vnoise(x / 2, y, z / 2, c.seed + 5) > 0.7 ? p.moss : 0));
  b.root(3);
}

/** a ring of mushrooms (dusk: glowing caps) */
function mushrooms(c: Ctx): void {
  const { b, v, p, r } = c;
  const n = [5, 7, 4][v];
  const CAP = p.look === 'autumn' ? [0xa8582a, 0xc8843a, 0x8a4a2a] : p.look === 'desert' ? [0xc8b48a, 0xb8a070] : p.look === 'charred' ? [0x4a4644, 0x5a5450]
    : p.look === 'snow' ? [0xb8402a, 0xc8a070] : p.look === 'dusk' ? [0x6ad8f0, 0x9a8cf8, 0x7af0c8] : [0xb8402a, 0xc8a070, 0xd8c8a8];
  const STEM = p.look === 'charred' ? 0x6a6460 : 0xeee6d0;
  const ring = 3 + v;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * TAU + r(k) * 0.8, d = ring * (0.6 + r(10 + k) * 0.5);
    const x = Math.round(Math.cos(a) * d), z = Math.round(Math.sin(a) * d);
    const h = 1 + Math.floor(r(20 + k) * 3), cr = h > 2 ? 1.5 : 1;
    for (let y = 0; y < h; y++) b.set(x, y, z, STEM);
    const col = pick(CAP, r(30 + k));
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        if (dx * dx + dz * dz > cr * cr) continue;
        if (p.look === 'dusk') b.glow(x + dx, h, z + dz, col);
        else b.set(x + dx, h, z + dz, (dx + dz) & 1 && p.look === 'plain' && col === CAP[0] ? 0xf2ece0 : col);
      }
  }
  // moss and fallen needles under them
  for (let z = -ring - 1; z <= ring + 1; z++)
    for (let x = -ring - 1; x <= ring + 1; x++)
      if (!b.any(x, 0, z) && vnoise(x / 2, 0, z / 2, c.seed) > 0.55) b.set(x, 0, z, p.look === 'charred' ? 0x4a4644 : p.look === 'snow' ? SNOW[1] : p.moss);
  b.root(3);
}

/** fallen leaves, needles and twigs (snow: a low drift; charred: ash with embers) */
function litter(c: Ctx): void {
  const { b, v, p, r } = c;
  const R = [8, 10, 7][v];
  if (p.look === 'snow') {
    ell(b, 0, -1, 0, R, 3, R * 0.7, (x, y) => SNOW[(y + (x >> 2)) & 1], 0.2, c.seed, 4);
    for (const [x, y, z] of b.cells()) if (y < 0) b.set(x, y, z, 0);
    b.root(3);
    return;
  }
  const LEAF = p.look === 'autumn' ? [0xd9822b, 0xc4532a, 0xe8a83a, 0x8a3a1e, 0xb83a26]
    : p.look === 'desert' ? [0xb8a56a, 0xa89a5e, 0xe8dcc0] : p.look === 'charred' ? [0x6a6662, 0x5a5652, 0x7a7672]
      : p.look === 'dusk' ? [0x2a4034, 0x34503e, 0x3a3a52] : [0x6a5a3a, 0x7a6a3a, p.leafDark, 0x8a7a4a];
  for (let z = -R; z <= R; z++)
    for (let x = -R; x <= R; x++) {
      const d = Math.hypot(x, z) / R;
      if (d > 1 || hi(x, z, c.seed) > 0.55 - d * 0.3) continue;
      b.set(x, 0, z, pick(LEAF, hi(z, x, c.seed + 1)));
      if (p.look === 'charred' && hi(x, z, c.seed + 2) > 0.94) b.glow(x, 1, z, pick(EMBER, hi(x, z, 3)));
    }
  for (let k = 0; k < 3; k++) {
    const a = r(k) * TAU, l = R * (0.4 + r(10 + k) * 0.4);
    const x0 = Math.round((r(20 + k) - 0.5) * R), z0 = Math.round((r(30 + k) - 0.5) * R);
    seg(b, [x0, 1, z0], [x0 + Math.cos(a) * l, 1, z0 + Math.sin(a) * l], 0, () => (p.look === 'charred' ? 0x1e1b1a : p.bark));
  }
  b.root(3);
}

// ---------------------------------------------------------------- P2b: the outskirts of towns and villages

/** fill the grains x0..x1, y0..y1, z0..z1 (inclusive) with col(x, y, z) (0 skips) */
function box(b: Build, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, col: (x: number, y: number, z: number) => number): void {
  for (let y = y0; y <= y1; y++)
    for (let z = z0; z <= z1; z++)
      for (let x = x0; x <= x1; x++) {
        const c = col(x, y, z);
        if (c) b.set(x, y, z, c);
      }
}
const SOIL = [0x6b4a2e, 0x5e4128];

/** a 4 m crop patch in rows along x: 0 wheat, 1 greens (cabbages), 2 rice paddy, 3 herbs (flowering; star-sand under dusk) */
function crops(c: Ctx): void {
  const { b, v, p } = c;
  const H = 15;
  const soil = p.look === 'snow' ? [0x8a7a68, 0x7c6c5a] : SOIL;
  if (v === 2) {
    // a paddy: a low bund round still water, rice shoots in a grid
    const WATER = [0x5f8f8a, 0x6a9a92];
    const rim = (x: number, z: number) => x === -16 || x === H || z === -16 || z === H;
    box(b, -16, 0, -16, H, 0, H, (x, _y, z) => (rim(x, z) ? soil[0] : WATER[(x + z) & 1]));
    box(b, -16, 1, -16, H, 1, H, (x, _y, z) => (rim(x, z) ? 0x7a8a44 : 0));
    const SH = [0x7fae4a, 0x8fbc52, 0x6f9e40];
    for (let z = -13; z <= 12; z += 3) for (let x = -13; x <= 12; x += 3) box(b, x, 1, z, x, 3 + ((x * 7 + z * 3) & 1), z, (_x, y) => (y > 3 ? SH[2] : pick(SH, hi(x, z, c.seed))));
    return;
  }
  box(b, -16, 0, -16, H, 0, H, (_x, _y, z) => soil[((z + 16) >> 1) & 1]);
  for (let z = -15; z <= 14; z += 4) {
    if (v === 0) {
      const STALK = p.look === 'snow' ? [0xb8a878, 0xc4b488] : [0xc9a54a, 0xd8b85a];
      const EAR = p.look === 'snow' ? 0xe0d4b0 : 0xe8c868;
      box(b, -16, 1, z, H, 4, z + 1, (_x, y) => (y < 3 ? STALK[0] : STALK[1]));
      box(b, -16, 5, z, H, 5, z + 1, (x) => (hi(x, z, c.seed) < 0.6 ? EAR : 0));
    } else if (v === 1) {
      const LEAF = [0x6fa64a, 0x7fb456, 0x5e943e];
      for (let x = -14; x <= 13; x += 4) ell(b, x, 1.5, z + 0.5, 1.6, 1.6, 1.6, (_x, y) => (y > 2 ? LEAF[1] : pick(LEAF, hi(x, z, c.seed + 1))));
    } else {
      const LEAF = p.look === 'dusk' ? [0x4f6a64, 0x5a766e] : [0x5f8a4a, 0x6a9652];
      box(b, -16, 1, z, H, 2, z + 1, (x) => LEAF[(x >> 2) & 1]);
      const heads = p.look === 'dusk' ? [0xc8c0f8, 0x90b8f8, 0xa8f0e0] : flowerCols(p.look);
      for (let x = -15; x <= 14; x += 2) {
        const col = pick(heads, hi(x, z, c.seed + 2));
        const zz = z + ((x >> 1) & 1);
        if (p.look === 'dusk') b.glow(x, 3, zz, col);
        else b.set(x, 3, zz, col);
      }
    }
  }
}

/** a 4 m border section along x: 0 a clipped hedge, 1 a mossy dry-stone wall, 2 a bamboo fence, 3 a reed fence */
function hedge(c: Ctx): void {
  const { b, v, p } = c;
  if (v === 0) {
    const L = p.leaf ?? [0x5a5653];
    box(b, -16, 0, -2, 15, 6, 2, (x, y, z) => (y === 6 && (Math.abs(z) === 2 || (x + 32) % 4 === 0) ? 0 : y < 2 ? p.leafDark : band(L, y, hi(x >> 2, z, c.seed) * 0.5, 2)));
  } else if (v === 1) {
    box(b, -16, 0, -2, 15, 5, 2, (x, y, z) => (y === 5 && Math.abs(z) === 2 ? 0 : y === 5 || (y === 4 && Math.abs(z) === 2 && hi(x, z, c.seed) < 0.4) ? p.moss : course(p, x + z, y, c.seed, 4)));
  } else if (v === 2) {
    const BAMBOO = [0x9aa85a, 0x8a9a4e, 0xa8b468];
    for (let x = -16; x <= 15; x += 2) box(b, x, 0, 0, x, 8 + ((x >> 1) & 1), 0, (_x, y) => (y % 4 === 3 ? 0x6a7a3a : BAMBOO[((x + 16) >> 1) % 3]));
    for (const y of [2, 6]) box(b, -16, y, 1, 15, y, 1, () => 0x5e4a2e);
    box(b, -16, 0, -1, 15, 0, 1, () => p.stoneDark);
  } else {
    const REED = p.look === 'snow' ? [0xc4b890, 0xb8ac84] : [0xc8b070, 0xb89e5e, 0xd4bc7c];
    box(b, -16, 0, -1, 15, 7, 0, (x, y) => (y === 7 && x & 1 ? 0 : band(REED, x, y * 0.1, 1)));
    for (const x of [-15, -5, 5, 15]) box(b, x, 0, -2, x, 9, 1, () => p.woodDark);
    for (const y of [2, 5]) box(b, -16, y, -2, 15, y, 1, (_x, _y, z) => (z === -2 || z === 1 ? 0x7a5a32 : 0));
  }
}

/** a windmill: a tapering tower, a cap, four lattice sails on the +z face (0 white plaster, 1 timber) */
function windmill(c: Ctx): void {
  const { b, v, p } = c;
  const WALL = v === 0 ? [0xe6dfd0, 0xdcd4c2] : p.wood;
  const SAIL = v === 0 ? [0xb8483a, 0xe8e0cc] : [0xe8e0cc, 0xcfc4a8];
  const H = 58;
  stem(b, 0, H, (y) => 12 - Math.floor(y / 10) * 0.8, (y) => (y < 3 ? p.stoneDark : v === 0 ? WALL[(y >> 3) & 1] : y % 10 === 9 ? p.woodDark : WALL[Math.floor(y / 10) % 3]));
  box(b, -2, 0, 10, 2, 10, 12, (x, y) => (Math.abs(x) === 2 || y === 10 ? p.woodDark : DOOR[0]));
  for (const y of [24, 40]) {
    const zr = Math.round(12 - (y / H) * 4);
    box(b, -1, y, zr - 1, 1, y + 3, zr, () => 0x2f4150);
  }
  for (let k = 0; k < 9; k++) disc(b, 0, 0, H + k, 9.5 - k, () => (k === 0 ? p.woodDark : pick(p.shingle, frac(k * 0.37))));
  const hy = H + 2, hz = 11;
  box(b, -1, hy - 1, 7, 1, hy + 1, hz + 1, () => p.woodDark);
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2 + 0.0001;
    const ux = Math.cos(a), uy = Math.sin(a), vx = -uy, vy = ux;
    for (let t = 2; t <= 40; t++)
      for (let w = 0; w <= 7; w++) {
        if (t < 8 && w !== 0) continue;
        const x = Math.round(ux * t + vx * w), y = Math.round(hy + uy * t + vy * w);
        if (y < 3) continue;
        const spar = w === 0 || w === 7 || t % 5 === 0;
        b.set(x, y, hz + 1, spar ? p.woodDark : SAIL[(k + (w > 3 ? 1 : 0)) & 1]);
      }
  }
}

/** a small mill house with an undershot water wheel on its −x side (the wheel dips into the stream) */
function waterwheel(c: Ctx): void {
  const { b, v, p } = c;
  box(b, -12, 0, -10, 12, 13, 10, (x, y, z) => (Math.abs(x) === 12 && Math.abs(z) === 10 ? p.woodDark : v ? course(p, x + z, y, c.seed) : y === 13 ? p.woodDark : pick(p.wood, hi((x + z + 40) >> 1, 3, c.seed))));
  box(b, -3, 0, 10, 3, 9, 10, (x, y) => (Math.abs(x) === 3 || y === 9 ? p.woodDark : DOOR[1]));
  for (let k = 0; k < 9; k++) box(b, -14 + k, 14 + k, -12, 14 - k, 14 + k, 12, (x) => (Math.abs(x) >= 13 - k ? p.woodDark : pick(p.thatch, frac(k * 0.37))));
  const cy = 8, R = 13;
  for (let x = -17; x <= -14; x++)
    for (let y = cy - R - 1; y <= cy + R + 1; y++)
      for (let z = -R - 1; z <= R + 1; z++) {
        const d = Math.hypot(y - cy, z);
        const a = Math.atan2(y - cy, z);
        const rim = d >= R - 1.2 && d <= R + 0.4;
        const spoke = d < R && Math.abs(Math.sin(a * 4)) < 0.12 && (x === -16 || x === -15);
        const paddle = d > R && d <= R + 1.4 && Math.abs(Math.sin(a * 8)) < 0.2;
        if (rim || spoke || paddle) b.set(x, y, z, rim ? p.woodDark : pick(p.wood, 0.3));
      }
  box(b, -16, cy - 1, -1, -12, cy, 0, () => 0x3f3d3c);
  b.root(6);
}

/** a roadside stall: a counter with goods, an awning on four posts (0 red, 1 blue, 2 straw) */
function stall(c: Ctx): void {
  const { b, v, p } = c;
  const AWN = [[0xb8483a, 0xeee6d4], [0x3a5f9a, 0xeee6d4], p.thatch][v];
  box(b, -12, 0, 2, 12, 7, 6, (x, y, z) => (y === 7 ? p.wood[2] : z === 6 || Math.abs(x) === 12 ? p.woodDark : p.wood[0]));
  for (const x of [-12, 12]) for (const z of [-6, 6]) box(b, x, 0, z, x, 19, z, () => p.woodDark);
  for (let k = 0; k < 4; k++) box(b, -14, 20 + k, -8 + k * 2, 14, 20 + k, -6 + k * 2, (x) => AWN[((x + 14) >> 2) % AWN.length]);
  box(b, -14, 18, 7, 14, 19, 8, (x) => AWN[((x + 14) >> 2) % AWN.length]);
  const GOODS = [0xd8482a, 0xe8a83a, 0x7fb456, 0xe6c04a, 0x8e5fd0];
  for (let k = 0; k < 5; k++) {
    const x = Math.round(-9 + k * 4.5), g = GOODS[(k + v) % 5];
    box(b, x - 1, 8, 3, x + 1, 8, 5, () => 0x8a6a3a);
    box(b, x - 1, 9, 3, x + 1, 9, 5, (xx, _y, z) => ((xx + z) & 1 ? g : dim(g, 0.8)));
  }
  box(b, -10, 0, -5, -6, 4, -2, (_x, y) => (y === 4 ? p.woodDark : p.wood[1]));
}

/** a drying rack along x: 0 fish (snow land), 1 yunohana trays, 2 rice sheaves on a pole */
function rack(c: Ctx): void {
  const { b, v, p } = c;
  const top = v === 1 ? 12 : 15;
  for (const x of [-12, 12]) {
    seg(b, [x, 0, -3], [x, top, 0], 0, () => p.woodDark);
    seg(b, [x, 0, 3], [x, top, 0], 0, () => p.woodDark);
  }
  box(b, -13, top, 0, 13, top, 0, () => p.woodDark);
  if (v === 0) {
    const FISH = [0x9aa4ac, 0xb4bcc2, 0x8a949c];
    for (let x = -10; x <= 10; x += 2) box(b, x, top - 6, 0, x, top - 1, 0, (_x, y) => (y === top - 1 ? 0x3f3d3c : y === top - 6 ? 0x6c747a : pick(FISH, hi(x, y, c.seed))));
  } else if (v === 1) {
    for (const y of [3, 7, 11]) box(b, -11, y, -2, 11, y, 2, (x, _y, z) => (Math.abs(z) === 2 || Math.abs(x) === 11 ? p.wood[1] : hi(x, z, y + c.seed) < 0.5 ? 0xf2ecd0 : 0xe8d47a));
  } else {
    const SHEAF = [0xd8b85a, 0xc9a54a, 0xe0c46a];
    for (let x = -11; x <= 10; x += 2) box(b, x, top - 7, -1, x + 1, top - 1, 1, (_x, y) => (y === top - 3 ? 0x8a6a3a : pick(SHEAF, hi(x, y, c.seed))));
  }
}

/** a disc in the y-z plane at x (a log's section) */
function discX(b: Build, x: number, cy: number, cz: number, r: number, col: (d: number) => number): void {
  const ri = Math.ceil(r);
  for (let y = -ri; y <= ri; y++) for (let z = -ri; z <= ri; z++) if (y * y + z * z <= r * r + 0.3) b.set(x, Math.round(cy) + y, Math.round(cz) + z, col(Math.hypot(y, z)));
}

/** a lumber stack (0: logs in a pyramid along x) or split firewood under a small roof (1) */
function woodpile(c: Ctx): void {
  const { b, v, p } = c;
  const RING = [0xb8915c, 0xd9b77e];
  if (v === 0) {
    for (let row = 0; row < 3; row++)
      for (let k = 0; k < 4 - row; k++) {
        const z = -7.5 + row * 2.5 + k * 5, y = 2 + row * 4;
        for (let x = -14; x <= 14; x++) discX(b, x, y, z, 2.3, (d) => (Math.abs(x) === 14 ? (d < 1 ? RING[0] : RING[1]) : p.bark));
      }
  } else {
    box(b, -10, 0, -3, 10, 10, 3, (x, y, z) => (Math.abs(z) === 3 ? ((x + y * 3) % 5 === 0 ? p.barkDark : RING[(x + y) & 1]) : p.bark));
    for (const x of [-11, 11]) box(b, x, 0, -4, x, 13, -4, () => p.woodDark);
    box(b, -12, 13, -5, 12, 13, 4, (x) => pick(p.shingle, frac(x * 0.11)));
  }
}

/** a steam vent: a ring of rocks (0) or a sulphur-crusted mound (1) and a column of steam */
function steamvent(c: Ctx): void {
  const { b, v, p, r } = c;
  const SULPHUR = [0xe8d45a, 0xd8c04a, 0xf0e07a];
  const STEAM = [0xf4f4f0, 0xe6e8e6];
  if (v === 0) {
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * TAU + r(k);
      const col = pick(p.stone, r(10 + k));
      ell(b, Math.cos(a) * 6, 1, Math.sin(a) * 6, 2.4, 2, 2.2, () => col);
    }
    disc(b, 0, 0, 0, 4, (x, z) => (hi(x, z, c.seed) < 0.5 ? SULPHUR[0] : 0x8a8270));
  } else {
    ell(b, 0, 0, 0, 7, 4, 7, (x, y, z) => (y >= 2 && hi(x, z, y) < 0.6 ? pick(SULPHUR, hi(z, x, 3)) : band(p.stone, y, 0.3, 2)), 0.15, c.seed, 3);
  }
  for (let k = 0; k < 9; k++) {
    const y = (v ? 5 : 2) + k * 3, dx = Math.sin(k * 0.7 + r(30)) * (1 + k * 0.4), rr = 1.6 + k * 0.35;
    ell(b, dx, y, 0, rr, 1.6, rr, (x, yy, z) => (hi(x, yy, z + c.seed) < 0.75 - k * 0.05 ? STEAM[(yy >> 1) & 1] : 0));
  }
}

/** an arch's posts (grains from the centre, per variant): the generator's ARCH_SPAN × 8 */
export const ARCH_SPAN_G = [40, 29, 40, 29];
/** a road arch, the place's name on its board (drawn by the client: NAME_BOARDS): 0 / 1 timber (wide for a line
 *  road, narrow for a lane), 2 / 3 vermilion torii; 4-grain posts at ±ARCH_SPAN_G, 5 m clear under the board */
function arch(c: Ctx): void {
  const { b, v, p } = c;
  const S = ARCH_SPAN_G[v];
  const torii = v >= 2;
  const RED = 0xc8452c, BLACK = 0x2a2624;
  const post = torii ? RED : p.wood[1], beam = torii ? RED : p.wood[0], cap = torii ? BLACK : p.woodDark;
  for (const sx of [-S, S]) {
    box(b, sx - 2, 0, -2, sx + 1, 1, 1, () => p.stoneDark);
    box(b, sx - 2, 2, -2, sx + 1, 56, 1, (_x, y) => (torii && y < 6 ? BLACK : post));
  }
  box(b, -S - 4, 52, -1, S + 3, 53, 0, () => beam);
  for (let x = -S - 7; x <= S + 6; x++) {
    const lift = Math.abs(x + 0.5) > S + 3 ? 1 : 0;
    box(b, x, 56 + lift, -2, x, 57 + lift, 1, () => beam);
    box(b, x, 58 + lift, -2, x, 58 + lift, 1, () => cap);
  }
  box(b, -12, 41, -1, 12, 51, 1, (x, y) => (Math.abs(x) === 12 || y === 41 || y === 51 ? (torii ? BLACK : p.woodDark) : 0xe8dcc0));
  box(b, -1, 52, -1, 0, 55, 0, () => cap);
  b.root(6);
}

/** a name post by the road: 0 a timber board on two posts, 1 a standing stone (twilight) */
function namepost(c: Ctx): void {
  const { b, v, p } = c;
  if (v === 0) {
    for (const x of [-7, 7]) box(b, x, 0, -1, x, 17, 1, () => p.woodDark);
    box(b, -6, 9, -1, 6, 15, 1, (x, y) => (Math.abs(x) === 6 || y === 9 || y === 15 ? p.woodDark : 0xe8dcc0));
    box(b, -9, 17, -2, 9, 17, 2, () => pick(p.shingle, 0.3));
    box(b, -8, 18, -1, 8, 18, 1, () => pick(p.shingle, 0.6));
  } else {
    box(b, -5, 0, -2, 5, 17, 2, (x, y, z) => (y >= 15 && Math.abs(x) >= 6 - (y - 14) ? 0 : y > 5 && y < 15 && Math.abs(x) < 5 && Math.abs(z) === 2 ? 0xb4aec4 : band(p.stone, y, x * 0.05, 2)));
    b.glow(0, 17, 0, 0xc8c0f8);
  }
}

/** where a model's name board is (m, model space, turn 0, per variant): centre height, size, and its two faces at ±z */
export const NAME_BOARDS: Partial<Record<SceneryKind, { y: number; w: number; h: number; z: number }[]>> = {
  arch: [0, 1, 2, 3].map(() => ({ y: 5.8125, w: 2.9, h: 1.15, z: 0.2 })),
  namepost: [{ y: 1.5625, w: 1.4, h: 0.7, z: 0.2 }, { y: 1.25, w: 1.1, h: 1.05, z: 0.32 }],
};

/** a guard tower outside the capital's wall: four legs (0 timber, 1 on a stone base), a lookout and its roof */
function guardtower(c: Ctx): void {
  const { b, v, p } = c;
  const L = 11, top = 56;
  if (v === 1) box(b, -L - 2, 0, -L - 2, L + 1, 16, L + 1, (x, y, z) => course(p, Math.abs(x + 0.5) > L + 1 ? z : x, y, c.seed));
  for (const x of [-L, L]) for (const z of [-L, L]) box(b, x - 1, 0, z - 1, x, top, z, (_x, y) => (y % 14 === 13 ? p.woodDark : p.wood[1]));
  for (const y of [20, 38]) {
    seg(b, [-L, y, -L], [L, y + 14, -L], 0, () => p.woodDark);
    seg(b, [-L, y, L], [L, y + 14, L], 0, () => p.woodDark);
  }
  box(b, -L - 3, top, -L - 3, L + 2, top + 1, L + 2, (x, _y, z) => pick(p.wood, frac(((x + z + 40) >> 2) * 0.37)));
  box(b, -L - 3, top + 2, -L - 3, L + 2, top + 7, L + 2, (x, y, z) => (x === -L - 3 || x === L + 2 || z === -L - 3 || z === L + 2 ? (y === top + 7 || (x + z) % 4 === 0 ? p.woodDark : 0) : 0));
  for (const x of [-L - 3, L + 2]) for (const z of [-L - 3, L + 2]) box(b, x, top + 2, z, x, top + 12, z, () => p.woodDark);
  for (let k = 0; k < 10; k++) box(b, -L - 5 + k, top + 13 + k, -L - 5 + k, L + 4 - k, top + 13 + k, L + 4 - k, () => pick(p.shingle, frac(k * 0.31)));
  for (let y = 0; y < top; y++) if (y % 3 === 1) box(b, -2, y, L + 1, 1, y, L + 1, () => p.wood[2]);
  for (const x of [-3, 2]) box(b, x, 0, L + 1, x, top, L + 1, () => p.woodDark);
  box(b, L + 3, top - 14, 0, L + 3, top + 4, 0, () => p.woodDark);
  box(b, L + 4, top - 12, 0, L + 9, top + 2, 0, (x, y) => (Math.abs(x - L - 6.5) < 1.3 && Math.abs(y - top + 5) < 1.3 ? 0xe8d9a8 : 0x1f7a78));
}

/** a shed: 0 a plank lean-to woodshed, 1 an ice-fishing hut with its stovepipe, 2 a small stilt shed */
function shed(c: Ctx): void {
  const { b, v, p } = c;
  if (v === 0) {
    const roof = (z: number) => 15 - ((z + 9) >> 2);
    box(b, -12, 0, -9, 12, 15, 9, (x, y, z) => (y > roof(z) ? 0 : Math.abs(x) === 12 && Math.abs(z) === 9 ? p.woodDark : pick(p.wood, hi((x + z + 40) >> 1, 5, c.seed))));
    box(b, -3, 0, 9, 3, 9, 9, (x, y) => (Math.abs(x) === 3 || y === 9 ? p.woodDark : DOOR[0]));
    for (let z = -11; z <= 11; z++) box(b, -14, roof(z) + 1, z, 14, roof(z) + 1, z, (x) => pick(p.shingle, frac(((x + 14) >> 3) * 0.37)));
  } else if (v === 1) {
    const RED = [0xa8402e, 0x983a2a];
    box(b, -8, 0, -7, 8, 13, 7, (x, _y, z) => (Math.abs(x) === 8 && Math.abs(z) === 7 ? p.woodDark : RED[((x + z + 20) >> 1) & 1]));
    box(b, -2, 0, 7, 2, 9, 7, (x, y) => (Math.abs(x) === 2 || y === 9 ? p.woodDark : DOOR[0]));
    for (let k = 0; k < 6; k++) box(b, -10, 14 + k, -9 + k, 10, 14 + k, 9 - k, () => pick(p.shingle, 0.4));
    box(b, 4, 14, -3, 5, 24, -2, () => 0x3f3d3c);
    b.glow(5, 6, 8, WARM[0]);
  } else {
    for (const x of [-8, 7]) for (const z of [-7, 6]) box(b, x, 0, z, x + 1, 7, z + 1, () => p.woodDark);
    box(b, -9, 8, -8, 9, 8, 8, (x) => pick(p.wood, frac(((x + 9) >> 2) * 0.37)));
    box(b, -7, 9, -6, 7, 17, 6, (x, _y, z) => (Math.abs(x) === 7 && Math.abs(z) === 6 ? p.woodDark : pick(p.wood, hi((x + 20) >> 1, z, c.seed))));
    for (let k = 0; k < 8; k++) box(b, -9, 18 + k, -8 + k, 9, 18 + k, 8 - k, () => pick(p.thatch, frac(k * 0.37)));
    for (let y = 0; y < 8; y++) if (y % 3 === 1) box(b, -2, y, 9 + ((7 - y) >> 2), 2, y, 9 + ((7 - y) >> 2), () => p.wood[2]);
  }
}

/** a road lamp: 0 a paper lantern hanging off a post, 1 a violet crystal on a stone post (twilight) */
function roadlamp(c: Ctx): void {
  const { b, v, p } = c;
  if (v === 0) {
    box(b, -1, 0, -1, 0, 20, 0, (_x, y) => (y < 2 ? p.stoneDark : p.wood[1]));
    box(b, 1, 19, -1, 5, 19, 0, () => p.woodDark);
    box(b, 3, 18, -1, 4, 18, 0, () => 0x3f3d3c);
    for (let y = 12; y <= 17; y++)
      for (let z = -2; z <= 1; z++)
        for (let x = 2; x <= 5; x++) {
          if (y === 12 || y === 17) b.set(x, y, z, 0x2a2624);
          else b.glow(x, y, z, (y === 14 || y === 15) && (x === 2 || x === 5 || z === -2 || z === 1) ? 0xf0a050 : WARM[0]);
        }
  } else {
    box(b, -2, 0, -2, 1, 1, 1, () => p.stoneDark);
    box(b, -1, 2, -1, 0, 11, 0, (_x, y) => band(p.stone, y, 0.3, 2));
    const GV = [0xd9b8ff, 0xc89cff, 0xb48cf0];
    shard(b, [-0.5, 12, -0.5], [0.1, 1, 0.05], 8, 1.8, 0.45, () => 0x8e5fd0, (_x, y) => pick(GV, frac(y * 0.21)));
  }
}

/** a scarecrow in a field: a cross of poles, a shirt, a straw hat (0 indigo, 1 faded red) */
function scarecrow(c: Ctx): void {
  const { b, v, p } = c;
  const SHIRT = [[0x3a4a7a, 0x2e3c66], [0xa8503a, 0x96442e]][v];
  box(b, 0, 0, 0, 0, 13, 0, () => p.woodDark);
  box(b, -5, 10, 0, 5, 10, 0, () => p.woodDark);
  box(b, -3, 6, -1, 3, 9, 1, (x, y) => (y === 6 ? 0x8a6a3a : SHIRT[(x + y) & 1]));
  box(b, -1, 11, -1, 1, 13, 1, () => 0xd8c8a0);
  box(b, -3, 14, -3, 3, 14, 3, () => p.thatch[0]);
  box(b, -1, 15, -1, 1, 15, 1, () => p.thatch[1]);
  for (const x of [-6, 6]) box(b, x, 9, 0, x, 10, 0, () => p.thatch[2]);
}

/** an orchard tree: a short round crown with fruit (0 apples, 1 persimmons) */
function fruittree(c: Ctx): void {
  const { b, v, p } = c;
  const H = [34, 38][v];
  const R = Math.round(H * 0.36), RY = Math.round(H * 0.26);
  const { cy } = broadleaf(c, H, R, RY, 5, 1.6, p.leaf, p.leafDark, 0.5);
  if (!p.leaf) return;
  const FRUIT = v === 0 ? [0xc8302a, 0xd8482a] : [0xe8782a, 0xf08a32];
  for (const [x, y, z, col] of b.cells()) {
    if (y < cy - RY || col === p.bark || col === p.barkDark) continue;
    if (b.any(x, y + 1, z) && b.any(x + 1, y, z) && b.any(x - 1, y, z) && b.any(x, y, z + 1) && b.any(x, y, z - 1)) continue;
    if (hi(x, y, z, c.seed) < 0.07) b.set(x, y, z, pick(FRUIT, hi(x, y, c.seed + 1)));
  }
}

// ---------------------------------------------------------------- W: the open world's landscape set pieces

/** a clump of bamboo culms (single or 2x2 grains) with pale node rings and leaf tufts up the top half */
function bamboo(c: Ctx): void {
  const { b, v, p, r } = c;
  const look = p.look;
  const n = [8, 9, 6][v];
  const H = [52, 62, 44][v];
  const CULM = look === 'charred' ? [0x2a2724, 0x33302c] : look === 'desert' ? [0xa8a462, 0x9a9858] : look === 'autumn' ? [0x8a9a44, 0x98a64c, 0x7e8e3e]
    : look === 'snow' ? [0x5a8444, 0x668e4a] : [0x6a9a3c, 0x78a844, 0x5e8c36];
  const NODE = look === 'charred' ? 0x161412 : look === 'desert' ? 0xccc490 : 0xb4c47a;
  const LEAF = look === 'charred' ? null : look === 'desert' ? [0xa8a462, 0x9c9858, 0xb4ae6c] : look === 'autumn' ? [0xb4b04a, 0xc8bc56, 0xa0a040]
    : look === 'snow' ? [0x4a7440, 0x568048] : [0x7cae48, 0x8cbc52, 0x6c9e40];
  const LEAFD = look === 'desert' ? 0x86824a : look === 'autumn' ? 0x8a8636 : look === 'snow' ? 0x3a5e34 : 0x557e34;
  for (let k = 0; k < n; k++) {
    const a = r(k) * TAU, d = Math.sqrt(r(20 + k)) * (n > 8 ? 6 : 4.5);
    const bx = Math.round(Math.cos(a) * d), bz = Math.round(Math.sin(a) * d);
    const h = Math.round(H * (0.72 + r(30 + k) * 0.28));
    const thick = k % 3 === 0;
    const la = a + (r(40 + k) - 0.5) * 0.8, lean = 3 + r(50 + k) * 6;
    const seg6 = 6 + (k & 1);
    const col = CULM[k % CULM.length];
    const at = (y: number): [number, number] => {
      const t = y / h;
      return [Math.round(bx + Math.cos(la) * lean * t * t), Math.round(bz + Math.sin(la) * lean * t * t)];
    };
    for (let y = 0; y < h; y++) {
      const [x, z] = at(y);
      const cc = y % seg6 === seg6 - 1 ? NODE : col;
      if (thick && y < h * 0.8) box(b, x, y, z, x + 1, y, z + 1, () => cc);
      else b.set(x, y, z, cc);
    }
    if (!LEAF) continue;
    // leaf sprays on short twigs, alternating sides: flat drooping blades in one layer; a spray at the tip
    const tint = r(60 + k);
    const spray = (x0: number, y0: number, z0: number, a0: number, len: number, lc: number) => {
      for (const da of [-0.4, 0.4]) {
        const a = a0 + da, ca = Math.cos(a), sa = Math.sin(a);
        for (let t = 1; t <= len; t++) {
          const yy = y0 + (t > len * 0.6 ? -1 : 0);
          const w = Math.sin((Math.PI * t) / (len + 1)) * 1.1;
          for (let q = -1; q <= 1; q++) if (Math.abs(q) <= w + 0.2) b.set(x0 + ca * t - sa * q, yy, z0 + sa * t + ca * q, t > len * 0.6 ? LEAFD : lc);
        }
      }
    };
    for (let y = Math.round(h * 0.45), s = 0; y < h - 3; y += 9 + (s % 2), s++) {
      const [x, z] = at(y);
      const ta = la + (s % 2 ? 1.9 : -1.9) + (r(70 + k * 9 + s) - 0.5);
      const tl = 2 + r(80 + k * 9 + s) * 2;
      const tx = x + Math.cos(ta) * tl, tz = z + Math.sin(ta) * tl;
      seg(b, [x, y, z], [tx, y + 1, tz], 0, () => col);
      spray(tx, y + 1, tz, ta, 4, pick(LEAF, frac(tint + s * 0.37)));
    }
    const [x, z] = at(h - 1);
    for (let q = 0; q < 2; q++) spray(x, h, z, la + q * Math.PI, 4, pick(LEAF, tint));
  }
  // fallen leaves and shoots round the clump
  disc(b, 0, 0, 0, n > 8 ? 7 : 5.5, (x, z) => (hi(x, z, c.seed) < 0.45 ? (LEAF ? LEAFD : p.barkDark) : 0));
}

/** a weeping willow: a thick trunk, limbs up into a low dome, two curtains of hanging strands round it */
function willow(c: Ctx): void {
  const { b, v, p, r } = c;
  const look = p.look;
  const H = [62, 70, 56][v];
  const R = [21, 21, 19][v], RY = 9;
  const cy = H - RY - 1;
  const LEAF = look === 'charred' ? null : look === 'autumn' ? [0xd8c04a, 0xc8b040, 0xe2cc62, 0xb8a03a] : look === 'snow' ? [0x6a8a4a, 0x5f8044, 0x749450]
    : look === 'desert' ? [0xa8a870, 0x9c9a62, 0xb2b07a] : [0x8fae4a, 0x9cba56, 0x82a244, 0xa8c462];
  const DARK = look === 'autumn' ? 0x9a8430 : look === 'snow' ? 0x4a6638 : look === 'desert' ? 0x7a7850 : 0x5f7a34;
  const TIP = look === 'autumn' ? 0xeedc86 : look === 'snow' ? 0x86a062 : look === 'desert' ? 0xc4c08e : 0xb8d278;
  const BARK = look === 'charred' ? p.bark : look === 'desert' ? 0x7a6c58 : 0x4e4234;
  const BARKD = look === 'charred' ? p.barkDark : look === 'desert' ? 0x665a48 : 0x3c3228;
  const T = Math.round(H * 0.45);
  const lean: [number, number] = [(r(1) - 0.5) * 4, (r(2) - 0.5) * 4];
  const off = (y: number): [number, number] => [lean[0] * Math.min(1, y / T), lean[1] * Math.min(1, y / T)];
  stem(b, 0, T + 2, (y) => (y < 3 ? 3.8 : y < T * 0.5 ? 3 : 2.5), (y) => (y % 8 === 5 ? BARKD : BARK), off);
  const [tx, tz] = off(T);
  // limbs: up and out to under the dome
  const nl = 5;
  const ends: [number, number, number][] = [];
  for (let k = 0; k < nl; k++) {
    const a = (k / nl) * TAU + r(10 + k) * 0.9;
    const m = [tx + Math.cos(a) * R * 0.35, T + (cy - T) * 0.6, tz + Math.sin(a) * R * 0.35];
    const e: [number, number, number] = [tx + Math.cos(a) * R * 0.62, cy + 1, tz + Math.sin(a) * R * 0.62];
    seg(b, [tx, T, tz], m, 1.2, () => BARK);
    seg(b, m, e, 0.6, () => BARK);
    ends.push(e);
  }
  if (!LEAF) {
    // charred: the limbs' ends droop as bare dark whips
    for (const [k, e] of ends.entries())
      for (let s = 0; s < 3; s++) {
        const a = r(200 + k * 3 + s) * TAU;
        const x = Math.round(e[0] + Math.cos(a) * 4), z = Math.round(e[2] + Math.sin(a) * 4);
        seg(b, e, [x, e[1] + 2, z], 0, () => BARKD);
        box(b, x, Math.round(e[1] - 10 - r(210 + k * 3 + s) * 12), z, x, Math.round(e[1] + 1), z, () => BARKD);
      }
    return;
  }
  // the crown: a main dome and three lower side lumps (in 3-grain layers, flat underneath)
  const ph = r(3) * TAU, tint = r(4);
  const lumps: [number, number, number, number][] = [[tx, tz, R * 0.78, cy + 2]];
  for (let k = 0; k < 3; k++) {
    const a = ph + (k / 3) * TAU + r(20 + k) * 0.8;
    lumps.push([tx + Math.cos(a) * R * 0.42, tz + Math.sin(a) * R * 0.42, R * (0.55 + r(30 + k) * 0.1), cy - 2 - Math.round(r(40 + k) * 4)]);
  }
  const domeTop = (x0: number, z0: number) => {
    const x = Math.floor(x0 / 2) * 2 + 0.5, z = Math.floor(z0 / 2) * 2 + 0.5; // 2x2 tufts: half the outline steps
    let t = -1;
    for (const [lx, lz, lr, ly] of lumps) {
      const d = Math.hypot(x - lx, z - lz) / lr;
      if (d <= 1) t = Math.max(t, ly + RY * Math.sqrt(1 - d * d) * (0.9 + 0.2 * vnoise(x / 8, 0, z / 8, c.seed)));
    }
    return t < 0 ? -1 : Math.floor(t / 3) * 3 + 2;
  };
  const under = (top: number) => Math.min(top - 3, cy - 6); // a flat underside (nobody sees bottom faces)
  const ri = R + 2;
  const X0 = Math.round(tx), Z0 = Math.round(tz);
  for (let z = -ri; z <= ri; z++)
    for (let x = -ri; x <= ri; x++) {
      const top = domeTop(X0 + x, Z0 + z);
      if (top >= 0) for (let y = under(top); y <= top; y++) b.set(X0 + x, y, Z0 + z, y < top - 2 ? DARK : pick(LEAF, frac(Math.floor(top / 3) * 0.37 + tint)));
    }
  // the curtain: vertical strands (one colour each, a few light tips) from the crown's rim down to a scalloped hem,
  // a second shorter curtain under the main dome
  const rim = (x: number, z: number, w: number) => {
    if (domeTop(x, z) < 0) return false;
    for (const [dx, dz] of [[w, 0], [-w, 0], [0, w], [0, -w]]) if (domeTop(x + dx, z + dz) < 0) return true;
    return false;
  };
  const [mx, mz, mr] = lumps[0];
  for (let z = -ri; z <= ri; z++)
    for (let x = -ri; x <= ri; x++) {
      const xx = X0 + x, zz = Z0 + z;
      const dm = Math.hypot(xx - mx, zz - mz) / mr;
      const outer = rim(xx, zz, 1), inner = !outer && dm > 0.62 && dm <= 0.72;
      if (!outer && !inner) continue;
      if (hi(xx, zz, c.seed) < 0.1) continue; // a gap between strands
      const top = domeTop(xx, zz);
      const ang = Math.atan2(zz - tz, xx - tx);
      const hem = Math.round(H * 0.2 + (inner ? 8 : 0) + 7 * Math.abs(Math.sin(ang * 3 + ph)) + hi(zz >> 1, xx >> 1, c.seed + 1) * 6);
      const col = pick(LEAF, hi(xx >> 1, zz >> 1, c.seed + 2));
      const tip = hi(xx, zz, c.seed + 3) < 0.18 ? 2 : -1;
      for (let y = hem; y < under(top); y++) b.set(xx, y, zz, y <= hem + tip ? TIP : col);
    }
}

/** a roadside way-stone: 0 a weathered post with a carved panel and a cap, 1 a stacked-stone marker under a little roof */
function waystone(c: Ctx): void {
  const { b, v, p } = c;
  const CARVE = p.look === 'charred' ? 0x1a1816 : dim(p.stoneDark, 0.6);
  const mossy = p.look === 'plain' || p.look === 'autumn' || p.look === 'dusk';
  // glyphs 3 wide x 3 high, rows top to bottom (bit 2 = left grain)
  const GLYPH = [[7, 2, 5], [2, 7, 2], [5, 7, 5], [7, 5, 7], [4, 7, 1], [7, 1, 6], [2, 5, 7], [6, 3, 6]];
  const carved = (x: number, y: number, y0: number, s: number) => {
    const ch = Math.floor((y0 - y) / 4), row = (y0 - y) % 4;
    if (row === 3) return false; // the space between characters
    const g = GLYPH[Math.floor(hi(ch, s, c.seed) * GLYPH.length)];
    return ((g[row] >> (1 - x)) & 1) === 1;
  };
  if (v === 0) {
    box(b, -3, 0, -3, 3, 0, 2, () => p.stoneDark);
    box(b, -2, 1, -2, 2, 8, 1, (x, y, z) => {
      const corner = Math.abs(x) === 2 && (z === -2 || z === 1);
      if (corner && (y === 8 || hi(x, y, z, c.seed) < 0.2)) return 0; // worn edges
      if (mossy && (y === 1 || (y === 2 && hi(x, z, c.seed + 1) < 0.5))) return p.moss;
      if (z === 1 && Math.abs(x) <= 1 && y >= 2 && y <= 7) return 0; // the panel, sunk one grain
      if (z === 0 && Math.abs(x) <= 1 && y >= 2 && y <= 7) return carved(x, y, 7, 0) ? CARVE : pick(p.stone, 0.95);
      return band(p.stone, y, 0.3, 3);
    });
    box(b, -3, 9, -3, 3, 9, 2, () => p.stoneDark);
    box(b, -2, 10, -2, 2, 10, 1, () => pick(p.stone, 0.6));
    if (mossy) b.tops(9, (x, y, z) => (hi(x, y, z, c.seed + 2) < 0.35 ? p.moss : 0));
    return;
  }
  // stacked flat stones, an upright with a carved face and a red bib, a little gable roof on two sticks
  box(b, -4, 0, -3, 4, 1, 3, (x, y) => (y === 1 ? pick(p.stone, 0.2) : p.stoneDark));
  box(b, -3, 2, -2, 3, 3, 2, (x, y) => (y === 3 ? pick(p.stone, 0.7) : pick(p.stone, 0.45)));
  box(b, -2, 4, -1, 2, 10, 1, (x, y, z) => {
    if (Math.abs(x) === 2 && y === 10) return 0;
    if (z === 1 && Math.abs(x) <= 1 && y >= 7 && y <= 9) return carved(x, y, 9, 1) ? CARVE : pick(p.stone, 0.95);
    return band(p.stone, y, 0.6, 3);
  });
  const BIB = dim(0xb8402e, p.cloth);
  box(b, -2, 5, 2, 2, 6, 2, (x, y) => (y === 5 && Math.abs(x) === 2 ? 0 : BIB));
  for (const x of [-4, 4]) box(b, x, 2, -2, x, 11, -2, () => p.woodDark);
  for (let k = 0; k < 3; k++) box(b, -5, 12 + k, -3 + k, 5, 12 + k, 3 - k, () => (k === 2 ? p.woodDark : pick(p.shingle, frac(k * 0.37))));
  if (mossy) b.tops(1, (x, y, z) => (y < 4 && hi(x, y, z, c.seed + 3) < 0.4 ? p.moss : 0));
}

/** a shrine gate: two round posts, a tie beam, a double top beam curving up at the ends (0 vermilion, 1 stone, 2 timber) */
function shrinegate(c: Ctx): void {
  const { b, v, p } = c;
  const look = p.look;
  const VERM = look === 'charred' ? 0x3a1e18 : look === 'desert' ? 0xb8604a : 0xc8452c;
  const BLACK = look === 'charred' ? 0x141210 : 0x2a2624;
  const STONE = (y: number) => band(p.stone, y, 0.15, 3);
  const post = (y: number) => (v === 0 ? (y < 6 ? BLACK : VERM) : v === 1 ? STONE(y) : y < 4 ? p.woodDark : p.wood[1]);
  const beam = (y: number) => (v === 0 ? VERM : v === 1 ? STONE(y) : p.wood[0]);
  const top = v === 0 ? BLACK : v === 1 ? p.stoneDark : p.woodDark;
  const PX = 12, W = 18;
  for (const px of [-PX, PX]) {
    for (let y = 0; y < 2; y++) disc(b, px, 0, y, 3.2, () => p.stoneDark);
    for (let y = 2; y < 35; y++) disc(b, px, 0, y, 2, () => post(y));
    if (v === 0) disc(b, px, 0, 30, 2.3, () => BLACK); // a black band under the beams
  }
  // the tie beam (it runs through the posts and out a little)
  box(b, -PX - 4, 25, -1, PX + 4, 27, 1, (_x, y) => beam(y));
  // the centre strut, or a framed plaque (vermilion gate)
  if (v === 0) box(b, -3, 28, -1, 3, 33, 0, (x, y) => (Math.abs(x) === 3 || y === 28 || y === 33 ? BLACK : y > 29 && y < 32 && x === 0 ? 0xd9b45a : 0x3a3230));
  else box(b, -1, 28, -1, 1, 32, 0, (_x, y) => beam(y));
  // the double top beam: the lower one in the post colour, the upper one (and its lifted ends) dark
  for (let x = -W; x <= W; x++) {
    const lift = Math.round(3.2 * Math.pow(Math.abs(x + 0.5) / (W + 0.5), 3));
    box(b, x, 33 + lift, -1, x, 34 + lift, 1, (_x, y) => beam(y));
    box(b, x, 35 + lift, -2, x, 36 + lift, 2, () => top);
  }
  if (v === 1 && (look === 'plain' || look === 'autumn' || look === 'dusk')) b.tops(20, (x, y, z) => (vnoise(x / 3, y / 3, z / 3, c.seed) > 0.6 ? p.moss : 0));
}

/** a timber lookout tower: four splayed legs, girts and cross braces, a railed platform at ~7 m, a shingled roof, a ladder up the +z side (1: lower, with an alarm bell) */
function watchtower(c: Ctx): void {
  const { b, v, p } = c;
  const top = v ? 50 : 56;
  const B = 15, T = 10;
  const o = (y: number) => B - ((B - T) * y) / top;
  for (const sx of [-1, 1])
    for (const sz of [-1, 1])
      for (let y = 0; y < top; y++) {
        const x = Math.round(sx * o(y) - (sx > 0 ? 1 : 0)), z = Math.round(sz * o(y) - (sz > 0 ? 1 : 0));
        box(b, x, y, z, x + 1, y, z + 1, () => (y % 16 === 15 ? p.woodDark : p.wood[1]));
      }
  const lv = [0, 18, 36, top];
  for (let i = 1; i < lv.length - 1; i++) {
    const y = lv[i], e = Math.round(o(y));
    box(b, -e, y, -e, e - 1, y, -e, () => p.woodDark);
    box(b, -e, y, e - 1, e - 1, y, e - 1, () => p.woodDark);
    box(b, -e, y, -e, -e, y, e - 1, () => p.woodDark);
    box(b, e - 1, y, -e, e - 1, y, e - 1, () => p.woodDark);
  }
  // X braces on the four sides of the two lower bays
  for (let i = 0; i < 2; i++) {
    const y0 = lv[i] + 1, y1 = lv[i + 1] - 1, e0 = o(y0) - 0.5, e1 = o(y1) - 0.5;
    for (const s of [-1, 1]) {
      seg(b, [-e0, y0, s * e0], [e1, y1, s * e1], 0, () => p.woodDark);
      seg(b, [e0, y0, s * e0], [-e1, y1, s * e1], 0, () => p.woodDark);
      seg(b, [s * e0, y0, -e0], [s * e1, y1, e1], 0, () => p.woodDark);
      seg(b, [s * e0, y0, e0], [s * e1, y1, -e1], 0, () => p.woodDark);
    }
  }
  // the platform, its railing (an opening over the ladder) and the roof on four corner posts
  const P = T + 3;
  box(b, -P, top, -P, P - 1, top + 1, P - 1, (x, y) => (y === top ? p.woodDark : pick(p.wood, frac(((x + 40) >> 2) * 0.37))));
  box(b, -P, top + 2, -P, P - 1, top + 8, P - 1, (x, y, z) => {
    const edge = x === -P || x === P - 1 || z === -P || z === P - 1;
    if (!edge) return 0;
    if (z === P - 1 && x >= -3 && x <= 2) return 0;
    const u = z === -P || z === P - 1 ? x : z;
    return y === top + 8 || y === top + 4 || ((u + 40) % 6 === 0) ? p.woodDark : 0;
  });
  for (const x of [-P, P - 1]) for (const z of [-P, P - 1]) box(b, x, top + 2, z, x, top + 16, z, () => p.woodDark);
  for (let k = 0; k < 10; k++) box(b, -P - 2 + k, top + 17 + k, -P - 2 + k, P + 1 - k, top + 17 + k, P + 1 - k, () => (k === 0 ? p.woodDark : pick(p.shingle, frac(k * 0.31))));
  box(b, -1, top + 27, -1, 0, top + 28, 0, () => p.woodDark);
  // the ladder: two rails leaning in to the platform's edge, rungs every 3 grains
  for (let y = 0; y < top + 2; y++) {
    const z = Math.round(B + 2 - ((B + 2 - P) * y) / (top + 1));
    for (const x of [-3, 2]) b.set(x, y, z, p.woodDark);
    if (y % 3 === 1) box(b, -2, y, z, 1, y, z, () => p.wood[2]);
  }
  if (v === 1) {
    // an alarm bell under the roof
    const BRONZE = p.look === 'charred' ? [0x3a3430, 0x2e2a26] : [0x8a6a3a, 0x7a5c32];
    box(b, -1, top + 14, -1, 0, top + 16, 0, () => p.woodDark);
    for (let y = top + 8; y < top + 14; y++) disc(b, -0.5, -0.5, y, y < top + 10 ? 2.6 : y < top + 12 ? 2.1 : 1.6, () => BRONZE[y === top + 8 ? 1 : 0]);
  }
}

/** a wooden jetty along +z from the shore (the anchor): a plank deck 0.4 m up on piles, mooring posts (1: a boat tied alongside) */
function dock(c: Ctx): void {
  const { b, v, p } = c;
  const Z0 = -6, Z1 = 73;
  const WET = p.look === 'charred' ? 0x1e1a17 : 0x3e3428;
  const ROPE = p.look === 'charred' ? 0x4a4440 : 0xc8b080;
  // the shore end: a stone footing
  box(b, -11, -6, Z0, 10, 1, Z0 + 4, (x, y, z) => course(p, x + z, y, c.seed));
  // piles in pairs every 2 m, stringers along z, cross planks on top
  for (let z = 8; z <= Z1 - 1; z += 16) for (const x of [-10, 8]) box(b, x, -8, z, x + 1, 1, z + 1, (_x, y) => (y < -1 ? WET : p.woodDark));
  for (const x of [-9, 7]) box(b, x, 1, Z0, x + 1, 1, Z1, () => p.woodDark);
  for (let z = Z0; z <= Z1; z += 2) {
    if (z > 20 && hi(z, 1, c.seed) < 0.05) continue; // a missing plank
    const col = pick(p.wood, hi(z, 2, c.seed));
    box(b, -10, 2, z, 9, 2, Math.min(z + 1, Z1), () => col);
  }
  // mooring posts at the far end (and halfway), a rope wrap round each
  for (const [x, z] of [[-11, Z1 - 1], [10, Z1 - 1], [10, 40]]) box(b, x, -8, z, x, 7, z, (_x, y) => (y === 5 ? ROPE : y < -1 ? WET : p.woodDark));
  if (v === 1) {
    // a small boat lying alongside (+x), tied to the halfway post
    const L = 12, W = 4, cz = 46, cx = 16;
    for (let t = -L; t <= L; t++)
      for (let y = 0; y < 4; y++)
        for (let w = -W - 1; w <= W + 1; w++) {
          const e = Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(t) / (L + 0.5), t > 0 ? 2.2 : 3)));
          const hw = W * e * (0.55 + 0.45 * (y / 3)) + 0.4;
          if (Math.abs(w) > hw || (y === 0 && Math.abs(t) > L - 2)) continue;
          const shell = y === 0 || Math.abs(w) > hw - 1.2 || Math.abs(t) >= L - 1;
          if (!shell) continue;
          b.set(cx + w, y - 3, cz + t, y === 3 ? p.woodDark : pick(p.wood, frac(y * 0.37 + 0.2)));
        }
    box(b, cx - 2, -1, cz - 3, cx + 2, -1, cz - 3, () => p.wood[2]);
    seg(b, [10, 5, 40], [cx, 0, cz + L - 2], 0, () => ROPE);
  }
  b.rooted = true;
}

/** a rock outcrop with a dark cave mouth facing +z: terraced stone, receding darker rings inside, moss on top */
function cavemouth(c: Ctx): void {
  const { b, v, p } = c;
  const W = [31, 32, 27][v], D = 16, H = [48, 46, 42][v], zf = 14;
  const w0 = [11, 13, 9][v], hc0 = [24, 27, 20][v], K = 14;
  const front = (x: number) => zf + Math.round((vnoise(x / 6, 3, 0, c.seed) - 0.5) * 4) - (Math.abs(x) > w0 + 3 ? Math.round(Math.max(0, Math.abs(x) - w0 - 3) * 0.25) : 0);
  for (let z = -D - 4; z <= zf + 3; z++)
    for (let x = -W - 5; x <= W + 5; x++) {
      if (z > front(x)) continue;
      const ex = x / (W * (0.85 + 0.25 * vnoise(x / 7, 0, z / 7, c.seed))), ez = z < 0 ? -z / D : 0;
      const d = Math.hypot(ex, ez);
      if (d > 1) continue;
      // a craggy mass with a higher crag off to one side (by variant)
      const crag = Math.exp(-(((x - (v === 1 ? -10 : 12)) / 9) ** 2) - ((z + 4) / 8) ** 2);
      const rough = 0.64 + 0.3 * vnoise(x / 8, 1, z / 8, c.seed + 1) + 0.08 * vnoise(x / 4, 2, z / 4, c.seed + 2);
      const h = H * (Math.pow(1 - d * d, 0.5) * rough + 0.22 * crag);
      const hq = Math.max(3, Math.round(h / 3) * 3);
      // one colour per column (its sides are one quad each) by its height: the cliffs streak, each ledge's top is one tone
      const col = pick(p.stone, frac((hq / 3) * 0.37 + c.seed * 0.01));
      for (let y = 0; y < hq; y++) b.set(x, y, z, col);
    }
  // the mouth: an arch shrinking a grain every 4 grains in, carved from just past the face
  const inside = (x: number, y: number, k: number) => {
    const w = w0 - Math.floor(k / 4), hc = hc0 - Math.floor(k / 4) * 1.5;
    if (y < 1 || Math.abs(x) > w) return false;
    return y <= hc - w || Math.hypot(x, y - (hc - w)) <= w + 0.3;
  };
  const DEEP = [p.stoneDark, dim(p.stoneDark, 0.55), dim(p.stoneDark, 0.35), 0x121110];
  const depthCol = (k: number) => DEEP[Math.min(3, Math.floor(k / 4))];
  const zIn = zf + 3;
  for (let k = 0; k <= K + 3; k++)
    for (let y = 1; y < hc0 + 1; y++)
      for (let x = -w0; x <= w0; x++) if (inside(x, y, k) && k <= K) b.set(x, y, zIn - k, 0);
  // darken the walls, floor and back of the hollow by how deep they are
  for (let k = 0; k <= K + 1; k++) {
    const z = zIn - k;
    for (let y = 0; y <= hc0 + 1; y++)
      for (let x = -w0 - 1; x <= w0 + 1; x++) {
        if (!b.get(x, y, z)) continue;
        const near = inside(x, y, k) || inside(x - 1, y, k) || inside(x + 1, y, k) || inside(x, y - 1, k) || inside(x, y + 1, k) || (k > 0 && inside(x, y, k - 1));
        if (near) b.set(x, y, z, k > K ? 0x0c0b0a : depthCol(k));
      }
  }
  // boulders at the foot, vines over the lip, moss on top
  for (const s of [-1, 1]) {
    const col = pick(p.stone, 0.3 + s * 0.2);
    const bx = s * (w0 + 7);
    box(b, bx - 3, 0, zf + 1, bx + 3, 4, zf + 6, (x, y, z) => (y === 4 && (Math.abs(x - bx) === 3 || z === zf + 1 || z === zf + 6) ? 0 : y > 2 && Math.abs(x - bx) === 3 && (z === zf + 1 || z === zf + 6) ? 0 : col));
  }
  if (p.ivy) {
    const ivy = p.ivy;
    for (let x = -w0 - 4; x <= w0 + 4; x++) {
      if (hi(x, 7, c.seed) > 0.4) continue;
      const zt = front(x);
      let ytop = -1;
      for (let y = H; y > hc0; y--) if (b.get(x, y, zt)) { ytop = y; break; }
      if (ytop < 0) continue;
      const len = 4 + Math.floor(hi(x, 8, c.seed) * 10);
      box(b, x, Math.max(hc0 - 2, ytop - len), zt + 1, x, ytop, zt + 1, (_x, y) => band(ivy, y, 0.3, 4));
    }
  }
  if (p.look === 'plain' || p.look === 'autumn' || p.look === 'dusk') b.tops(Math.round(H * 0.4), (x, y, z) => (vnoise(x / 9, y / 8, z / 9, c.seed + 4) > 0.42 ? (y > H * 0.7 ? p.grass[0] : p.moss) : 0));
}

/**
 * a waterfall over a plunge pool (the anchor: the foot of the drop; +z downstream, the cliff behind at -z): 6 / 10 / 14 m.
 * The stream runs in over the lip and curls down as a layered curtain: a deep-blue back sheet against the cliff, the
 * main sheet, white strands that arc forward as they fall (the worldscenery flow material scrolls streaks down it),
 * spray where it strikes each ledge; at the foot a churning foam mound, a broken foam ring round the pool and mist
 * puffs drifting up and out over the pool (wider than the body: only above body height, scenery_feet.json unchanged)
 */
function waterfall(c: Ctx): void {
  const { b, v, p } = c;
  const look = p.look;
  const H = [48, 80, 112][v], HW = [12, 13, 14][v];
  const WATER = look === 'snow' ? [0xc4e0ec, 0xb2d4e4, 0xd6eaf2] : look === 'charred' ? [0x6e7e88, 0x7c8c96, 0x62727c]
    : look === 'dusk' ? [0x6e9cc4, 0x5e8cb8, 0x82acd0] : [0x8fc6e2, 0x7ab8dc, 0xa6d4ec];
  const DEEP = look === 'charred' ? [0x4e5c66, 0x566470] : look === 'dusk' ? [0x46709c, 0x3e6690] : [0x4f8fb8, 0x5a9cc4];
  const STREAK = look === 'charred' ? [0xa8b4ba, 0x96a2a8] : [0xe4f4fb, 0xcfeaf6];
  const GLOW = look === 'dusk' ? 0xc8e8ff : 0xf2fbff;
  const FOAM = look === 'charred' ? [0xb4bcc0, 0xa4acb0] : [0xf2f8fa, 0xe2eef4];
  const MIST = look === 'charred' ? [0x9aa4a8, 0x8e989c] : look === 'dusk' ? [0xdce6f2, 0xccd8e8] : [0xeef6fa, 0xe0eef6];
  // the body-height extents scenery_feet.json holds (grains): x from -XL to XR, z within ±9
  const [XL, XR] = [[17, 17], [18, 18], [17, 18]][v], ZB = 9, BODY = 12;
  // ledges part way down (the taller falls): the sheet steps out 2 grains under each, with spray where it strikes
  const ledges = [[], [Math.round(H * 0.52)], [Math.round(H * 0.36), Math.round(H * 0.68)]][v];
  const zo = (y: number) => ledges.reduce((o, ly) => o + (y < ly ? 2 : 0), 0) - (v ? 2 : 0);
  const bulge = 2 + v;
  for (let x = -HW - 3; x < HW + 3; x++) {
    const s = hi(x, 1, c.seed);
    const water = pick(WATER, hi(x >> 1, 2, c.seed));
    const strand = hi(x >> 1, 5, c.seed) < 0.42; // the white strands' columns (in pairs: they read at 20 m)
    // streak runs: each column switches between water and a white streak a few times down its height
    const colAt = (y: number) => (vnoise(x * 0.7, y / 14, 0, c.seed + 5) < 0.18 + s * 0.3 ? STREAK[x & 1] : water);
    const xs = Math.min(x + HW, HW - 1 - x); // grains from the sheet's edge (< 0: the fan at the foot)
    const fanTop = xs >= 0 ? H : Math.round(H * 0.2 * (1 + xs / 3.5)); // the sheet fans out over the lowest fifth
    const top = Math.min(fanTop, H) - 1 - (xs >= 0 && xs < 2 ? Math.round((2 - xs) * 2 + s * 3) : 0);
    if (top < 1) continue;
    for (let y = 0; y <= top; y++) {
      if (xs < 2 && vnoise(x, y / 5, 0, c.seed + 3) < 0.3) continue; // the frayed edges
      const col = colAt(y);
      const o = zo(y);
      // the back sheet (deep blue, against the cliff) and the main sheet
      b.set(x, y, o - 2, pick(DEEP, hi(x >> 1, 3, c.seed)));
      for (let z = -1; z <= 1; z++) b.set(x, y, z + o, col);
      // the front strands arc out as they fall (the water leaves the lip with some speed)
      if (strand && xs >= 1) {
        const f = o + 2 + Math.round(bulge * ((top - y) / top) ** 1.5);
        if (y < top - 3) for (let z = o + 2; z <= f; z++) b.set(x, y, z, STREAK[x & 1]);
      }
      // a few bright streak runs on the front face glow (it reads in shade)
      if (xs >= 0 && s < 0.09 && y > 4 && vnoise(x, y / 9, 1, c.seed + 4) > 0.56) b.glow(x, y, 1 + o, GLOW);
    }
    if (xs < 0) continue;
    // the stream running in over the lip from behind, curling over the edge
    for (let z = zo(top) - 7; z <= zo(top) + 2; z++) {
      b.set(x, top, z, z > zo(top) ? colAt(top) : water);
      if (z > zo(top) - 2) b.set(x, top - 1, z, colAt(top - 1));
    }
    for (const ly of ledges)
      for (let y = ly - 2; y <= ly + 1; y++)
        for (let z = zo(ly) + 1; z <= zo(ly - 1) + 3; z++) if (vnoise(x / 2.5, y / 2, z / 2, c.seed + 7) < 0.72 - Math.abs(y - ly + 0.5) * 0.14) b.set(x, y, z, FOAM[0]);
  }
  // the foot: a churning foam mound where the sheet lands, open pool water, a broken foam ring round it
  for (let z = -ZB; z <= ZB; z++)
    for (let x = -XL; x <= XR; x++) {
      const d = Math.hypot(x / (x < 0 ? XL : XR), z / ZB);
      const n = vnoise(x / 3, 0, z / 3, c.seed);
      if (d > 1) continue;
      let hf = 0;
      if (d < 0.5 + 0.15 * (n - 0.5)) hf = Math.max(1, Math.round((0.6 - d) * 8 + vnoise(x / 3, 1, z / 3, c.seed + 1) * 3));
      else if (d > 0.8 + 0.08 * (n - 0.5) && n > 0.3) hf = 1 + (n > 0.62 ? 1 : 0);
      for (let y = 0; y < hf; y++) b.set(x, y, z, FOAM[(y + (d > 0.7 ? 1 : 0)) & 1]);
    }
  // the extremes stay where they were (the generator's collision box)
  for (const [x, z] of [[-XL, 0], [XR, 0], [0, -ZB], [0, ZB]]) b.set(x, 0, z, FOAM[1]);
  // spray: puffs low over the foam, mist rising and drifting out over the pool above body height
  for (let k = 0; k < 4; k++) {
    const x = Math.round((c.r(k) - 0.5) * HW * 1.4), z = c.r(10 + k) > 0.5 ? 4 : -2;
    ell(b, x, 5 + k, z, 3, 2.5, 2.5, () => FOAM[0], 0.15, c.seed + k, 4);
  }
  const puffs = 4 + v;
  for (let k = 0; k < puffs; k++) {
    const t = k / (puffs - 1);
    const x = Math.round((c.r(40 + k) - 0.5) * (HW * 2 + 14 + 10 * t));
    const y = 16 + Math.round(t * H * 0.22 + c.r(50 + k) * 4);
    const z = Math.round(2 + c.r(60 + k) * (4 + 6 * t));
    const r = 3.5 + c.r(70 + k) * 2.5 - t;
    ell(b, x, y, z, r * 1.3, r, r, () => MIST[k & 1], 0.15, c.seed + 20 + k, 4);
  }
  // nothing at body height outside the generator's box
  for (const [x, y, z] of b.cells()) if (y >= 0 && y <= BODY && (x < -XL || x > XR || z < -ZB || z > ZB)) b.set(x, y, z, 0);
  for (const [x, y, z] of b.cells(b.gl)) if (y >= 0 && y <= BODY && (x < -XL || x > XR || z < -ZB || z > ZB)) b.gl.delete(key(x, y, z));
}

/** a small footbridge across a stream, along z (the anchor: mid-span at bank level): 0 an arched stone bridge, 1 a flat plank bridge with rope rails */
function stonebridge(c: Ctx): void {
  const { b, v, p } = c;
  const S = 32;
  if (v === 0) {
    const HW = 10, A = 24;
    const deckTop = (z: number) => Math.round(6 * (1 - (z / S) ** 2));
    const intr = (z: number) => (Math.abs(z) < A ? -8 + 10.5 * Math.sqrt(1 - (z / A) ** 2) : -99);
    for (let z = -S; z < S; z++) {
      const zc = z + 0.5, top = deckTop(zc);
      const under = intr(zc);
      const bottom = under > -99 ? Math.ceil(under) : -8;
      for (let y = bottom; y <= top; y++)
        for (let x = -HW; x <= HW; x++) {
          let col: number;
          if (y === top && Math.abs(x) < HW) col = pick(p.stone, hi(x >> 2, z >> 1, c.seed)); // paving
          else if (Math.abs(x) === HW && under > -99 && y < under + 3) {
            const seg = Math.floor(((Math.atan2(y + 8, zc) / Math.PI) * 18)); // voussoirs round the arch
            col = (Math.atan2(y + 8, zc) / Math.PI) * 18 - seg < 0.12 ? p.mortar : pick(p.stone, hi(seg, 3, c.seed));
          } else col = course(p, z, y, c.seed);
          b.set(x, y, z, col);
        }
      // low parapets, end posts a little taller
      const end = Math.abs(zc) > S - 3;
      for (const x of [-HW, HW]) for (let y = top + 1; y <= top + (end ? 4 : 3); y++) b.set(x, y, z, y === top + (end ? 4 : 3) ? p.stoneDark : course(p, z, y, c.seed + 1));
    }
    if (p.look === 'plain' || p.look === 'autumn' || p.look === 'dusk') b.tops(1, (x, y, z) => (Math.abs(x) === HW && vnoise(x, y / 2, z / 3, c.seed + 2) > 0.62 ? p.moss : 0));
  } else {
    const HW = 8;
    const ROPE = p.look === 'charred' ? 0x4a4440 : 0xc8b080;
    // stone footings at the banks, piles in pairs at a third of the span
    for (const s of [-1, 1]) box(b, -HW - 1, -5, s > 0 ? S - 4 : -S, HW, 0, s > 0 ? S - 1 : -S + 3, (x, y, z) => course(p, x + z, y, c.seed));
    for (const z of [-12, 11]) for (const x of [-HW, HW - 1]) box(b, x, -8, z, x + 1, 0, z + 1, (_x, y) => (y < -2 ? 0x3e3428 : p.woodDark));
    for (const x of [-6, 5]) box(b, x, 1, -S, x + 1, 1, S - 1, () => p.woodDark);
    for (let z = -S; z < S; z += 2) {
      const col = pick(p.wood, hi(z, 4, c.seed));
      box(b, -HW, 2, z, HW - 1, 2, z + 1, () => col);
    }
    // rope rails on posts at the ends and the middle, sagging between
    const posts = [-S, -1, S - 1];
    for (const z of posts) for (const x of [-HW, HW - 1]) box(b, x, 3, z, x, 10, z, () => p.woodDark);
    for (let z = -S; z < S; z++) {
      const i = z < -1 ? 0 : 1;
      const za = posts[i], zb = posts[i + 1];
      const t = (z - za) / (zb - za);
      const y = 9 - Math.round(2.5 * Math.sin(Math.PI * t));
      for (const x of [-HW, HW - 1]) if (!b.get(x, y, z)) b.set(x, y, z, ROPE);
    }
  }
  b.rooted = true;
}

/** a junction signpost: arrow boards at different angles on a post under a little roof cap (1: on a stone base, a lantern on a hook) */
function signpost(c: Ctx): void {
  const { b, v, p } = c;
  const BOARD = p.look === 'charred' ? [0x4a423a, 0x3e3630] : [0xd8c09a, 0xc8ae86];
  const INK = 0x2a2420;
  if (v === 1) box(b, -3, 0, -3, 2, 1, 2, () => p.stoneDark);
  box(b, -1, 0, -1, 0, 17, 0, (_x, y) => (y < 2 && v === 0 ? p.woodDark : p.wood[1]));
  const boards = v === 0 ? [{ y: 14, a: 0, L: 11 }, { y: 10, a: 2.356, L: 10 }, { y: 6, a: 4.712, L: 9 }] : [{ y: 14, a: 0.785, L: 11 }, { y: 9, a: 3.927, L: 10 }];
  for (const [i, { y, a, L }] of boards.entries()) {
    const ca = Math.cos(a), sa = Math.sin(a);
    const col = BOARD[i & 1];
    for (let z = -L - 2; z <= L + 2; z++)
      for (let x = -L - 2; x <= L + 2; x++) {
        const dx = x + 0.5, dz = z + 0.5; // from the post's centre
        const u = dx * ca + dz * sa, w = -dx * sa + dz * ca;
        if (u < 0.5 || u > L || Math.abs(w) > 0.62) continue;
        const tip = u > L - 2;
        for (let k = -1; k <= 1; k++) {
          if (tip && k !== 0 && u > L - 2 + (k > 0 ? 0.5 : 0.5)) continue;
          const ink = k === 0 && u > 2 && u < L - 2.5 && hi(Math.round(u), i, c.seed) < 0.5;
          if (!b.get(x, y + k, z)) b.set(x, y + k, z, ink ? INK : col);
        }
      }
  }
  box(b, -3, 18, -3, 2, 18, 2, () => pick(p.shingle, 0.2));
  box(b, -2, 19, -2, 1, 19, 1, () => pick(p.shingle, 0.7));
  box(b, -1, 20, -1, 0, 20, 0, () => p.woodDark);
  if (v === 1) {
    box(b, 1, 5, -1, 3, 5, -1, () => p.woodDark);
    for (let y = 1; y <= 4; y++)
      for (let z = -2; z <= 0; z++)
        for (let x = 2; x <= 4; x++) {
          if (y === 1 || y === 4) b.set(x, y, z, 0x2a2624);
          else b.glow(x, y, z, x === 3 && z === -1 ? WARM[1] : WARM[0]);
        }
  }
}

// ---------------------------------------------------------------- W2: tall landmarks and gathering spots

/** a square cell's ring distance from the anchor (cells -h..h-1 straddle it: 0 the middle four, h-1 the rim) */
const ringOf = (x: number, z: number) => Math.max(Math.abs(x + 0.5), Math.abs(z + 0.5)) - 0.5;
/** a cell's distance along its side of the square from the side's middle */
const alongOf = (x: number, z: number) => Math.min(Math.abs(x + 0.5), Math.abs(z + 0.5)) - 0.5;
/**
 * a colour for grain row y, odd rows a shade darker (lost in the mesher's jitter): every exposed side face is then
 * one grain high and merges along its face (sideRuns), so a big plain wall costs a quad per row, not one per column
 */
const rowTone = (col: number, y: number) => (y & 1 ? dim(col, 0.965) : col);

/**
 * a square hip roof as a heightfield: from the eave line (ring E-1, at y0) curving up R grains to ring W (flat inside it),
 * the corners swept up L grains at the eave. Solid from a flat underside a grain under y0 (the sweep lifted with it;
 * down to y0 - 2 inside ring `solidIn`), in `body` row tones by row + ring (a ring's top faces then run along it on
 * all four sides). top(x, z, y) colours a column's top grain (0: leave the column out); the eave line's (and with
 * `hips` the hips') top grains are `ridge`.
 */
function hipRoof(b: Build, y0: number, E: number, W: number, R: number, L: number, body: number, ridge: number, hips: boolean, solidIn: number, top: (x: number, z: number, y: number) => number): void {
  for (let z = -E; z < E; z++)
    for (let x = -E; x < E; x++) {
      const d = ringOf(x, z), u = alongOf(x, z);
      const t = d <= W ? 1 : (E - 1 - d) / Math.max(1, E - 1 - W);
      const rise = Math.round(R * (0.3 * t + 0.7 * t * t));
      // the sweep: the last 4 grains to each corner, over the outer 2 rings
      const lift = Math.round(L * Math.max(0, (u - d + 4) / 4) ** 2 * Math.max(0, 1 - (E - 1 - d) / 2));
      const yt = y0 + rise + lift;
      const tc = d === E - 1 || (hips && d > W && d === u) ? ridge : top(x, z, yt);
      if (!tc) continue;
      if (d < E - 1 && top(x, z, yt) === 0) continue;
      const bot = d <= solidIn ? y0 - 2 : y0 + lift - 1;
      for (let y = bot; y < yt; y++) b.set(x, y, z, rowTone(body, y + d));
      b.set(x, yt, z, rowTone(tc, yt + d));
    }
}

/** a five-storey pagoda on a 6 m stone plinth (19 m): storeys shrinking upward, deep swept eaves, railed balconies, a ringed spire (1: weathered grey wood, moss on the roofs) */
function pagoda(c: Ctx): void {
  const { b, v, p } = c;
  const look = p.look;
  const old = v === 1;
  const ch = look === 'charred', de = look === 'desert';
  const POST = ch ? (old ? 0x2a2624 : 0x3a1e18) : old ? (de ? 0x9c9080 : 0x7a7068) : de ? 0xb8604a : 0xc8452c;
  const WALL = ch ? 0x3a3634 : de ? 0xe4d6b8 : old ? 0xbdb6a6 : 0xeae4d6;
  const DARK = ch ? 0x171412 : old ? 0x3e3a36 : 0x2e2622;
  const TILE = ch ? 0x24211f : de ? 0x6e6254 : old ? 0x4a4e4a : 0x353a44;
  const RIDGE = ch ? 0x3a3532 : de ? 0xa8987e : old ? 0x7c8076 : 0x6e7686;
  const BRONZE = ch ? 0x2e2a26 : old ? 0x5f8a78 : 0x8a6a3a;
  const GOLD = ch ? 0x4a4038 : old ? 0x9ab8a0 : 0xd9b45a;
  const mossy = old && (look === 'plain' || look === 'autumn' || look === 'dusk');
  // the plinth (rooted by hand, in row tones): stone courses with a dark joint row, a cap course a grain in
  box(b, -24, -6, -24, 23, 4, 23, (_x, y) => (((y % 3) + 3) % 3 === 2 ? p.stoneDark : rowTone(pick(p.stone, frac(Math.floor(y / 3) * 0.37 + 0.1)), y)));
  box(b, -23, 5, -23, 22, 5, 22, (x, _y, z) => (ringOf(x, z) === 22 ? p.stoneDark : pick(p.stone, 0.35)));
  b.rooted = true;
  const Wd = [15, 13, 11, 10, 8], Hb = [18, 12, 11, 10, 10], Ed = [27, 23, 20, 18, 16], Rr = [8, 7, 6, 6, 11], Lf = [5, 4, 4, 3, 3];
  let y = 6;
  for (let i = 0; i < 5; i++) {
    const W = Wd[i];
    if (i > 0) {
      // the balcony: a dark deck, a dark kick rail and a vermilion top rail
      box(b, -W - 3, y, -W - 3, W + 2, y, W + 2, (x, yy, z) => rowTone(DARK, yy + ringOf(x, z)));
      box(b, -W - 3, y + 1, -W - 3, W + 2, y + 2, W + 2, (x, yy, z) => (ringOf(x, z) !== W + 2 ? 0 : yy === y + 1 ? rowTone(DARK, yy + W + 2) : POST));
      y++;
    }
    // the body: corner and bay posts, a head beam (one grain high: it merges along the face), plaster bays, a dark door in the middle bay
    const H = Hb[i];
    box(b, -W, y, -W, W - 1, y + H - 1, W - 1, (x, yy, z) => {
      if (ringOf(x, z) < W - 1) return DARK;
      const u = alongOf(x, z);
      if (u >= W - 2 || yy === y + H - 1 || Math.abs(u - Math.round(W * 0.45)) < 1) return POST;
      if (u < 3 && yy < y + H - 3) return DARK;
      return WALL;
    });
    // brackets stepping out a grain a row, under the eave
    box(b, -W - 1, y + H, -W - 1, W, y + H, W, () => POST);
    box(b, -W - 2, y + H + 1, -W - 2, W + 1, y + H + 1, W + 1, () => DARK);
    const y0 = y + H + 2;
    hipRoof(b, y0, Ed[i], i === 4 ? 0 : Wd[i + 1] + 3, Rr[i], Lf[i], TILE, RIDGE, i === 4, W + 2, (x, z, yt) => (mossy && vnoise(x / 10, yt / 6, z / 10, c.seed + i) > 0.64 ? p.moss : TILE));
    y = y0 + Rr[i] + 1;
  }
  // the spire: a bronze stand and mast, six rings, a gold jewel
  box(b, -3, y, -3, 2, y, 2, () => DARK);
  box(b, -2, y + 1, -2, 1, y + 3, 1, (_x, yy) => rowTone(BRONZE, yy));
  y += 4;
  box(b, -1, y, -1, 0, y + 19, 0, () => BRONZE);
  for (let k = 0; k < 6; k++) box(b, -2, y + 1 + k * 3, -2, 1, y + 1 + k * 3, 1, () => BRONZE);
  box(b, -2, y + 20, -2, 1, y + 21, 1, (x, yy, z) => (Math.abs(x + 0.5) + Math.abs(z + 0.5) > 2.5 ? 0 : rowTone(GOLD, yy)));
  box(b, -1, y + 22, -1, 0, y + 23, 0, (_x, yy) => rowTone(GOLD, yy));
}

/**
 * a ruined castle keep (~13.4 m; 10.5 m square, ~11.5 m with the rubble at its foot): a battered dry-stone base 5 m high, a storey of black clapboard and
 * plaster under a broken eave skirt, the stump of a second storey with a jagged top, rubble at the foot
 * (0: the upper storey's corner fallen, bare rafters; 1: the upper storey nearly gone, the base slumped at a corner, bare posts)
 */
function ruinkeep(c: Ctx): void {
  const { b, v, p } = c;
  const look = p.look;
  const ch = look === 'charred', de = look === 'desert';
  const WALL = ch ? 0x3a3634 : de ? 0xe0d2b4 : 0xd8d2c4;
  const BOARD = ch ? 0x141210 : de ? 0x5a4a3a : 0x2e2a28;
  const TIMBER = ch ? 0x1e1a17 : de ? 0x6e5a44 : 0x4a3a2c;
  const INNER = ch ? 0x1a1816 : 0x2a2622;
  const SHUT = ch ? 0x0e0c0b : 0x1a1614;
  const LATH = ch ? 0x2e2824 : de ? 0xa08a68 : 0x8a7050;
  const TILE = ch ? 0x24211f : de ? 0x6e6254 : 0x3e434a;
  const RIDGE = ch ? 0x3a3532 : de ? 0xa8987e : 0x767c86;
  const CORNER = ch ? 0x55504c : de ? 0xd8c8a2 : 0xb0aca2;
  const mossy = look === 'plain' || look === 'autumn' || look === 'dusk';
  const HB = 40, B0 = 42, B1 = 34;
  const half = (y: number) => B1 + Math.round((B0 - B1) * (1 - Math.max(0, y) / HB) ** 2);
  // a cell's coordinate along its face, and the face
  const face = (x: number, z: number): [number, number] => (Math.abs(x + 0.5) >= Math.abs(z + 0.5) ? [z, x < 0 ? 0 : 1] : [x, z < 0 ? 2 : 3]);
  // the slump: a notch out of the +x +z corner, widening upward in 4-row steps (axis-aligned: few faces)
  const slumped = (x: number, y: number, z: number) => {
    if (v !== 1 || y < 12) return false;
    const yq = Math.floor(y / 4) * 4, a = half(yq) - 4 - (yq - 12) * 0.6;
    return x > a && z > a;
  };
  // the base (rooted by hand): courses of big dry-laid stones, a dark bed joint under each, light long-and-short corner
  // stones; each row one grain high in its own tone, so a stone's face costs a quad per row
  for (let y = -4; y < HB; y++) {
    const h = half(y), row = Math.floor((y + 8) / 4), ry = (y + 8) % 4;
    for (let z = -h; z < h; z++)
      for (let x = -h; x < h; x++) {
        if (slumped(x, y, z)) continue;
        const d = ringOf(x, z);
        if (d < h - 1) {
          b.set(x, y, z, y === HB - 1 ? rowTone(p.stoneDark, d) : rowTone(INNER, y));
          continue;
        }
        const [u, f] = face(x, z);
        let col: number;
        if (y < 0 || ry === 0) col = p.stoneDark; // the underground rows and the bed joints: one quad a row
        else if (Math.abs(u + 0.5) > h - (row % 2 ? 10 : 5)) col = CORNER;
        else col = pick(p.stone, hi(Math.floor((u + row * 7 + 64) / (24 + (row % 3) * 4)), row, f, c.seed));
        b.set(x, y, z, rowTone(col, y));
      }
  }
  b.rooted = true;
  if (p.ivy)
    for (const [x, y, z, col] of b.cells()) {
      if (y < 4 || y >= HB - 1 || col === INNER) continue;
      const [u, f] = face(x, z);
      if (hi(u >> 1, f, c.seed + 3) < 0.07 && y > HB - 6 - hi(u >> 1, f, c.seed + 4) * 24) b.set(x, y, z, p.ivy[0]);
    }
  // the first storey (solid): black clapboard below, a timber band, plaster above with dark windows; corner posts
  const K = 27, y1 = HB, H1 = 28;
  box(b, -K, y1, -K, K - 1, y1 + H1 - 1, K - 1, (x, y, z) => {
    if (ringOf(x, z) < K - 1) return INNER;
    const [u, f] = face(x, z);
    const au = Math.abs(u + 0.5), wy = y - y1;
    if (au > K - 2) return TIMBER;
    if (wy < 12) return rowTone(BOARD, y);
    if (wy === 12 || wy >= H1 - 1) return TIMBER;
    if (wy >= 15 && wy <= 21 && Math.abs(((u + 9 + 72) % 18) - 9) <= 2) return SHUT;
    if (hi(Math.floor((u + 64) / 5), Math.floor(wy / 4), f, c.seed + 5) < 0.06) return rowTone(LATH, y); // plaster fallen off
    return rowTone(WALL, y);
  });
  // a timber head ring and the eave skirt, tiles gone in places (a whole corner over the fallen one)
  box(b, -K - 1, y1 + H1, -K - 1, K, y1 + H1, K, (x, _y, z) => (ringOf(x, z) >= K - 2 ? TIMBER : 0));
  const K2 = 22, ye = y1 + H1 + 1;
  const fallen = (x: number, z: number) => v === 0 && x < -6 - (z > 20 ? 0 : 4) && z > 6 + (x < -20 ? 0 : 4); // the -x +z corner, in square bites
  // whole runs of the skirt broken off past a ring (straight edges: few faces)
  const broken = (x: number, z: number) => {
    const [u, f] = face(x, z), q = hi(Math.floor((u + 64) / 7), f, c.seed + 7);
    return q < 0.35 && ringOf(x, z) > K2 + 3 + Math.floor(q * 20);
  };
  hipRoof(b, ye, 31, K2, 5, 2, TILE, RIDGE, true, K + 1, (x, z) => (fallen(x, z) || broken(x, z) || ringOf(x, z) < K2 ? 0 : TILE));
  // the upper storey's stump: hollow, corner posts, plaster over a clapboard skirt, its top broken off jaggedly
  const y2 = ye + 6;
  box(b, -K2, ye - 1, -K2, K2 - 1, y2 - 2, K2 - 1, (_x, y) => rowTone(INNER, y)); // the core under its floor
  const topAt = (u: number, f: number, x: number, z: number) => {
    const uq = Math.floor((u + 64) / 3) * 3 - 64; // broken off in 3-grain steps
    if (v === 1) return f === 2 ? 8 + Math.round(vnoise(uq / 4, 1, 0, c.seed + 8) * 16) : 1 + Math.round(vnoise(uq / 4, f * 3, 0, c.seed + 8) * 5);
    const hgt = f === 2 ? 20 + Math.round(vnoise(uq / 5, 2, 0, c.seed + 8) * 8) : 6 + Math.round(vnoise(uq / 5, f * 3, 0, c.seed + 8) * 12);
    return Math.min(hgt, Math.max(0, Math.round((x - z + 30) * 0.8)));
  };
  for (let z = -K2; z < K2; z++)
    for (let x = -K2; x < K2; x++) {
      const d = ringOf(x, z);
      if (d < K2 - 2) {
        const hole = v === 0 ? x < -3 && z > 1 : Math.abs(x + 3) < 9 && Math.abs(z - 2) < 8;
        if (!hole) b.set(x, y2 - 1, z, TIMBER); // the floor, fallen through in one place
        continue;
      }
      const [u, f] = face(x, z);
      const au = Math.abs(u + 0.5), outer = d === K2 - 1;
      const hgt = topAt(u, f, x, z);
      for (let wy = 0; wy < hgt; wy++) {
        const y = y2 + wy;
        let col: number;
        if (!outer) col = rowTone(INNER, y);
        else if (au > K2 - 2) col = TIMBER;
        else if (wy >= 6 && wy <= 11 && Math.abs(((u + 8 + 72) % 16) - 8) <= 1) col = SHUT;
        else col = rowTone(wy < 4 ? BOARD : WALL, y);
        b.set(x, y, z, col);
      }
    }
  if (v === 0) {
    // the bare frame of the lost roof inside the standing back wall: two posts, a tie beam, rafter stubs
    for (const x of [-12, 10]) box(b, x, y2, -K2 + 2, x + 1, y2 + 29, -K2 + 3, () => TIMBER);
    box(b, -16, y2 + 28, -K2 + 2, 15, y2 + 29, -K2 + 3, (_x, y) => rowTone(TIMBER, y));
    for (const x of [-12, -3, 6]) box(b, x, y2 + 30, -K2 + 2, x + 1, y2 + 31, -K2 + 12, () => TIMBER);
  } else {
    // bare corner posts and fallen beams across the stump's floor
    for (const [x, z, h] of [[-K2, -K2, 30], [K2 - 2, -K2, 24], [-K2, K2 - 2, 18]] as const) box(b, x, y2, z, x + 1, y2 + h, z + 1, () => TIMBER);
    box(b, -K2 + 2, y2, 12, 9, y2 + 1, 13, () => TIMBER);
    box(b, -4, y2 + 2, -K2 + 2, -3, y2 + 3, 14, () => TIMBER);
  }
  // rubble round the foot: tumbled blocks (one colour each, in row tones) and a broken beam, heaped where the keep fell
  const heaps: [number, number, number][] = v === 0 ? [[-28, 43, 6], [-43, 24, 3], [43, -20, 3]] : [[36, 43, 5], [43, 34, 4], [-43, -20, 3]];
  for (const [k, [hx, hz, n]] of heaps.entries())
    for (let i = 0; i < n; i++) {
      const q = (j: number) => hi(k, i, j, c.seed + 20);
      const w = 4 + Math.floor(q(0) * 4), dd = 4 + Math.floor(q(1) * 3), h = 3 + Math.floor(q(2) * 2);
      const x0 = Math.min(44 - w, Math.max(-45, hx + Math.round((q(3) - 0.5) * 10) - (w >> 1)));
      const z0 = Math.min(44 - dd, Math.max(-45, hz + Math.round((q(4) - 0.5) * 10) - (dd >> 1)));
      let y0 = 0;
      const clear = () => {
        for (let z = z0; z < z0 + dd; z++) for (let x = x0; x < x0 + w; x++) if (b.get(x, y0, z)) return false;
        return true;
      };
      while (y0 < 12 && !clear()) y0++;
      const col = q(5) < 0.25 ? TILE : pick(p.stone, q(6));
      box(b, x0, y0, z0, x0 + w - 1, y0 + h - 1, z0 + dd - 1, (_x, y) => rowTone(col, y));
    }
  const [bx, bz] = v === 0 ? [-30, 44] : [20, 44];
  box(b, bx - 7, 0, bz, bx + 6, 1, bz + 1, (_x, y) => rowTone(TIMBER, y));
  if (mossy) b.tops(HB - 1, (x, y, z) => (y === HB - 1 && vnoise(x / 10, 0, z / 10, c.seed + 10) > 0.5 ? rowTone(p.moss, ringOf(x, z)) : 0));
}

/** an ore outcrop for gathering: 3-5 angular dark boulders (1.5-3.5 m) seamed with bright veins, a few vein grains glowing, ore chips round the foot (0 copper and ochre, 1 blue-white crystal, 2 gold and iron) */
function orevein(c: Ctx): void {
  const { b, v, p, r } = c;
  const look = p.look;
  const ROCK = look === 'charred' ? [0x2e2b29, 0x363230, 0x292624] : look === 'desert' ? [0x6e6254, 0x7a6d5d, 0x62584b]
    : look === 'snow' ? [0x4e5258, 0x5a5e64, 0x44484e] : [0x4a4a50, 0x56555b, 0x3f3f45, 0x5f5d62];
  const VEIN = [[0xc8862e, 0xd9a441, 0xb5652e], [0xbfe3f5, 0x8fc6ea, 0xeaf6ff], [0xd4b04a, 0x9a4a2e, 0xe0c060]][v];
  const GL = [[0xffc45a, 0xffa83a], [0xa8e8ff, 0xd8f6ff], [0xffd86a, 0xffe9a0]][v];
  const rocks = [
    [[0, 0, 26, 9, 8], [11, 4, 16, 6, 6], [-9, 6, 14, 6, 5], [3, -11, 12, 5, 5]],
    [[0, 0, 28, 8, 9], [-11, -3, 20, 6, 6], [9, 8, 13, 5, 6]],
    [[-4, -2, 22, 8, 7], [8, -6, 20, 6, 6], [6, 9, 15, 6, 5], [-10, 9, 12, 5, 5], [-1, 13, 12, 4, 4]],
  ][v];
  const veins = new Set<number>();
  for (const [k, [cx, cz, h, rx, rz]] of rocks.entries()) {
    const s = k * 40;
    // a faceted rock: the intersection of 9 half-spaces round an upright ellipsoid; each facet one tone
    const pl: number[][] = [];
    for (let j = 0; j < 8; j++) {
      const a = ((j + r(s + j) * 0.6) / 8) * TAU, e = -0.2 + r(s + 10 + j) * 0.95;
      pl.push([Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e), 0.74 + r(s + 20 + j) * 0.2]);
    }
    const ta = r(s + 30) * TAU, tl = 0.15 + r(s + 31) * 0.3;
    pl.push([Math.cos(ta) * tl, 1, Math.sin(ta) * tl, 0.92]);
    const cy = h * 0.42, ry = h * 0.58;
    const vns = [0, 1].map((j) => {
      const a = r(s + 32 + j) * TAU, e = (r(s + 34 + j) - 0.5) * 1.6;
      return [Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e), (r(s + 36 + j) - 0.5) * 3];
    });
    for (let y = 0; y <= h; y++)
      for (let z = Math.floor(cz - rz * 1.3); z <= cz + rz * 1.3; z++)
        for (let x = Math.floor(cx - rx * 1.3); x <= cx + rx * 1.3; x++) {
          const qx = (x - cx) / rx, qy = (y - cy) / ry, qz = (z - cz) / rz;
          let worst = -9, fj = 0;
          for (let j = 0; j < pl.length; j++) {
            const [nx, ny, nz, d] = pl[j];
            const l = Math.hypot(nx, ny, nz);
            const e = (qx * nx + qy * ny + qz * nz) / l - d;
            if (e > worst) {
              worst = e;
              fj = j;
            }
          }
          if (worst > 0) continue;
          let col = ROCK[(fj + k) % ROCK.length];
          for (const [nx, ny, nz, o] of vns) {
            const sd = (x - cx) * nx + (y - cy) * ny + (z - cz) * nz - o + (vnoise(x / 4, y / 4, z / 4, c.seed + k) - 0.5) * 5;
            if (Math.abs(sd) < 0.75) {
              col = pick(VEIN, hi(x >> 1, y >> 1, z >> 1, c.seed));
              veins.add(key(x, y, z));
            }
          }
          b.set(x, y, z, col);
        }
  }
  // loose ore chips round the foot
  for (let k = 0; k < 6; k++) {
    const a = r(300 + k) * TAU, d = 12 + r(310 + k) * 6;
    const x = Math.round(Math.cos(a) * d), z = Math.round(Math.sin(a) * d);
    const col = k % 2 ? pick(VEIN, r(320 + k)) : ROCK[k % ROCK.length];
    box(b, x, 0, z, x + 1, k % 3 === 0 ? 1 : 0, z + 1, () => col);
  }
  // a few exposed vein grains glow
  for (const [x, y, z] of b.cells()) {
    if (!veins.has(key(x, y, z)) || hi(x, y, z, c.seed + 5) > 0.08) continue;
    if (b.any(x + 1, y, z) && b.any(x - 1, y, z) && b.any(x, y + 1, z) && b.any(x, y, z + 1) && b.any(x, y, z - 1)) continue;
    b.glow(x, y, z, pick(GL, hi(z, x, y)));
  }
}

/**
 * the town round: a castle keep (天守, ~24 m; 15 m square at its foot): a battered dry-stone base 4 m high, three
 * storeys shrinking upward — dark clapboard below, white plaster above, slit windows — each under a swept kawara
 * hip roof, a gold ridge ornament on top (0: white walls; 1: the black keep, dark clapboard all the way up)
 */
function castle(c: Ctx): void {
  const { b, v, p } = c;
  const look = p.look;
  const ch = look === 'charred';
  const black = v === 1;
  const PLASTER = ch ? 0x3a3634 : 0xf1ece0;
  const BOARD = ch ? 0x1c1917 : 0x2c2724;
  const DARK = ch ? 0x141210 : 0x1f1b19;
  const TILE = ch ? 0x24211f : 0x4e5156;
  const RIDGE = ch ? 0x3a3532 : 0x6a6e74;
  const GOLD = ch ? 0x4a4038 : 0xd9b45a;
  // the base: courses of big stones, each row of three a grain in (battered), a cap course
  const B = 60, BH = 32;
  for (let y = -6; y < BH; y++) {
    const h = B - Math.max(0, Math.floor(y / 3));
    box(b, -h, y, -h, h - 1, y, h - 1, (_x, yy) => (((yy % 3) + 3) % 3 === 2 ? p.stoneDark : rowTone(pick(p.stone, frac(Math.floor(yy / 3) * 0.37 + 0.1)), yy)));
  }
  b.rooted = true;
  const Wd = [44, 34, 24], Hb = [24, 22, 20], Ed = [52, 41, 31], Rr = [8, 7, 14], Lf = [5, 4, 4];
  let y = BH;
  for (let i = 0; i < 3; i++) {
    const W = Wd[i], H = Hb[i];
    const boardTo = black ? H : Math.round(H * 0.4);
    box(b, -W, y, -W, W - 1, y + H - 1, W - 1, (x, yy, z) => {
      if (ringOf(x, z) < W - 1) return DARK;
      const u = alongOf(x, z), r = yy - y;
      if (u >= W - 2) return BOARD;
      // slit windows in the plaster band: dark, two grains wide, every 10 along
      if (r >= boardTo + 4 && r < H - 5 && u % 14 < 2 && u < W - 6) return DARK;
      if (r === H - 1) return BOARD;
      return r < boardTo ? rowTone(BOARD, yy) : rowTone(PLASTER, yy);
    });
    box(b, -W - 1, y + H, -W - 1, W, y + H, W, () => BOARD);
    const y0 = y + H + 1;
    hipRoof(b, y0, Ed[i], i === 2 ? 0 : Wd[i + 1] + 2, Rr[i], Lf[i], TILE, RIDGE, i === 2, W, () => TILE);
    y = y0 + Rr[i] + 1;
  }
  // the ridge ornaments: two gold fish-tail finials and a short ridge between
  box(b, -6, y - 2, -1, 5, y - 1, 0, () => RIDGE);
  for (const x of [-7, 6]) box(b, x, y - 2, -1, x, y + 3, 0, (_x, yy) => (yy === y + 3 ? 0 : GOLD));
}

const BUILDERS: Record<SceneryKind, (c: Ctx) => void> = {
  pine, oak, birch, deadtree, cypress, olive, blossom, bush, boulder, hoodoo, basalt, icespire, crystal, menhir, cairn, cactus,
  reeds, log, fence, banner, lantern, hut, stilthut, shrine, column, ruinwall, cinder, floatrock, lighthouse, boat,
  flowerbed, rubble, flagstones, mushrooms, litter,
  crops, hedge, windmill, waterwheel, stall, rack, woodpile, steamvent, arch, namepost, guardtower, shed, roadlamp, scarecrow, fruittree,
  bamboo, willow, waystone, shrinegate, watchtower, dock, cavemouth, waterfall, stonebridge, signpost,
  pagoda, ruinkeep, orevein,
  castle,
};

const TREES = new Set<SceneryKind>(['pine', 'oak', 'birch', 'cypress', 'olive', 'blossom', 'fruittree', 'bamboo']);
const SWAY: Partial<Record<SceneryKind, number>> = {
  pine: 1, oak: 1, birch: 1, cypress: 1, olive: 1, blossom: 1, deadtree: 0.3, bush: 0.5, reeds: 1, banner: 0.5, fruittree: 1, bamboo: 1, willow: 1,
};

/** One decorative model. Deterministic in (kind, variant, look). */
export function sceneryModel(kind: SceneryKind, variant: number, look: SceneryLook): SceneryModel {
  const ki = SCENERY_KINDS.indexOf(kind);
  if (ki < 0) throw new Error(`unknown scenery kind ${kind}`);
  const v = Math.max(0, Math.min(SCENERY_VARIANTS[kind] - 1, Math.floor(variant)));
  const seed = ki * 1013 + v * 97 + 7;
  const p = palette(look);
  const b = new Build();
  const c: Ctx = { b, v, p, seed, r: (i) => hi(seed, i, 0x5ce) };
  BUILDERS[kind](c);
  const grain = kind === 'floatrock' || kind === 'lighthouse' ? 0.25 : 0.125;
  const floating = kind === 'floatrock';
  if (!floating && !b.rooted) b.root(Math.round(0.75 / grain));
  if (!floating) {
    // nothing deeper than 1 m below the anchor
    const deep = -Math.round(1 / grain);
    for (const [x, y, z] of b.cells()) if (y < deep) b.set(x, y, z, 0);
    for (const [x, y, z] of b.cells(b.gl)) if (y < deep) b.gl.delete(key(x, y, z));
  }

  let maxY = -Infinity;
  for (const [, y] of b.cells()) maxY = Math.max(maxY, y);
  for (const [, y] of b.cells(b.gl)) maxY = Math.max(maxY, y);

  if (look === 'snow') {
    const tree = TREES.has(kind);
    const ringSnow = kind === 'pagoda' || kind === 'ruinkeep' || kind === 'castle';
    const from = tree ? Math.round(maxY * 0.25) : floating ? -2 : Math.max(1, Math.round(maxY * 0.35));
    b.tops(from, (x, y, z) => {
      if (tree) return hi(x >> 2, z >> 2, y >> 2, seed) > 0.75 ? 0 : SNOW[0];
      // tones in height bands: rows still merge (square tiered roofs: by ring too, so the tops run along the rings)
      return SNOW[(Math.floor(y / 4) + (ringSnow ? ringOf(x, z) : 0)) & 1];
    });
  } else if (look === 'charred') {
    // embers smouldering in the charred bark
    for (const [x, y, z, col] of b.cells()) {
      if (col !== p.bark && col !== p.barkDark) continue;
      if (hi(x, y, z, seed + 1) > 0.012) continue;
      if (b.any(x + 1, y, z) && b.any(x - 1, y, z) && b.any(x, y, z + 1) && b.any(x, y, z - 1)) continue;
      b.glow(x, y, z, pick(EMBER, hi(x, z, y)));
    }
  }

  // bounds and dense grids
  const all = b.cells();
  const gls = b.cells(b.gl);
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const [x, y, z] of [...all, ...gls]) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); z0 = Math.min(z0, z);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y); z1 = Math.max(z1, z);
  }
  const grid = new VoxGrid(x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1);
  for (const [x, y, z, col] of all) grid.set(x - x0, y - y0, z - z0, col);
  let glow: VoxGrid | undefined;
  if (gls.length) {
    glow = new VoxGrid(grid.sx, grid.sy, grid.sz);
    for (const [x, y, z, col] of gls) glow.set(x - x0, y - y0, z - z0, col);
  }
  let fp = 0;
  if (!floating) for (const [x, y, z] of all) if (y === 0 && b.get(x, -1, z)) fp = Math.max(fp, Math.hypot(x, z) + 0.5);
  const m: SceneryModel = {
    grid,
    grain,
    origin: [(x0 - 0.5) * grain, y0 * grain, (z0 - 0.5) * grain],
    footprint: fp * grain,
    height: (y1 + 1) * grain,
    sway: SWAY[kind] ?? 0,
  };
  if (glow) m.glow = glow;
  return m;
}

/**
 * M11: the part of a model a body would bump into, as a rectangle (m, relative to the anchor, turn 0, scale 1):
 * the grains from the ground up to `top` m (default 1.6, about a body's height). The map generator
 * (tools/mapgen/scenery_feet.json, written by scenerymodels.test.ts) sizes the collision box of a dressing prop from it.
 */
export function bodyFootprint(kind: SceneryKind, variant: number, look: SceneryLook = 'plain', top = 1.6): { x0: number; x1: number; z0: number; z1: number; height: number } {
  const m = sceneryModel(kind, variant, look);
  const g = m.grid;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let z = 0; z < g.sz; z++)
    for (let y = 0; y < g.sy; y++) {
      const wy = m.origin[1] + y * m.grain;
      if (wy < -1e-6 || wy >= top) continue;
      for (let x = 0; x < g.sx; x++) {
        if (!g.get(x, y, z)) continue;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      }
    }
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return { x0: r3(m.origin[0] + x0 * m.grain), x1: r3(m.origin[0] + (x1 + 1) * m.grain), z0: r3(m.origin[2] + z0 * m.grain), z1: r3(m.origin[2] + (z1 + 1) * m.grain), height: r3(m.height) };
}
