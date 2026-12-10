// Voxel grass layer (design §5.2 草の層): tufts, flowers, pebbles and gravel chips made of
// 2.2 cm grains, placed only within VOX.grassRadiusM of the camera. Visual only.
// The map is cut into 4 m cells; a cell's candidate points are fixed (deterministic from the
// position) and each carries a thinning threshold, so moving the camera only re-decides which
// candidates are drawn (fewer and smaller toward the edge, none at the radius: no ring).
// Per kind there are a few small voxel models (meshVox); each model is one InstancedMesh.
// Colour: the tuft tint is the terrain's top colour at that spot (same palette and low-frequency
// patches as voxterrain.ts) times the same baked light, multiplied onto the model's vertex colours.
import { sunShade } from './look/sun';
import * as THREE from 'three/webgpu';
import { attribute, time, vec3, vec4 } from 'three/tsl';
import { grassSwayNode } from './sway';
import type { ThemeCover } from './biome';
import { MATCH_BANDS, type MapData, paletteOf, sunOf } from './terrain';
import { groundLight } from './voxterrain';
import { VOX, VoxGrid, columnTop, meshVox } from './voxlook';

export type GrassKind = 'tuft' | 'flower' | 'pebble' | 'gravel' | 'reed' | 'fern' | 'shrub';
export type BoxLike = { min: number[]; max: number[] };

/** Cell edge (m). */
export const GRASS_CELL_M = 4;
/** Candidate lattice spacing (m). */
/** Candidate lattice points per cell edge. */
const PER_CELL = 24;
const SPACING = GRASS_CELL_M / PER_CELL;
/** A column whose neighbour column differs by more than this is a cliff rim: no grass. */
const RIM_STEP_M = 0.25;
/** Cells are kept until this far beyond the radius (hysteresis). */
const KEEP_EXTRA_M = 8;
/** Cell builds per frame are bounded by time (ms); the first update gets more. */
const BUILD_MS = 4;
const BUILD_MS_FIRST = 80;
/** Recompose only after the camera moved this far (m). */
const MOVE_EPS = 0.25;
/**
 * Cells are culled against the view frustum widened by this much on every side (rad), so the
 * camera may turn up to TURN_EPS (rotation matrix elements) before the instances are recomposed.
 * A turn of θ moves each rotation-matrix element by at most θ, and the axes by at most √3·TURN_EPS.
 */
const VIEW_MARGIN = (6 * Math.PI) / 180;
const TURN_EPS = 0.03;

const VARIANTS: Record<GrassKind, number> = { tuft: 6, flower: 4, pebble: 4, gravel: 4, reed: 3, fern: 3, shrub: 3 };
const VOFF: Record<GrassKind, number> = { tuft: 0, flower: 6, pebble: 10, gravel: 14, reed: 18, fern: 21, shrub: 24 };
const NV = 27;
/** Instances per model; candidates beyond this are dropped (never reached at the tuned density). */
const CAPACITY = 6000;
/** the theme kinds (M10) are sparser: smaller buffers */
const capacityOf = (v: number) => (v < 18 ? CAPACITY : 2500);
/** a map without a theme: the M5 cover */
const COVER_NONE: ThemeCover = { tuft: 1, flower: 1, flowers: [], reed: 0, fern: 0, shrub: 0, shrubColor: '#7d8a48', pebble: 1 };

// ---------------------------------------------------------------- hashing & noise (CPU)

function hash2(x: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 0x8da6b343) ^ Math.imul(z | 0, 0xd8163841) ^ Math.imul(seed | 0, 0xcb1ab31f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const fract = (v: number) => v - Math.floor(v);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const sstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** Hoskins hash, as in voxterrain.ts. */
function tslHash12(px: number, py: number): number {
  let a = fract(px * 0.1031), b = fract(py * 0.1031), c = fract(px * 0.1031);
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d;
  b += d;
  c += d;
  return fract((a + b) * c);
}
function vnoise(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = tslHash12(ix, iy), b = tslHash12(ix + 1, iy), c = tslHash12(ix, iy + 1), d = tslHash12(ix + 1, iy + 1);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}

// ---------------------------------------------------------------- placement

const hasBox = (boxes: readonly BoxLike[] | undefined, x: number, z: number, y: number): boolean => {
  if (!boxes) return false;
  for (const b of boxes) {
    // a box counts if it reaches the grass zone [y - 0.1, y + 0.5] (a bridge deck high overhead does not)
    if (x >= b.min[0] - 0.05 && x <= b.max[0] + 0.05 && z >= b.min[2] - 0.05 && z <= b.max[2] + 0.05 && b.min[1] < y + 0.5 && b.max[1] > y - 0.1)
      return true;
  }
  return false;
};

/**
 * What grows at (x, z), the same answer every time; null on water, on cliff rims and inside
 * boxes (the map's props, plus `extra`, e.g. completed buildings).
 */
export function grassAt(map: MapData, x: number, z: number, extra?: readonly BoxLike[], props: readonly BoxLike[] = map.hf.props): GrassKind | null {
  const { hf, water, grid } = map;
  const mc = hf.size / grid;
  const wi = Math.min(grid - 1, Math.max(0, Math.floor(x / mc))), wj = Math.min(grid - 1, Math.max(0, Math.floor(z / mc)));
  if (water[wj * grid + wi] || map.paved?.[wj * grid + wi]) return null;
  const H = map.visualHeightAt ?? ((px: number, pz: number) => hf.heightAt(px, pz));
  const y = columnTop(H, x, z);
  const S = VOX.terrainStep;
  for (const [dx, dz] of [[S, 0], [-S, 0], [0, S], [0, -S]])
    if (Math.abs(columnTop(H, x + dx, z + dz) - y) > RIM_STEP_M) return null;
  if (hasBox(props, x, z, y) || hasBox(extra, x, z, y)) return null;

  const B = map.bands ?? MATCH_BANDS;
  const cv = map.theme?.cover ?? COVER_NONE;
  const g = sstep(B.low[0], B.low[1], y); // grassy ground (as the terrain colour)
  const dry = clamp01((vnoise(x * 0.28 - 13.1, z * 0.28 + 42.2) - 0.6) * 2);
  const flowery = sstep(0.55, 0.7, vnoise(x * 0.33 + 5.3, z * 0.33 - 9.1));
  const r = hash2(Math.round(x * 1000), Math.round(z * 1000), 7);
  // the theme's own cover first (reeds at the water's edge, ferns in moist patches, heather / dry brush)
  if (cv.reed > 0) {
    const d = 1.6;
    const nearW = water[Math.min(grid - 1, Math.floor((z + d) / mc)) * grid + wi] || water[Math.max(0, Math.floor((z - d) / mc)) * grid + wi] ||
      water[wj * grid + Math.min(grid - 1, Math.floor((x + d) / mc))] || water[wj * grid + Math.max(0, Math.floor((x - d) / mc))];
    if (nearW && r < 0.16 * cv.reed * (0.4 + 0.6 * vnoise(x * 0.5 + 3.3, z * 0.5 - 1.1))) return 'reed';
  }
  const r2 = hash2(Math.round(x * 1000), Math.round(z * 1000), 9);
  if (cv.fern > 0 && r2 < 0.05 * cv.fern * g * sstep(0.5, 0.7, vnoise(x * 0.21 + 9.9, z * 0.21 + 2.2))) return 'fern';
  if (cv.shrub > 0 && r2 > 1 - 0.035 * cv.shrub * (0.3 + g) * sstep(0.45, 0.65, vnoise(x * 0.17 - 4.4, z * 0.17 + 6.6))) return 'shrub';
  const pTuft = 0.62 * g * (1 - dry * 1.4) * cv.tuft;
  const pFlower = (0.008 + 0.07 * flowery) * g * cv.flower;
  const pPebble = (0.012 + 0.02 * (1 - g)) * cv.pebble;
  const pGravel = (0.06 * (1 - g) + 0.06 * dry) * (1 - flowery);
  let a = Math.min(0.9, pTuft);
  if (r < a) return 'tuft';
  if (r < (a += pFlower)) return 'flower';
  if (r < (a += pPebble)) return 'pebble';
  if (r < a + pGravel) return 'gravel';
  return null;
}

/** Fraction of candidates drawn at distance d from the camera: 1 up to the fade start, 0 at the radius. */
export function grassKeep(d: number, R: number = VOX.grassRadiusM): number {
  const start = R === VOX.grassRadiusM ? VOX.grassFadeStartM : (R * VOX.grassFadeStartM) / VOX.grassRadiusM;
  return 1 - sstep(start, R, d);
}

/** Candidate record layout (Float32): x, y, z, yaw, threshold, variant, size, tint r, g, b. */
const STRIDE = 10;

const lin = (c: number) => Math.pow(clamp01(c), 2.2);
const hexC = (s: string): number[] => {
  const v = parseInt(s.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};

/** CPU copy of the terrain top colour + light for the tint (sRGB in, linear out). */
function tintAt(map: MapData, light: Float32Array, kind: GrassKind, x: number, z: number, y: number, out: number[]): void {
  const { n, cell } = map.hf;
  const i = Math.min(n - 1, Math.max(0, Math.round(x / cell))), j = Math.min(n - 1, Math.max(0, Math.round(z / cell)));
  const o = (j * n + i) * 4;
  const Lr = light[o], Lg = light[o + 1];
  let c: number[];
  if (kind === 'tuft') {
    // snap to the 12.5 cm column centre like the terrain does
    const G = VOX.terrainStep;
    const cx = (Math.floor(x / G) + 0.5) * G, cz = (Math.floor(z / G) + 0.5) * G;
    const n1 = vnoise(cx * 0.07 + 41.7, cz * 0.07 + 41.7), n2 = vnoise(cx * 0.28 - 13.1, cz * 0.28 + 42.2), n3 = vnoise(cx * 0.9 + 43.3, cz * 0.9 + 7.9);
    const mixv = (a: number[], b: number[], t: number) => a.map((v, k) => v + (b[k] - v) * t);
    const B = map.bands ?? MATCH_BANDS;
    const PALETTE = paletteOf(map);
    c = mixv(PALETTE.bed, PALETTE.bank, sstep(B.bank[0], B.bank[1], y));
    c = mixv(c, PALETTE.low, sstep(B.low[0], B.low[1], y));
    c = mixv(c, PALETTE.mid, sstep(B.mid[0], B.mid[1], y) * 0.9);
    c = mixv(c, PALETTE.high, sstep(B.high[0], B.high[1], y));
    const grassy = sstep(B.low[0], B.low[1], y);
    const warm = sstep(0.25, 0.75, n1);
    c = [c[0] * (0.88 + (1.1 - 0.88) * warm), c[1] * (1 + 0.03 * warm), c[2] * (1.05 + (0.82 - 1.05) * warm)];
    c = mixv(c, PALETTE.high, clamp01((n2 - 0.6) * 2) * 0.45 * grassy);
    c = mixv(c, [0x4e / 255, 0x72 / 255, 0x36 / 255], clamp01((1 - n3 - 0.68) * 2) * 0.6 * grassy);
    const cv = map.theme?.cover;
    if (cv?.tuftTint && cv.tuftTintK) {
      const tt = hexC(cv.tuftTint);
      c = mixv(c, tt, cv.tuftTintK);
    }
    // a touch lighter and livelier than the ground, so blades read against it
    c = c.map((v) => v * 1.3);
  } else if (kind === 'shrub') c = hexC(map.theme?.cover.shrubColor ?? '#7d8a48').map((v) => v * 1.25);
  else c = [1, 1, 1];
  const Lk = map.light ?? 1;
  c = c.map((v) => v * Lk);
  const shade = Lr * 0.48 + 0.7;
  const st = paletteOf(map).shadowTint;
  const sun = [paletteOf(map).sun[0], paletteOf(map).sun[1], 1];
  for (let k = 0; k < 3; k++) {
    const amb = (st[k] + (1 - st[k]) * Lr) * 0.38 + 0.62;
    out[k] = lin(c[k] * shade * amb * sun[k] * Lg);
  }
}

interface Cell {
  ci: number;
  cj: number;
  data: Float32Array;
  n: number;
  yMin: number;
  yMax: number;
}

/**
 * Where the grass grows and how it is tinted. The war maps and the town: mapGround (the map's masks, bands and
 * baked light); the open world: world/worldgrass.ts (the tiles' masks and ground colours, the region's theme).
 */
export interface GrassGround {
  /** what grows at (x, z) (null: nothing), given the boxes over the cell */
  kind(x: number, z: number, extra: readonly BoxLike[], props: readonly BoxLike[]): GrassKind | null;
  /** the drawn ground's column top at (x, z) */
  top(x: number, z: number): number;
  /** the tint of a `kind` instance at (x, z, y) into out (linear rgb) */
  tint(kind: GrassKind, x: number, z: number, y: number, out: number[]): void;
  /** whether cell (ci, cj) can be built now (inside the map; the open world: its tile is in memory) */
  cellOK(ci: number, cj: number): boolean;
  /** the static boxes (props) grass stays out of */
  props(): readonly BoxLike[];
}

/** the map's ground (war maps, the town) */
export function mapGround(map: MapData): GrassGround {
  let light: Float32Array | null = null;
  const L = () => (light ??= groundLight(map.hf, sunOf(map)));
  const H = map.visualHeightAt ?? ((px: number, pz: number) => map.hf.heightAt(px, pz));
  const C = GRASS_CELL_M;
  return {
    kind: (x, z, extra, props) => grassAt(map, x, z, extra, props),
    top: (x, z) => columnTop(H, x, z),
    tint: (kind, x, z, y, out) => tintAt(map, L(), kind, x, z, y, out),
    cellOK: (ci, cj) => !((ci + 1) * C <= 0 || (cj + 1) * C <= 0 || ci * C >= map.hf.size || cj * C >= map.hf.size),
    props: () => map.hf.props,
  };
}

function buildCell(ground: GrassGround, ci: number, cj: number, boxes: readonly BoxLike[]): Cell {
  const per = PER_CELL;
  const data = new Float32Array(per * per * STRIDE);
  const tint = [0, 0, 0];
  let n = 0, yMin = Infinity, yMax = -Infinity;
  // only the boxes over this cell (M11: the battlefield dressing adds hundreds of prop boxes)
  const x0 = ci * per * SPACING - 0.1, x1 = (ci + 1) * per * SPACING + 0.1, z0 = cj * per * SPACING - 0.1, z1 = (cj + 1) * per * SPACING + 0.1;
  const over = (q: BoxLike) => q.max[0] >= x0 && q.min[0] <= x1 && q.max[2] >= z0 && q.min[2] <= z1;
  const props = ground.props().filter(over), extra = boxes.filter(over);
  for (let b = 0; b < per; b++)
    for (let a = 0; a < per; a++) {
      const gi = ci * per + a, gj = cj * per + b;
      const x = (gi + 0.5 + (hash2(gi, gj, 1) - 0.5) * 0.9) * SPACING;
      const z = (gj + 0.5 + (hash2(gi, gj, 2) - 0.5) * 0.9) * SPACING;
      const kind = ground.kind(x, z, extra, props);
      if (!kind) continue;
      const y = ground.top(x, z);
      ground.tint(kind, x, z, y, tint);
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
      const o = n++ * STRIDE;
      data[o] = x;
      data[o + 1] = y;
      data[o + 2] = z;
      data[o + 3] = hash2(gi, gj, 3) * Math.PI * 2;
      data[o + 4] = hash2(gi, gj, 4);
      data[o + 5] = VOFF[kind] + Math.min(VARIANTS[kind] - 1, Math.floor(hash2(gi, gj, 5) * VARIANTS[kind]));
      data[o + 6] = 0.8 + hash2(gi, gj, 6) * 0.4;
      data[o + 7] = tint[0];
      data[o + 8] = tint[1];
      data[o + 9] = tint[2];
    }
  return { ci, cj, data, n, yMin, yMax };
}

// ---------------------------------------------------------------- models

const G = VOX.grassGrain;

function rng(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
const grey = (v: number) => { const b = Math.round(Math.min(1, v) * 255); return (b << 16) | (b << 8) | b; };

/** A tuft: a few upright columns 1-2 grains wide, each one colour (merged side quads). Grey: the ground tint multiplies in. */
function tuftGrid(seed: number): VoxGrid {
  const r = rng(seed + 11);
  const g = new VoxGrid(9, 12, 9);
  const blades = 6 + Math.floor(r() * 3);
  for (let b = 0; b < blades; b++) {
    const ang = r() * Math.PI * 2, rad = r() * 2.6;
    const x = Math.min(7, Math.max(0, Math.round(3.5 + Math.cos(ang) * rad))), z = Math.min(7, Math.max(0, Math.round(3.5 + Math.sin(ang) * rad)));
    const h = 5 + Math.floor(r() * 7);
    const w = r() < 0.4 ? 2 : 1;
    g.box(x, 0, z, x + w - 1, h - 1, z + w - 1, grey(0.7 + r() * 0.3));
  }
  return g;
}

const PETALS = [0xf2f0e6, 0xf0c93a, 0xe5688c, 0x8f86e8];

function flowerGrid(v: number, petals: readonly number[] = PETALS): VoxGrid {
  const r = rng(v * 17 + 3);
  const g = new VoxGrid(5, 12, 5);
  const h = 6 + Math.floor(r() * 4);
  for (let y = 0; y < h; y++) g.set(2, y, 2, 0x4c7a34);
  g.set(3, 2 + Math.floor(r() * 2), 2, 0x5b8a3c); // leaf nub
  g.set(1, 1, 2, 0x5b8a3c);
  const c = petals[v % petals.length];
  g.set(2, h, 2, 0xe8b23a);
  g.set(1, h, 2, c);
  g.set(3, h, 2, c);
  g.set(2, h, 1, c);
  g.set(2, h, 3, c);
  if (v % 2) g.set(2, h + 1, 2, c);
  return g;
}

const STONES = [0xa8a29a, 0x8e8880, 0xb7ab98, 0x7d7a74];

function pebbleGrid(v: number): VoxGrid {
  const r = rng(v * 31 + 5);
  const g = new VoxGrid(5, 3, 5);
  const c = STONES[v % STONES.length];
  const w = 2 + Math.floor(r() * 2), d = 2 + Math.floor(r() * 2);
  g.box(1, 0, 1, w, 0, d, c);
  g.box(1 + (w > 2 ? 1 : 0), 1, 1, w, 1, d - (d > 2 ? 1 : 0), 0xb9b3aa);
  return g;
}

function gravelGrid(v: number): VoxGrid {
  const r = rng(v * 43 + 9);
  const g = new VoxGrid(9, 2, 9);
  const n = 4 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const x = 1 + Math.floor(r() * 6), z = 1 + Math.floor(r() * 6);
    const c = STONES[Math.floor(r() * STONES.length)];
    g.set(x, 0, z, c);
    if (r() < 0.5) g.set(x + 1, 0, z, c);
    if (r() < 0.25) g.set(x, 1, z, 0xc2bcb1);
  }
  return g;
}

/** a reed clump: tall green stalks (some ending in a brown cattail head), leaning a little */
function reedGrid(v: number): VoxGrid {
  const r = rng(v * 59 + 13);
  const g = new VoxGrid(9, 72, 9);
  const n = 5 + Math.floor(r() * 4);
  for (let k = 0; k < n; k++) {
    let x = 2 + Math.floor(r() * 5), z = 2 + Math.floor(r() * 5);
    const h = 40 + Math.floor(r() * 30);
    const lean = r() < 0.5 ? 1 : -1, leanAx = r() < 0.5;
    const head = r() < 0.45;
    for (let y = 0; y < h; y++) {
      if (y > 0 && y % 22 === 0) leanAx ? (x += lean) : (z += lean);
      const c = head && y > h - 8 ? (y > h - 7 && y < h - 1 ? 0x6a4428 : 0x6f8a3a) : y < 6 ? 0x4e6a30 : r() < 0.15 ? 0x8aa048 : 0x6f8f3e;
      g.set(x, y, z, c);
      if (head && y > h - 7 && y < h - 1) g.set(x + 1, y, z, 0x7a4f2e);
    }
  }
  return g;
}

/** a fern: fronds radiating from the middle, arching out and down */
function fernGrid(v: number): VoxGrid {
  const r = rng(v * 71 + 17);
  const g = new VoxGrid(25, 14, 25);
  const fronds = 6 + Math.floor(r() * 3);
  for (let k = 0; k < fronds; k++) {
    const a = (k / fronds) * Math.PI * 2 + r() * 0.4;
    const len = 9 + Math.floor(r() * 3);
    for (let t = 1; t <= len; t++) {
      const x = Math.round(12 + Math.cos(a) * t), z = Math.round(12 + Math.sin(a) * t);
      const y = Math.round(3 + t * 1.1 - (t * t) / 9);
      const c = t % 3 === 0 ? 0x5a8a38 : 0x4a7a32;
      g.set(x, Math.max(0, y), z, c);
      if (t > 2 && t < len - 1) {
        g.set(x + Math.round(-Math.sin(a)), Math.max(0, y), z + Math.round(Math.cos(a)), 0x5f923c);
        g.set(x - Math.round(-Math.sin(a)), Math.max(0, y), z - Math.round(Math.cos(a)), 0x5f923c);
      }
    }
  }
  return g;
}

/** a low shrub (heather, dry brush): a lumpy dome, grey (the theme's shrub colour multiplies in), a few twigs */
function shrubGrid(v: number): VoxGrid {
  const r = rng(v * 83 + 21);
  const g = new VoxGrid(15, 11, 15);
  const R = 5 + r() * 1.5, RY = 6 + r() * 3;
  for (let y = 0; y < 11; y++)
    for (let z = 0; z < 15; z++)
      for (let x = 0; x < 15; x++) {
        const dx = (x - 7) / R, dz = (z - 7) / R, dy = y / RY;
        if (dx * dx + dz * dz + dy * dy > 1) continue;
        if (r() < 0.12) continue;
        g.set(x, y, z, grey(y > RY * 0.6 ? 0.98 : y > 2 ? 0.86 : 0.7));
      }
  return g;
}

function buildModels(petals?: readonly number[]): { geo: THREE.BufferGeometry }[] {
  const out: { geo: THREE.BufferGeometry }[] = [];
  const add = (kind: GrassKind, g: VoxGrid, seed: number) => {
    // centred on x/z; y = 0 is the ground
    const geo = meshVox(g, G, { origin: [-(g.sx * G) / 2, 0, -(g.sz * G) / 2], jitter: kind === 'tuft' ? 0.1 : 0.06, seed, columns: true });
    out.push({ geo });
  };
  for (let v = 0; v < VARIANTS.tuft; v++) add('tuft', tuftGrid(v), v);
  for (let v = 0; v < VARIANTS.flower; v++) add('flower', flowerGrid(v, petals?.length ? petals : PETALS), v + 20);
  for (let v = 0; v < VARIANTS.pebble; v++) add('pebble', pebbleGrid(v), v + 40);
  for (let v = 0; v < VARIANTS.gravel; v++) add('gravel', gravelGrid(v), v + 60);
  for (let v = 0; v < VARIANTS.reed; v++) add('reed', reedGrid(v), v + 80);
  for (let v = 0; v < VARIANTS.fern; v++) add('fern', fernGrid(v), v + 90);
  for (let v = 0; v < VARIANTS.shrub; v++) add('shrub', shrubGrid(v), v + 100);
  return out;
}

// ---------------------------------------------------------------- layer

interface Slot {
  mesh: THREE.InstancedMesh;
  tint: THREE.InstancedBufferAttribute;
  tris: number;
  count: number;
}

export class VoxGrass {
  readonly group = new THREE.Group();
  /** Instances drawn / triangles drawn / cells cached, after the last update. */
  readonly stats = { instances: 0, triangles: 0, cells: 0 };
  private readonly ground: GrassGround;
  /** the layer's radius (m): VOX.grassRadiusM; the open world's presets draw less (world/worldgrass.ts) */
  radius: number = VOX.grassRadiusM;
  private readonly slots: Slot[] = [];
  private readonly material: THREE.MeshBasicNodeMaterial;
  private readonly cells = new Map<number, Cell>();
  private boxes: readonly BoxLike[] = [];
  private stale = new Set<number>();
  private lastX = NaN;
  private lastZ = NaN;
  private dirty = true;
  private readonly frustum = new THREE.Frustum();
  private hasView = false;
  private readonly view = new Float32Array(16);
  private readonly box = new THREE.Box3();
  private readonly m4 = new THREE.Matrix4();
  private first = true;
  private readonly cullCam = new THREE.PerspectiveCamera();
  private densityK = 1;

  /** Fraction of the candidates drawn everywhere (graphics quality; 1 = all). */
  get density(): number {
    return this.densityK;
  }
  set density(k: number) {
    if (k === this.densityK) return;
    this.densityK = k;
    this.dirty = true;
  }

  constructor(map: MapData, ground?: GrassGround) {
    this.group.name = 'grass';
    this.ground = ground ?? mapGround(map);
    const m = (this.material = new THREE.MeshBasicNodeMaterial());
    m.colorNode = vec4(attribute('color', 'vec3').mul(attribute('aTint', 'vec3')).mul(sunShade()), 1);
    // the wind (M10, themed maps): blades bend by their height, in gusts (the phase follows the tint, so a
    // patch moves together)
    if (map.theme) {
      const tn = attribute('aTint', 'vec3');
      const ph = tn.x.mul(37).add(tn.y.mul(23));
      m.positionNode = grassSwayNode(ph);
    }
    m.name = 'voxgrass';
    const petals = map.theme?.cover.flowers.map((h) => parseInt(h.slice(1), 16));
    let vi = 0;
    for (const { geo } of buildModels(petals)) {
      const cap = capacityOf(vi++);
      // static usage on purpose: three's WebGPURenderer uploads a DynamicDrawUsage attribute on every
      // frame, whole (18 × 384 KB a frame here); compose marks the changed range and needsUpdate instead
      const tint = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      geo.setAttribute('aTint', tint);
      const mesh = new THREE.InstancedMesh(geo, m, cap);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.name = 'grass-variant';
      this.group.add(mesh);
      this.slots.push({ mesh, tint, tris: (geo.index as THREE.BufferAttribute).count / 3, count: 0 });
    }
  }

  private key(ci: number, cj: number): number {
    return (cj + 1024) * 4096 + (ci + 1024);
  }

  /**
   * `camera` (matrices up to date): cells outside its view frustum are not composed, and the
   * instances are recomposed when it turns. Without it the layer is drawn all around.
   */
  update(camX: number, camZ: number, boxes: readonly BoxLike[], camera?: THREE.Camera): void {
    let turned = false;
    if (camera) {
      const e = camera.matrixWorld.elements;
      for (let i = 0; i < 16; i++) if (Math.abs(e[i] - this.view[i]) > (i < 12 ? TURN_EPS : MOVE_EPS)) turned = true;
      if (turned || !this.hasView) {
        this.view.set(e);
        this.m4.multiplyMatrices(this.cullProjection(camera), this.m4.copy(camera.matrixWorld).invert());
        this.frustum.setFromProjectionMatrix(this.m4, (camera as THREE.PerspectiveCamera).coordinateSystem);
        this.hasView = true;
        turned = true;
      }
    }
    if (boxes !== this.boxes) this.setBoxes(boxes);
    const R = this.radius, C = GRASS_CELL_M;
    const need: { ci: number; cj: number; d: number; k: number }[] = [];
    const i0 = Math.floor((camX - R) / C), i1 = Math.floor((camX + R) / C);
    const j0 = Math.floor((camZ - R) / C), j1 = Math.floor((camZ + R) / C);
    for (let cj = j0; cj <= j1; cj++)
      for (let ci = i0; ci <= i1; ci++) {
        if (!this.ground.cellOK(ci, cj)) continue;
        const d = cellDist(ci, cj, camX, camZ);
        if (d >= R) continue;
        const k = this.key(ci, cj);
        if (!this.cells.has(k) || this.stale.has(k)) need.push({ ci, cj, d, k });
      }
    // stale cells first (a building went up on them), then nearest first
    need.sort((a, b) => Number(this.stale.has(b.k)) - Number(this.stale.has(a.k)) || a.d - b.d);
    const t0 = performance.now();
    const budget = this.first ? BUILD_MS_FIRST : BUILD_MS;
    let built = 0;
    for (const w of need) {
      if (built > 0 && performance.now() - t0 > budget) break;
      this.cells.set(w.k, buildCell(this.ground, w.ci, w.cj, this.boxes));
      this.stale.delete(w.k);
      built++;
    }
    this.first = false;
    // evict far cells
    for (const [k, c] of this.cells) {
      if (cellDist(c.ci, c.cj, camX, camZ) > R + KEEP_EXTRA_M) {
        this.cells.delete(k);
        this.stale.delete(k);
      }
    }
    this.stats.cells = this.cells.size;
    if (built > 0 || this.dirty || turned || !(Math.hypot(camX - this.lastX, camZ - this.lastZ) < MOVE_EPS)) {
      this.compose(camX, camZ);
      this.lastX = camX;
      this.lastZ = camZ;
      this.dirty = false;
    }
  }

  /** The camera's projection, widened by VIEW_MARGIN each way (perspective cameras; others as they are). */
  private cullProjection(camera: THREE.Camera): THREE.Matrix4 {
    const pc = camera as THREE.PerspectiveCamera;
    if (!pc.isPerspectiveCamera) return camera.projectionMatrix;
    const v = (pc.fov * Math.PI) / 360; // half the vertical angle
    const h = Math.atan(Math.tan(v) * pc.aspect);
    const cap = Math.PI / 2 - 0.05;
    const v2 = Math.min(cap, v + VIEW_MARGIN), h2 = Math.min(cap, h + VIEW_MARGIN);
    const c = this.cullCam;
    c.fov = (v2 * 360) / Math.PI;
    c.aspect = Math.tan(h2) / Math.tan(v2);
    c.near = pc.near;
    c.far = pc.far;
    c.coordinateSystem = pc.coordinateSystem;
    c.updateProjectionMatrix();
    return c.projectionMatrix;
  }

  /** New box list: cells touched by an added or removed box are rebuilt. */
  private setBoxes(boxes: readonly BoxLike[]): void {
    const keyOf = (b: BoxLike) => `${b.min.join(',')};${b.max.join(',')}`;
    const was = new Map(this.boxes.map((b) => [keyOf(b), b]));
    const now = new Map(boxes.map((b) => [keyOf(b), b]));
    const changed: BoxLike[] = [];
    for (const [k, b] of now) if (!was.has(k)) changed.push(b);
    for (const [k, b] of was) if (!now.has(k)) changed.push(b);
    this.boxes = boxes;
    const C = GRASS_CELL_M;
    for (const b of changed)
      for (let cj = Math.floor((b.min[2] - 0.1) / C); cj <= Math.floor((b.max[2] + 0.1) / C); cj++)
        for (let ci = Math.floor((b.min[0] - 0.1) / C); ci <= Math.floor((b.max[0] + 0.1) / C); ci++) {
          const k = this.key(ci, cj);
          if (this.cells.has(k)) this.stale.add(k);
        }
    this.dirty = true;
  }

  /** Writes every visible candidate (thinned and shrunk toward the radius) into the instance buffers. */
  private compose(camX: number, camZ: number): void {
    const R = this.radius;
    const counts = new Int32Array(NV);
    // pass 1: count
    const pick = (cb: (c: Cell, o: number, keep: number, d: number) => void) => {
      for (const c of this.cells.values()) {
        if (this.hasView && !this.inView(c)) continue;
        for (let i = 0; i < c.n; i++) {
          const o = i * STRIDE;
          const d = Math.hypot(c.data[o] - camX, c.data[o + 2] - camZ);
          if (d >= R) continue;
          const keep = grassKeep(d, R);
          if (c.data[o + 4] >= keep * this.density) continue;
          cb(c, o, keep, d);
        }
      }
    };
    pick((c, o) => counts[c.data[o + 5]]++);
    for (let v = 0; v < NV; v++) counts[v] = Math.min(counts[v], capacityOf(v));
    const w = new Int32Array(NV);
    // per variant: did any value in the used part of its buffers change (only those are uploaded)
    const changed = new Uint8Array(NV);
    pick((c, o, keep) => {
      const v = c.data[o + 5];
      const s = this.slots[v];
      if (w[v] >= counts[v]) return;
      const i = w[v]++;
      const m = s.mesh.instanceMatrix.array as Float32Array;
      // shrink and sink toward the edge of the layer (full size until the fade is half over)
      const sc = c.data[o + 6] * (0.45 + 0.55 * Math.min(1, keep * 2));
      const sink = (1 - Math.min(1, keep * 2)) * 0.03;
      const ca = Math.cos(c.data[o + 3]) * sc, sa = Math.sin(c.data[o + 3]) * sc;
      const q = i * 16;
      const ch =
        put(m, q, ca) | put(m, q + 1, 0) | put(m, q + 2, -sa) | put(m, q + 3, 0) |
        put(m, q + 4, 0) | put(m, q + 5, sc) | put(m, q + 6, 0) | put(m, q + 7, 0) |
        put(m, q + 8, sa) | put(m, q + 9, 0) | put(m, q + 10, ca) | put(m, q + 11, 0) |
        put(m, q + 12, c.data[o]) | put(m, q + 13, c.data[o + 1] - sink) | put(m, q + 14, c.data[o + 2]) | put(m, q + 15, 1);
      const t = s.tint.array as Float32Array;
      changed[v] |= ch | put(t, i * 3, c.data[o + 7]) | put(t, i * 3 + 1, c.data[o + 8]) | put(t, i * 3 + 2, c.data[o + 9]);
    });
    let inst = 0, tris = 0;
    for (let v = 0; v < NV; v++) {
      const s = this.slots[v];
      // upload only the used part, and only when it changed (a shorter count needs no upload)
      if (counts[v] > s.count) changed[v] = 1;
      s.count = counts[v];
      s.mesh.count = counts[v];
      s.mesh.visible = counts[v] > 0;
      if (changed[v] && counts[v] > 0) {
        // the renderer clears the ranges once it has uploaded them; ranges still there were never
        // uploaded (not drawn since), so the new range also covers them
        const im = s.mesh.instanceMatrix;
        const n = Math.max(counts[v], (im.updateRanges[0]?.count ?? 0) / 16);
        im.clearUpdateRanges();
        im.addUpdateRange(0, n * 16);
        im.needsUpdate = true;
        s.tint.clearUpdateRanges();
        s.tint.addUpdateRange(0, n * 3);
        s.tint.needsUpdate = true;
      }
      inst += counts[v];
      tris += counts[v] * s.tris;
    }
    this.stats.instances = inst;
    this.stats.triangles = tris;
  }

  /** Does the cell's box (grass height range, a little margin) touch the view frustum? */
  private inView(c: Cell): boolean {
    const C = GRASS_CELL_M, e = 0.3;
    this.box.min.set(c.ci * C - e, c.yMin - e, c.cj * C - e);
    this.box.max.set((c.ci + 1) * C + e, c.yMax + 0.6, (c.cj + 1) * C + e);
    return this.frustum.intersectsBox(this.box);
  }

  /** Cells (by index) that would be composed for the current view. */
  visibleCells(): [number, number][] {
    const out: [number, number][] = [];
    for (const c of this.cells.values()) if (!this.hasView || this.inView(c)) out.push([c.ci, c.cj]);
    return out;
  }

  /** The drawn instances of one cell as [x, y, z] triples (for tests and debugging). */
  cellInstances(ci: number, cj: number, camX: number, camZ: number): number[][] {
    const c = this.cells.get(this.key(ci, cj));
    const out: number[][] = [];
    if (!c) return out;
    for (let i = 0; i < c.n; i++) {
      const o = i * STRIDE;
      const d = Math.hypot(c.data[o] - camX, c.data[o + 2] - camZ);
      if (d < this.radius && c.data[o + 4] < grassKeep(d, this.radius)) out.push([c.data[o], c.data[o + 1], c.data[o + 2]]);
    }
    return out;
  }

  dispose(): void {
    for (const s of this.slots) {
      s.mesh.geometry.dispose();
      s.mesh.dispose();
      this.group.remove(s.mesh);
    }
    this.material.dispose();
  }
}

/** a[i] = v (as float32); 1 if that changed it */
function put(a: Float32Array, i: number, v: number): number {
  const f = Math.fround(v);
  if (a[i] === f) return 0;
  a[i] = f;
  return 1;
}

function cellDist(ci: number, cj: number, x: number, z: number): number {
  const C = GRASS_CELL_M;
  const dx = Math.max(ci * C - x, 0, x - (ci + 1) * C);
  const dz = Math.max(cj * C - z, 0, z - (cj + 1) * C);
  return Math.hypot(dx, dz);
}
