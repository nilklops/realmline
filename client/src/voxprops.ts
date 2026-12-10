// Bridges, railings and rocks as 4.4 cm voxel models (Task 5). Each prop is two grids sharing an origin:
// `walk` = the surfaces that match the collision box (deck planks, railing rail+posts, rock body),
// `deco` = everything that may leave the box (legs, braces, stringers, rope, rock skirt).
import { sunShadeFlat } from './look/sun';
import { foliageFlatFactor } from './look/foliage';
import { materialColor } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type MeshArrays, meshVoxArrays, mergeArrays } from './voxcore';
import { VOX, VoxGrid, coarsen, meshVox } from './voxlook';
import { type Heightfield, type Prop, valueNoise } from './terrain';
import { TOWN_PROP_KINDS } from './props/props';

export interface PropParts {
  walk: VoxGrid;
  deco: VoxGrid;
  /** corner of grain (0,0,0) in world metres, shared by both grids */
  origin: [number, number, number];
  grain: number;
}

const WOOD = [0x9a6e44, 0x8a5e38, 0xa77a4c, 0x7c5432];
const BEAM = 0x5e4028;
const BEAM_LIGHT = 0x6e4a2e;
const ROPE = 0xc8b27e;
const IRON = 0x4a4644;
const STONE = [0xa29c92, 0x97918a, 0x8c867e];
const STONE_DARK = 0x6f6a63;
const MOSS = [0x5c7e3a, 0x4e6e32, 0x68893f];

const LEG_SPACING_M = 4;
const LEG_INSET_M = 0.5;
const MAX_DEPTH_M = 12;
const ROCK_PAD_M = 0.35;

function hash(a: number, b: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

export function propParts(p: Prop, hf: Heightfield, grain: number = VOX.propGrain): PropParts {
  if (p.kind === 'rock') return rockParts(p, hf, grain);
  if (p.kind === 'pier' || p.kind === 'platform' || p.kind === 'station') return worldParts(p, hf, Math.max(grain, BIG_GRAIN));
  const g = grain;
  const sx = p.max[0] - p.min[0], sz = p.max[2] - p.min[2];
  const alongX = sx >= sz;
  const L = Math.ceil((alongX ? sx : sz) / g - 1e-6);
  const W = Math.ceil((alongX ? sz : sx) / g - 1e-6);
  const thick = Math.max(1, Math.ceil((p.max[1] - p.min[1]) / g - 1e-6));
  const bridge = p.kind === 'bridge';
  // world loop round 3b: 苔橋村's bridges (look 'moss'): stone slabs on stone piers, moss on the slabs and hanging
  const moss = p.look === 'moss';

  // legs first: they decide how deep the grid goes
  const legs: { al: number; gy0: number; deep: boolean }[] = [];
  let ylow = p.min[1];
  const legW = 4;
  const acs = [Math.round(0.35 / g), W - Math.round(0.35 / g) - legW];
  if (bridge) {
    const len = (alongX ? sx : sz) - 2 * LEG_INSET_M;
    const n = Math.max(2, Math.round(len / LEG_SPACING_M) + 1);
    for (let k = 0; k < n; k++) {
      const al = Math.round((LEG_INSET_M + (k * len) / (n - 1)) / g - legW / 2);
      legs.push({ al, gy0: 0, deep: false });
    }
    // world loop: a leg line whose ground lies deeper than the grid reaches (a high bridge over a ravine: its stone
    // piers carry the deck there) is left out; its legs used to stop in mid-air 12 m down
    for (const l of legs) {
      const gs = acs.map((ac) => legGround(p, hf, g, alongX, l.al, ac, legW));
      l.deep = gs.some((y) => y < p.min[1] - MAX_DEPTH_M + 0.2);
      if (!l.deep) for (const y of gs) ylow = Math.min(ylow, y - 0.1);
    }
    // the stone abutments at both ends sit on the banks
    for (const al of [0, L - 1])
      for (let ac = 0; ac < W; ac += 4) ylow = Math.min(ylow, Math.max(p.min[1] - MAX_DEPTH_M, groundAt(p, hf, g, alongX, al, ac) - 0.1));
    ylow = Math.max(ylow, p.min[1] - MAX_DEPTH_M);
  }
  const H = Math.ceil((p.max[1] - ylow) / g - 1e-6);
  const origin: [number, number, number] = [p.min[0], p.max[1] - H * g, p.min[2]];
  const gx = alongX ? L : W, gz = alongX ? W : L;
  const walk = new VoxGrid(gx, H, gz);
  const deco = new VoxGrid(gx, H, gz);
  const put = (gr: VoxGrid, al: number, ac: number, y: number, c: number) =>
    alongX ? gr.set(al, y, ac, c) : gr.set(ac, y, al, c);
  const hMin = H - thick, top = H - 1;

  if (bridge) {
    for (let al = 0; al < L; al++) {
      const plank = Math.floor(al / 5);
      const gap = !moss && al % 5 === 4 && al !== L - 1;
      const wc = WOOD[Math.floor(hash(plank, 7) * 4)];
      for (let ac = 0; ac < W; ac++) {
        if (gap) continue;
        for (let y = top - 2; y <= top; y++) put(walk, al, ac, y, wc);
        if ((ac === 3 || ac === W - 4) && al % 5 === 1) put(walk, al, ac, top, IRON); // nail heads
      }
    }
    // stringers under the planks: three long beams
    const sw = 5;
    for (const ac0 of [Math.round(W * 0.12), Math.floor((W - sw) / 2), W - Math.round(W * 0.12) - sw])
      for (let al = 0; al < L; al++)
        for (let ac = ac0; ac < ac0 + sw; ac++) for (let y = hMin; y <= top - 3; y++) put(deco, al, ac, y, BEAM);
    // trestle legs, a cross beam on each leg line, X braces between the pair
    for (const l of legs) {
      for (let al = l.al - 1; al < l.al + legW + 1; al++)
        for (let ac = 2; ac < W - 2; ac++) for (let y = hMin - 3; y < hMin; y++) put(deco, al, ac, y, BEAM_LIGHT);
      if (l.deep) continue;
      let legBottom = hMin - 3;
      for (const ac of acs) {
        const gy = Math.max(0, Math.floor((legGround(p, hf, g, alongX, l.al, ac, legW) - 0.05 - origin[1]) / g));
        legBottom = Math.min(legBottom, gy);
        for (let y = gy; y < hMin - 3; y++)
          for (let a = 0; a < legW; a++) for (let c = 0; c < legW; c++) put(deco, l.al + a, ac + c, y, BEAM);
      }
      const drop = Math.min(20, hMin - 3 - legBottom - 2);
      const x0 = acs[0] + legW, x1 = acs[1] - 1;
      if (drop >= 6 && x1 > x0 && !moss) {
        const span = x1 - x0;
        const mid = l.al + legW / 2 - 1;
        for (let s = 0; s <= span; s++) {
          const y1 = hMin - 4 - Math.round((s * drop) / span);
          const y2 = hMin - 4 - Math.round(((span - s) * drop) / span);
          for (let a = 0; a < 2; a++)
            for (let t = 0; t < 2; t++) {
              put(deco, mid + a, x0 + s, y1 - t, BEAM);
              put(deco, mid + a, x0 + s, y2 - t, BEAM);
            }
        }
      }
    }
    // the abutments: coursed stone under each end of the deck, from the bank up to the stringers (the deck no
    // longer ends on bare ground in mid-slope)
    const AB = Math.round(0.9 / g), course = Math.round(0.3 / g), blk = Math.round(0.45 / g);
    for (const [a0, a1] of [[0, AB], [L - AB, L]])
      for (let al = a0; al < a1; al++)
        for (let ac = 0; ac < W; ac++) {
          const gr = groundAt(p, hf, g, alongX, al, ac);
          if (gr < origin[1] || gr > p.min[1] - 0.1) continue;
          const gy = Math.max(0, Math.floor((gr - 0.05 - origin[1]) / g));
          for (let y = gy; y <= top - 3; y++) {
            const row = Math.floor(y / course), off = row % 2 ? blk >> 1 : 0;
            const joint = y % course === 0 || (ac + off) % blk === 0;
            const c = y > top - 6 || joint ? STONE_DARK : STONE[Math.floor(hash(Math.floor((ac + off) / blk), row) * 3)];
            put(deco, al, ac, y, c);
          }
        }
  } else {
    // railing: a rail along the top and posts every 2 m; the rope hangs between the posts
    const rw = Math.max(1, W - 2);
    const r0 = Math.floor((W - rw) / 2);
    for (let al = 0; al < L; al++) for (let ac = r0; ac < r0 + rw; ac++) for (let y = top - 2; y <= top; y++) put(walk, al, ac, y, WOOD[1]);
    const postStarts: number[] = [];
    const step = Math.round(2 / g);
    for (let a = 0; a < L - 4; a += step) postStarts.push(a);
    postStarts.push(L - 4);
    for (const a0 of postStarts)
      for (let al = Math.max(0, a0); al < a0 + 4; al++) for (let ac = 0; ac < W; ac++) for (let y = hMin; y <= top - 3; y++) put(walk, al, ac, y, BEAM);
    const cw = W >= 4 ? 2 : 1, c0 = Math.floor((W - cw) / 2);
    for (let i = 0; i + 1 < postStarts.length; i++) {
      const a0 = postStarts[i] + 4, a1 = postStarts[i + 1] - 1;
      for (let al = a0; al <= a1; al++) {
        const t = (al - a0 + 0.5) / (a1 - a0 + 1);
        const y = top - 5 - Math.round(Math.min(7, (top - hMin) * 0.3) * Math.sin(Math.PI * t));
        for (let ac = c0; ac < c0 + cw; ac++) for (let k = 0; k < 2; k++) put(deco, al, ac, y - k, ROPE);
      }
    }
  }
  if (moss) mossify(walk, deco);
  return { walk, deco, origin, grain: g };
}

/** a bridge or railing in stone gone green: every wooden grain to coursed stone, the tops mossed in patches, the
 * rope to hanging moss */
function mossify(walk: VoxGrid, deco: VoxGrid): void {
  for (const gr of [walk, deco]) {
    const { sx, sy, data } = gr;
    for (let i = 0; i < data.length; i++) {
      const c = data[i];
      if (!c || STONE.includes(c) || c === STONE_DARK) continue;
      const x = i % sx, y = Math.floor(i / sx) % sy, z = Math.floor(i / (sx * sy));
      if (c === ROPE) {
        data[i] = MOSS[Math.floor(hash(x * 7 + z, y) * 3)];
        continue;
      }
      const above = y + 1 < sy ? data[i + sx] : 0;
      const block = Math.floor(x / 9) * 31 + Math.floor(z / 9) * 17 + Math.floor(y / 4) * 7;
      if (!above && hash(Math.floor(x / 3) * 13 + Math.floor(z / 3), 41) < 0.45) data[i] = MOSS[Math.floor(hash(x, z) * 3)];
      else data[i] = y % 4 === 0 ? STONE_DARK : STONE[Math.floor(hash(block, 5) * 3)];
    }
  }
}

/** open world P1: the big pieces (a high bridge's pier, a station's platform and roof) are built at this grain */
const BIG_GRAIN = 0.088;
const ROOF = [0x5a4a7a, 0x4f416c];
/** P2: a station's roof by its look (the sorei lines azure; hoshimi and the rest violet) */
const ROOF_OF: Record<string, number[]> = { sorei: [0x3d6fae, 0x335f98] };
const PLANK_LIGHT = 0xb08a5c;

/**
 * Open world P1 props (world tiles' props.json):
 *  pier      a high bridge's stone pier, coursed, a dark cap under the deck, down to its box's foot
 *  platform  a station's platform: plank deck over a stone kerb, the stone down to the ground
 *  station   the roof slab only (its box: 3.1–3.5 m over the platform): tiles in the line's colour, four posts
 *            down to the platform (the platform's top is the box's foot − 3.6 m)
 */
function worldParts(p: Prop, hf: Heightfield, g: number): PropParts {
  const sx = p.max[0] - p.min[0], sz = p.max[2] - p.min[2];
  const nx = Math.max(1, Math.ceil(sx / g - 1e-6)), nz = Math.max(1, Math.ceil(sz / g - 1e-6));
  const cx = (p.min[0] + p.max[0]) / 2, cz = (p.min[2] + p.max[2]) / 2;
  let ylow = p.min[1];
  if (p.kind === 'station') ylow = p.min[1] - 3.6;
  else {
    for (const [x, z] of [[p.min[0], p.min[2]], [p.max[0], p.min[2]], [p.min[0], p.max[2]], [p.max[0], p.max[2]], [cx, cz]]) ylow = Math.min(ylow, hf.heightAt(x, z) - 0.1);
    ylow = Math.max(ylow, p.min[1] - MAX_DEPTH_M);
  }
  const H = Math.max(1, Math.ceil((p.max[1] - ylow) / g - 1e-6));
  const origin: [number, number, number] = [p.min[0], p.max[1] - H * g, p.min[2]];
  const walk = new VoxGrid(nx, H, nz);
  const deco = new VoxGrid(nx, H, nz);
  const top = H - 1;
  if (p.kind === 'pier') {
    const course = Math.round(0.5 / g);
    for (let y = 0; y < H; y++) {
      const cap = y >= top - Math.round(0.4 / g);
      for (let k = 0; k < nz; k++)
        for (let i = 0; i < nx; i++) {
          const block = Math.floor(i / Math.round(0.9 / g)) + Math.floor(k / Math.round(0.9 / g)) + Math.floor(y / course) * 7;
          const c = cap ? STONE_DARK : y % course === 0 ? STONE_DARK : STONE[Math.floor(hash(block, Math.floor(y / course)) * 3)];
          walk.set(i, y, k, c);
        }
    }
  } else if (p.kind === 'platform') {
    const deck = Math.round(0.12 / g);
    for (let y = 0; y < H; y++)
      for (let k = 0; k < nz; k++)
        for (let i = 0; i < nx; i++) {
          const edge = i < 2 || i >= nx - 2 || k < 2 || k >= nz - 2;
          const c = y > top - deck && !edge ? (Math.floor(k / Math.round(0.6 / g)) % 2 ? WOOD[0] : PLANK_LIGHT) : STONE[Math.floor(hash(i >> 3, (k >> 3) + y * 3) * 3)];
          walk.set(i, y, k, c);
        }
  } else {
    // the roof slab with eaves, stepped tiles
    const roof = ROOF_OF[p.look ?? ''] ?? ROOF;
    const slab = Math.max(2, Math.round((p.max[1] - p.min[1]) / g));
    for (let y = top - slab + 1; y <= top; y++)
      for (let k = 0; k < nz; k++)
        for (let i = 0; i < nx; i++) walk.set(i, y, k, y === top && (i + k) % 6 < 3 ? roof[1] : roof[0]);
    const pw = Math.max(2, Math.round(0.24 / g));
    for (const i0 of [Math.round(0.3 / g), nx - Math.round(0.3 / g) - pw])
      for (const k0 of [Math.round(0.6 / g), nz - Math.round(0.6 / g) - pw])
        for (let y = 0; y < top - slab + 1; y++) for (let a = 0; a < pw; a++) for (let b = 0; b < pw; b++) deco.set(i0 + a, y, k0 + b, BEAM);
  }
  return { walk, deco, origin, grain: g };
}

function legGround(p: Prop, hf: Heightfield, g: number, alongX: boolean, al: number, ac: number, w: number): number {
  let m = Infinity;
  for (const a of [0, w - 1, (w - 1) / 2])
    for (const c of [0, w - 1, (w - 1) / 2]) {
      const x = alongX ? p.min[0] + (al + a + 0.5) * g : p.min[0] + (ac + c + 0.5) * g;
      const z = alongX ? p.min[2] + (ac + c + 0.5) * g : p.min[2] + (al + a + 0.5) * g;
      m = Math.min(m, hf.heightAt(x, z));
    }
  return m;
}

/** the ground under grain column (al, ac) of a bridge's grid */
function groundAt(p: Prop, hf: Heightfield, g: number, alongX: boolean, al: number, ac: number): number {
  const x = p.min[0] + ((alongX ? al : ac) + 0.5) * g, z = p.min[2] + ((alongX ? ac : al) + 0.5) * g;
  return hf.heightAt(x, z);
}

/** Footprint scale by height fraction. */
function rockRadius(t: number): number {
  // full footprint at the foot and again at the top (the walkable face); a slight waist between
  return t <= 0.2 || t >= 0.9 ? 1 : 1 - 0.12 * Math.sin((Math.PI * (t - 0.2)) / 0.7);
}

/** Flat-topped boulder: body inside the box, a skirt flaring outside it, moss on top. */
function rockParts(p: Prop, hf: Heightfield, g: number): PropParts {
  const sx = p.max[0] - p.min[0], sy = p.max[1] - p.min[1], sz = p.max[2] - p.min[2];
  const a = sx / 2 - g / 2, b = sz / 2 - g / 2;
  const cx = (p.min[0] + p.max[0]) / 2, cz = (p.min[2] + p.max[2]) / 2;
  const pad = Math.ceil(ROCK_PAD_M / g);
  const nx = Math.ceil(sx / g - 1e-6), nz = Math.ceil(sz / g - 1e-6);
  const gx = nx + 2 * pad, gz = nz + 2 * pad;
  const ox = p.min[0] - pad * g, oz = p.min[2] - pad * g;
  let ylow = p.min[1];
  for (let j = 0; j < gz; j += 2)
    for (let i = 0; i < gx; i += 2) ylow = Math.min(ylow, hf.heightAt(ox + (i + 0.5) * g, oz + (j + 0.5) * g) - 0.06);
  ylow = Math.max(ylow, p.min[1] - 3);
  const H = Math.ceil((p.max[1] - ylow) / g - 1e-6);
  const oy = p.max[1] - H * g;
  const walk = new VoxGrid(gx, H, gz);
  const deco = new VoxGrid(gx, H, gz);
  const N = 2.6;
  const seed = Math.floor(p.min[0] * 13 + p.min[2] * 7);
  const inside = (dx: number, dz: number, ra: number, rb: number, noise: number): boolean => {
    const u = Math.abs(dx) / ra, v = Math.abs(dz) / rb;
    const w = Math.min(u, v) / (Math.max(u, v) + 1e-6);
    return Math.pow(u, N) + Math.pow(v, N) <= 1 - 0.5 * noise * w;
  };
  const colTop: number[] = new Array(gx * gz).fill(-1);
  for (let k = 0; k < gz; k++)
    for (let i = 0; i < gx; i++) {
      const wx = ox + (i + 0.5) * g, wz = oz + (k + 0.5) * g;
      const ground = hf.heightAt(wx, wz) - 0.06;
      for (let y = 0; y < H; y++) {
        const yc = oy + (y + 0.5) * g;
        const t = (yc - p.min[1]) / sy;
        const noise = t >= 0.9 ? 0 : valueNoise(wx * 2.3 + seed, yc * 2.3 + wz * 2.3);
        const r = rockRadius(t);
        const inBody = yc >= p.min[1] && inside(wx - cx, wz - cz, a * r, b * r, noise);
        if (inBody) {
          colTop[i + gx * k] = Math.max(colTop[i + gx * k], y);
          continue;
        }
        if (yc < ground) continue;
        const f = Math.max(0, ROCK_PAD_M * (1 - Math.max(0, yc - p.min[1]) / 0.5));
        if (f > 0 && inside(wx - cx, wz - cz, a * r + f, b * r + f, noise * 0.5)) {
          deco.set(i, y, k, STONE_DARK);
        }
      }
    }
  for (let k = 0; k < gz; k++)
    for (let i = 0; i < gx; i++) {
      const top = colTop[i + gx * k];
      if (top < 0) continue;
      const wx = ox + (i + 0.5) * g, wz = oz + (k + 0.5) * g;
            for (let y = 0; y < H; y++) {
        const yc = oy + (y + 0.5) * g;
        const wx2 = wx - cx, wz2 = wz - cz;
        const t = (yc - p.min[1]) / sy;
        const noise = t >= 0.9 ? 0 : valueNoise(wx * 2.3 + seed, yc * 2.3 + wz * 2.3);
        const r = rockRadius(t);
        if (!(yc >= p.min[1] && inside(wx2, wz2, a * r, b * r, noise))) continue;
        const mossy = y >= H - 3 || valueNoise(wx * 3 + yc * 1.9 + seed, wz * 3 - yc * 1.3) > 0.74;
        const base = STONE[Math.floor(hash((i >> 1) + (y >> 3) * 31, (k >> 1) + seed) * 3)];
        walk.set(i, y, k, mossy ? MOSS[Math.floor(hash(i, k) * 3)] : base);
      }
    }
  return { walk, deco, origin: [ox, oy, oz], grain: g };
}

function partsGeometry(parts: PropParts, grain: number, g: PropParts['walk'][], seed: number, rel: [number, number, number]): THREE.BufferGeometry {
  const origin: [number, number, number] = [parts.origin[0] - rel[0], parts.origin[1] - rel[1], parts.origin[2] - rel[2]];
  const geos = g
    .map((gr, i) => meshVox(gr, grain, { origin, seed: seed * 2 + i, columns: true, noBottom: true }))
    .filter((x) => x.getIndex()!.count > 0);
  // nothing to draw (a sliver of a prop): an empty mesh rather than mergeGeometries([]), which throws
  if (geos.length === 0) return meshVox(new VoxGrid(1, 1, 1), grain);
  if (geos.length === 1) return geos[0];
  const out = mergeGeometries(geos, false)!;
  for (const x of geos) x.dispose();
  return out;
}

/** partsGeometry as plain arrays (a worker builds these: world/props.worker.ts) */
function partsArrays(parts: PropParts, grain: number, g: PropParts['walk'][], seed: number, rel: [number, number, number]): MeshArrays {
  const origin: [number, number, number] = [parts.origin[0] - rel[0], parts.origin[1] - rel[1], parts.origin[2] - rel[2]];
  const arrs = g.map((gr, i) => meshVoxArrays(gr, grain, { origin, seed: seed * 2 + i, columns: true, noBottom: true })).filter((x) => x.index.length > 0);
  if (arrs.length === 0) return meshVoxArrays(new VoxGrid(1, 1, 1), grain);
  return mergeArrays(arrs);
}

/** one prop's fine and coarse meshes as arrays (positions relative to its box centre, returned), or null for a kind
 *  drawn elsewhere: the open world's props worker builds these off the main thread */
export function voxPropArrays(p: Prop, idx: number, hf: Heightfield): { fine: MeshArrays; far: MeshArrays; centre: [number, number, number] } | null {
  if (TOWN_PROP_KINDS.has(p.kind) || p.kind === 'scenery') return null;
  const parts = propParts(p, hf);
  const centre: [number, number, number] = [(p.min[0] + p.max[0]) / 2, (p.min[1] + p.max[1]) / 2, (p.min[2] + p.max[2]) / 2];
  return {
    fine: partsArrays(parts, parts.grain, [parts.walk, parts.deco], idx, centre),
    far: partsArrays(parts, parts.grain * 2, [coarsen(parts.walk), coarsen(parts.deco)], idx, centre),
    centre,
  };
}

/**
 * Bridges, railings and rocks: one LOD (fine, then 2x2x2 coarsened beyond VOX.propCoarseM) per prop, one
 * shared material. The kinds the town models draw (trees, walls, towers, the war maps' birches, belfry,
 * windmills: TOWN_PROP_KINDS) are skipped; TownPropsLoader draws them.
 */
export function buildVoxProps(props: Prop[], hf: Heightfield): THREE.Group {
  const grp = new THREE.Group();
  grp.name = 'props';
  const mat = voxPropsMaterial();
  props.forEach((p, idx) => {
    const lod = voxPropLod(p, idx, hf, mat);
    if (lod) grp.add(lod);
  });
  return grp;
}

/** the voxel props' material (no undersides are meshed: seen from below the planks show their back) */
export const voxPropsMaterial = (): THREE.MeshBasicMaterial => {
  const m = new THREE.MeshBasicNodeMaterial({ vertexColors: true, side: THREE.DoubleSide });
  m.colorNode = materialColor.mul(sunShadeFlat()).mul(foliageFlatFactor());
  return m as unknown as THREE.MeshBasicMaterial;
};

/** one prop's LOD (fine, then coarse beyond VOX.propCoarseM), or null for a kind drawn elsewhere (the open world
 *  builds its tiles' props one at a time: world/worldprops.ts) */
export function voxPropLod(p: Prop, idx: number, hf: Heightfield, mat: THREE.Material): THREE.LOD | null {
  if (TOWN_PROP_KINDS.has(p.kind) || p.kind === 'scenery') return null; // M11 dressing: drawn instanced by Scenery
  const parts = propParts(p, hf);
  const centre: [number, number, number] = [(p.min[0] + p.max[0]) / 2, (p.min[1] + p.max[1]) / 2, (p.min[2] + p.max[2]) / 2];
  const fine = new THREE.Mesh(partsGeometry(parts, parts.grain, [parts.walk, parts.deco], idx, centre), mat);
  const far = new THREE.Mesh(partsGeometry(parts, parts.grain * 2, [coarsen(parts.walk), coarsen(parts.deco)], idx, centre), mat);
  const lod = new THREE.LOD();
  lod.addLevel(fine, 0);
  lod.addLevel(far, VOX.propCoarseM);
  lod.position.set(...centre);
  lod.name = `prop-${p.kind}-${idx}`;
  return lod;
}

/** Frees a group made by buildVoxProps (geometries per mesh, the shared material once). */
export function disposeVoxProps(grp: THREE.Object3D): void {
  const mats = new Set<THREE.Material>();
  grp.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    for (const mt of [m.material].flat()) mats.add(mt as THREE.Material);
  });
  for (const mt of mats) mt.dispose();
}
