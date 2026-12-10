// Voxel terrain (design §5.2): the heightfield drawn as 12.5 cm columns. Each
// column's top is columnTop() (voxlook.ts), the one definition feet and grass
// share. The map is cut into 8 m chunks; each chunk is meshed at a step chosen
// by its distance to the camera (0.125 / 0.25 / 0.5 m) into merged top quads,
// step-side quads and chunk-edge skirts. Chunks are drawn through 32 m region
// meshes (few draw calls). All colour comes from the material: it is computed
// per grain from the world position, the column top and the face direction,
// lit by a low-resolution light map baked from the heightfield.
import { sunShade } from './look/sun';
import * as THREE from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  dot,
  float,
  floor,
  fract,
  length,
  mix,
  mod,
  pow,
  positionWorld,
  select,
  sin,
  smoothstep,
  texture,
  time,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { type Heightfield, MATCH_BANDS, type MapData, SUN, type V3, paletteOf, sunOf } from './terrain';
import { VOX, columnTop } from './voxlook';

/** Chunk edge length (m). */
export const CHUNK_M = 8;
/** Chunks per region mesh edge (a region is one draw call). */
const REGION_CHUNKS = 4;
/** Depth of the skirt hung below every chunk-edge column (covers lod mismatches between chunks). */
const SKIRT_M = 0.5;
/** A chunk goes coarser only once it is this much past the lod distance (no flip-flop at the edge). */
const LOD_HYST_M = 4;
/** Chunk rebuilds per update after the first (smooth frames while the camera moves). */
const REBUILDS_PER_UPDATE = 4;
/** ...and only while the chunks built this update took less than this (ms): a frame never spends long remeshing */
const REBUILD_MS = 1.5;
/** Steps up to this tall keep the grass colour on their side (no green-top / brown-side bands). */
const LOW_STEP_M = 0.25;

/** Terrain step for a chunk `distM` from the camera; `scale` shortens the lod distances (graphics quality). */
export function lodStep(distM: number, scale = 1): number {
  if (distM < VOX.terrainLodM[0] * scale) return VOX.terrainStep;
  if (distM < VOX.terrainLodM[1] * scale) return VOX.terrainStep * 2;
  return VOX.terrainStep * 4;
}

// scratch for chunkQuads (grown on demand)
let kBuf = new Int32Array(0);
let seen = new Uint8Array(0);
let topBuf = new Float32Array(0);
let sideBuf = new Float32Array(0);
let skirtBuf = new Float32Array(0);

/**
 * Quads of one chunk [x0, x0+sizeM) × [z0, z0+sizeM) at `step` (sizeM a multiple of step,
 * x0/z0 multiples of step).
 * - tops: equal-height columns merged into rectangles, `[x0, z0, x1, z1, y]`.
 * - sides: every step between neighbouring columns, including the step to the column just
 *   outside the chunk, `[x0, z0, x1, z1, yLow, yHigh]`; runs with the same pair of heights are
 *   joined along the edge. The face points toward the lower column: normal = up × (x1−x0, z1−z0).
 * - skirts: on every chunk-edge column, a face (pointing out of the chunk) from the lower of the
 *   column and its outside neighbour down by SKIRT_M, so a neighbour chunk drawn at another step
 *   leaves no gap. Same layout as sides.
 */
export function chunkQuads(
  heightAt: (x: number, z: number) => number,
  x0: number,
  z0: number,
  sizeM: number,
  step: number,
): { tops: Float32Array; sides: Float32Array; skirts: Float32Array } {
  const n = Math.round(sizeM / step);
  const w = n + 2;
  if (kBuf.length < w * w) kBuf = new Int32Array(w * w);
  if (seen.length < n * n) seen = new Uint8Array(n * n);
  if (topBuf.length < n * n * 5) topBuf = new Float32Array(n * n * 5);
  if (sideBuf.length < 2 * n * (n + 1) * 6) sideBuf = new Float32Array(2 * n * (n + 1) * 6);
  if (skirtBuf.length < 4 * n * 6) skirtBuf = new Float32Array(4 * n * 6);
  const K = kBuf;
  // column heights in steps, with a one-column border outside the chunk
  for (let j = -1; j <= n; j++)
    for (let i = -1; i <= n; i++) {
      const t = columnTop(heightAt, x0 + (i + 0.5) * step, z0 + (j + 0.5) * step, step);
      K[(j + 1) * w + i + 1] = Math.round(t / step);
    }
  const k = (i: number, j: number) => K[(j + 1) * w + i + 1];

  // tops: greedy rectangles
  seen.fill(0, 0, n * n);
  let nt = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      if (seen[j * n + i]) continue;
      const h = k(i, j);
      let iw = 1;
      while (i + iw < n && !seen[j * n + i + iw] && k(i + iw, j) === h) iw++;
      let jh = 1;
      grow: while (j + jh < n) {
        for (let a = i; a < i + iw; a++) if (seen[(j + jh) * n + a] || k(a, j + jh) !== h) break grow;
        jh++;
      }
      for (let b = j; b < j + jh; b++) seen.fill(1, b * n + i, b * n + i + iw);
      topBuf[nt++] = x0 + i * step;
      topBuf[nt++] = z0 + j * step;
      topBuf[nt++] = x0 + (i + iw) * step;
      topBuf[nt++] = z0 + (j + jh) * step;
      topBuf[nt++] = h * step;
    }

  // sides: x-planes (between columns e-1 and e) then z-planes, runs along the edge
  let ns = 0;
  const side = (ax: number, az: number, bx: number, bz: number, lo: number, hi: number) => {
    sideBuf[ns++] = ax;
    sideBuf[ns++] = az;
    sideBuf[ns++] = bx;
    sideBuf[ns++] = bz;
    sideBuf[ns++] = lo * step;
    sideBuf[ns++] = hi * step;
  };
  for (let e = 0; e <= n; e++) {
    const x = x0 + e * step;
    for (let j = 0; j < n; ) {
      const a = k(e - 1, j), b = k(e, j);
      let r = j + 1;
      while (r < n && k(e - 1, r) === a && k(e, r) === b) r++;
      if (a > b) side(x, z0 + j * step, x, z0 + r * step, b, a); // +x
      else if (b > a) side(x, z0 + r * step, x, z0 + j * step, a, b); // −x
      j = r;
    }
  }
  for (let e = 0; e <= n; e++) {
    const z = z0 + e * step;
    for (let i = 0; i < n; ) {
      const a = k(i, e - 1), b = k(i, e);
      let r = i + 1;
      while (r < n && k(r, e - 1) === a && k(r, e) === b) r++;
      if (a > b) side(x0 + r * step, z, x0 + i * step, z, b, a); // +z
      else if (b > a) side(x0 + i * step, z, x0 + r * step, z, a, b); // −z
      i = r;
    }
  }

  // skirts: per chunk edge, pointing out of the chunk
  let nk = 0;
  const skirt = (ax: number, az: number, bx: number, bz: number, top: number) => {
    skirtBuf.set([ax, az, bx, bz, top * step - SKIRT_M, top * step], nk);
    nk += 6;
  };
  const x1 = x0 + n * step, z1 = z0 + n * step;
  for (const [edge, inner, outer] of [
    [0, 0, -1],
    [1, n - 1, n],
  ] as const) {
    // x-planes: x = x0 (normal −x) or x1 (normal +x)
    for (let j = 0; j < n; ) {
      const t = Math.min(k(inner, j), k(outer, j));
      let r = j + 1;
      while (r < n && Math.min(k(inner, r), k(outer, r)) === t) r++;
      if (edge === 0) skirt(x0, z0 + r * step, x0, z0 + j * step, t);
      else skirt(x1, z0 + j * step, x1, z0 + r * step, t);
      j = r;
    }
    // z-planes: z = z0 (normal −z) or z1 (normal +z)
    for (let i = 0; i < n; ) {
      const t = Math.min(k(i, inner), k(i, outer));
      let r = i + 1;
      while (r < n && Math.min(k(r, inner), k(r, outer)) === t) r++;
      if (edge === 0) skirt(x0 + i * step, z0, x0 + r * step, z0, t);
      else skirt(x0 + r * step, z1, x0 + i * step, z1, t);
      i = r;
    }
  }
  return { tops: topBuf.slice(0, nt), sides: sideBuf.slice(0, ns), skirts: skirtBuf.slice(0, nk) };
}

// ---------------------------------------------------------------- light map

const sstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Per heightfield vertex (n×n, RGBA in [0,1]): R sun light (wrapped diffuse of the smooth
 * surface × soft horizon shadow, softly posterised), G hollow occlusion, B plateau-rim light,
 * A cliffness (steep slope).
 */
export function bakeGroundLight(hf: Heightfield, SUN: V3 = SUN0): Float32Array {
  const { n, cell, h } = hf;
  const H = (i: number, j: number) => h[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  const blur = (R: number) => {
    const tmp = new Float32Array(n * n), out = new Float32Array(n * n);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let k = -R; k <= R; k++) s += H(i + k, j);
        tmp[j * n + i] = s / (2 * R + 1);
      }
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let k = -R; k <= R; k++) s += tmp[Math.min(n - 1, Math.max(0, j + k)) * n + i];
        out[j * n + i] = s / (2 * R + 1);
      }
    return out;
  };
  const b4 = blur(4), b12 = blur(12);
  const sunXZ = Math.hypot(SUN[0], SUN[2]);
  const sunTan = SUN[1] / sunXZ;
  const sdx = SUN[0] / sunXZ, sdz = SUN[2] / sunXZ;
  const out = new Float32Array(n * n * 4);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const y = H(i, j);
      const x = i * cell, z = j * cell;
      const gx = (H(i + 1, j) - H(i - 1, j)) / (2 * cell);
      const gz = (H(i, j + 1) - H(i, j - 1)) / (2 * cell);
      const slope = Math.hypot(gx, gz);
      const nl = Math.hypot(gx, 1, gz);
      const N: V3 = [-gx / nl, 1 / nl, -gz / nl];
      let horizon = -Infinity;
      for (let d = cell; d < 70; d += cell) horizon = Math.max(horizon, (hf.heightAt(x + sdx * d, z + sdz * d) - y - 0.2) / d);
      const lit = 1 - sstep(sunTan - 0.12, sunTan + 0.18, horizon);
      let dif = (N[0] * SUN[0] + N[1] * SUN[1] + N[2] * SUN[2] + 0.35) / 1.35;
      dif = Math.max(0, dif) * lit;
      dif = dif + (Math.round(dif * 4) / 4 - dif) * 0.35;
      const cav = b4[j * n + i] - y;
      const wide = b12[j * n + i] - y;
      const ao = 1 - sstep(0, 3.5, cav) * 0.16 - sstep(0, 6, wide) * 0.08;
      const rim = sstep(0.4, 2.2, -cav) * (1 - sstep(0.9, 1.6, slope));
      const o = (j * n + i) * 4;
      out[o] = Math.min(1, Math.max(0, dif));
      out[o + 1] = Math.min(1, Math.max(0, ao));
      out[o + 2] = rim;
      out[o + 3] = sstep(0.75, 1.25, slope);
    }
  return out;
}

const SUN0 = SUN;
const lightCache = new WeakMap<Heightfield, Float32Array>();
/** bakeGroundLight(hf, sun), computed once per heightfield (terrain and grass share it; a map has one sun). */
export function groundLight(hf: Heightfield, sun: V3 = SUN0): Float32Array {
  let l = lightCache.get(hf);
  if (!l) lightCache.set(hf, (l = bakeGroundLight(hf, sun)));
  return l;
}

function dataTexture(rgba: Float32Array, w: number, h: number): THREE.DataTexture {
  const u8 = new Uint8Array(rgba.length);
  for (let i = 0; i < rgba.length; i++) u8[i] = Math.round(Math.min(1, Math.max(0, rgba[i])) * 255);
  const t = new THREE.DataTexture(u8, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

/** Water mask (grid×grid) softened over ~2 cells: R = how near/in water; G = stone flags, B = cobbled
 * street, A = gravel lane (map.paved 1, 2, 3). */
function waterNear(map: MapData): Float32Array {
  const g = map.grid, R = 2;
  const out = new Float32Array(g * g * 4);
  for (let j = 0; j < g; j++)
    for (let i = 0; i < g; i++) {
      let s = 0;
      for (let b = -R; b <= R; b++)
        for (let a = -R; a <= R; a++) {
          const ii = Math.min(g - 1, Math.max(0, i + a)), jj = Math.min(g - 1, Math.max(0, j + b));
          s += map.water[jj * g + ii];
        }
      out[(j * g + i) * 4] = s / ((2 * R + 1) * (2 * R + 1));
      const pv = map.paved?.[j * g + i] ?? 0;
      out[(j * g + i) * 4 + 1] = pv === 1 ? 1 : 0;
      out[(j * g + i) * 4 + 2] = pv === 2 ? 1 : 0;
      out[(j * g + i) * 4 + 3] = pv === 3 ? 1 : 0;
    }
  return out;
}

// ---------------------------------------------------------------- material

const hex = (s: string) => {
  const v = parseInt(s.slice(1), 16);
  return vec3(((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255);
};
const pal = (c: readonly number[]) => vec3(c[0], c[1], c[2]);
const hexRGB = (s: string): [number, number, number] => {
  const v = parseInt(s.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};
// sRGB; mixed in sRGB and converted to linear at the end, like the old baked colours
const COL = {
  moss: hex('#4e7236'),
  grassRim: hex('#557f34'),
  soilA: hex('#7a5434'),
  soilB: hex('#93704a'),
  soilD: hex('#5a3e28'),
  rockMoss: hex('#5c7a3c'),
  crack: hex('#3c3631'),
  rockLight: hex('#a89680'),
  rockDark: hex('#857d74'),
  flagA: hex('#bfb59b'),
  flagB: hex('#a89e86'),
  grout: hex('#7b725f'),
  settA: hex('#9c968b'),
  settB: hex('#837e76'),
  joint: hex('#5d5850'),
  laneA: hex('#b59c74'),
  laneB: hex('#a38862'),
  pebbleL: hex('#cdbf9f'),
  pebbleD: hex('#85704f'),
};

type N = THREE.Node<'float'>;
type V2 = THREE.Node<'vec2'>;

/** Hoskins hash, vec2 → [0,1). */
function hash12(p: V2): N {
  let p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  p3 = p3.add(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}
/** Hoskins hash, vec3 → [0,1). */
function hash13(p: THREE.Node<'vec3'>): N {
  let p3 = fract(p.mul(0.1031));
  p3 = p3.add(dot(p3, p3.zyx.add(31.32)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}
/** Smooth value noise in [0,1]. */
function vnoise(p: V2): N {
  const i = floor(p), f = fract(p);
  const u = f.mul(f).mul(f.mul(-2).add(3));
  const a = hash12(i), b = hash12(i.add(vec2(1, 0))), c = hash12(i.add(vec2(0, 1))), d = hash12(i.add(vec2(1, 1)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

function terrainMaterial(map: MapData, light: THREE.Texture, water: THREE.Texture): THREE.MeshBasicNodeMaterial {
  const G = VOX.terrainStep;
  const SUN = sunOf(map);
  const TG = map.theme?.ground;
  const { n, cell, size } = map.hf;
  const P = positionWorld;
  const face = attribute('aFace', 'vec3'); // yTop, riser, dir + 8·lowStep
  const code = face.z;
  const low = code.greaterThan(7.5);
  const dir = select(low, code.sub(8), code);
  const isTop = dir.lessThan(0.5);
  const isX = dir.greaterThan(0.5).and(dir.lessThan(2.5));
  const isZ = dir.greaterThan(2.5);
  const sgn = select(dir.lessThan(1.5).or(dir.greaterThan(2.5).and(dir.lessThan(3.5))), float(1), float(-1));
  const nx = select(isX, sgn, float(0)), nz = select(isZ, sgn, float(0)), ny = select(isTop, float(1), float(0));
  const yTop = face.x, riser = face.y;

  // grain coordinates: side points are nudged into the higher column they belong to
  const gx = floor(P.x.sub(nx.mul(0.02)).div(G)), gz = floor(P.z.sub(nz.mul(0.02)).div(G));
  const row = floor(P.y.sub(ny.mul(0.02)).div(G));
  const cc = vec2(gx, gz).add(0.5).mul(G); // column centre
  const yq = row.add(0.5).mul(G); // grain row centre
  const dist = length(P.sub(cameraPosition));
  const jAmp = float(1).sub(smoothstep(35, 90, dist));
  // low steps are shaded as steps only up close; from 30 m they fade into their top's colour and
  // light (well before the 60 m switch to coarser steps), so far slopes show no contour stripes
  const nearK = float(1).sub(smoothstep(30, 55, dist));

  const L = texture(light, cc.div(cell).add(0.5).div(n));
  const wm = texture(water, cc.div(size));
  const wet = smoothstep(0.04, 0.5, wm.r);
  const B = map.bands ?? MATCH_BANDS;
  const PALETTE = paletteOf(map);
  // the map's cliff stone (its look), else the terrain's own
  const rockLight = map.cliff ? pal(map.cliff.light) : COL.rockLight;
  const rockDark = map.cliff ? pal(map.cliff.dark) : COL.rockDark;
  // paved ground (the town's plaza and stairs): stone flags 1 m × 0.75 m in offset rows, grout lines
  const paved = wm.g.greaterThan(0.5);
  const fz = cc.y.div(0.75);
  const frow = floor(fz);
  const fx = cc.x.add(mod(frow, 2).mul(0.5));
  const flag = vec2(floor(fx), frow);
  const grout = fract(fx).lessThan(G * 0.9).or(fract(fz).lessThan(G * 1.2));
  let paveC = mix(COL.flagA, COL.flagB, hash12(flag.add(3.1))).mul(hash12(flag.add(17.9)).mul(0.12).add(0.94));
  paveC = select(grout, COL.grout, paveC);
  // cobbled streets: square setts 0.5 m in offset rows, dark joints; gravel lanes: packed earth, pebbles
  const street = wm.b.greaterThan(0.5);
  const lane = wm.a.greaterThan(0.5).and(paved.not()).and(street.not());
  const sz = cc.y.div(0.5);
  const srow = floor(sz);
  const sx = cc.x.div(0.5).add(mod(srow, 2).mul(0.5));
  const sett = vec2(floor(sx), srow);
  const joint = fract(sx).lessThan(G * 1.6).or(fract(sz).lessThan(G * 1.6));
  let settC = mix(COL.settA, COL.settB, hash12(sett.add(7.3))).mul(hash12(sett.add(1.9)).mul(0.14).add(0.93));
  settC = select(joint, COL.joint, settC);
  const pebble = hash12(cc.mul(8.0).floor().add(2.2));
  let laneC = mix(COL.laneA, COL.laneB, vnoise(cc.mul(0.6).add(5.1)));
  laneC = select(pebble.lessThan(0.1), COL.pebbleL, select(pebble.greaterThan(0.93), COL.pebbleD, laneC));

  // --- the theme's ground detail (M10) over a top colour; emit = glowing lava (added after the light)
  let emit: THREE.Node<'vec3'> = vec3(0, 0, 0);
  let emitSet = false; // topCol runs twice (tops, low risers): the glow is worked out once
  const flat = float(1).sub(L.a);
  const themeTop = (c0: THREE.Node<'vec3'>, y: N, n1: N, n2: N, grassy: N): THREE.Node<'vec3'> => {
    let c = c0;
    const g = TG!;
    if (g.moss > 0) {
      const mp = clamp(vnoise(cc.mul(0.11).add(vec2(17.3, -4.1))).sub(0.52).mul(3), 0, 1).mul(g.moss).mul(grassy);
      c = mix(c, mix(hex('#3d5a2c'), hex('#55703a'), n1), mp.mul(0.8));
    }
    if (g.cracks > 0) {
      // dry mud: crack lines on the drier patches
      const dryP = smoothstep(0.35, 0.6, n2).mul(g.cracks);
      const line = abs(vnoise(cc.mul(0.75).add(vec2(7.1, 2.9))).sub(0.5)).lessThan(0.03);
      c = mix(c, c.mul(0.7), select(line, dryP, float(0)));
      c = mix(c, c.mul(vec3(1.08, 1.0, 0.86)), dryP.mul(0.35));
    }
    if (g.sand > 0) {
      const low = float(1).sub(smoothstep(B.bank[1], B.low[1] + 0.8, y));
      const sk = clamp(smoothstep(0.0, 0.3, wm.r).add(low.mul(0.85)), 0, 1).mul(g.sand).mul(flat);
      const ripple = fract(cc.x.mul(0.9).add(cc.y.mul(0.35)).add(vnoise(cc.mul(0.3)).mul(2))).lessThan(0.18);
      const sandC = pal(hexRGB(g.sandColor)).mul(select(ripple, float(0.93), float(1))).mul(n1.mul(0.1).add(0.95));
      c = mix(c, sandC, clamp(sk.mul(1.4).sub(0.2), 0, 1));
    }
    if (g.ash > 0) {
      const ap = clamp(vnoise(cc.mul(0.06).add(vec2(3.3, 9.1))).sub(0.3).mul(2.2), 0, 1).mul(g.ash);
      c = mix(c, mix(hex('#3e3a38'), hex('#5a5450'), n2), ap.mul(0.85));
    }
    if (g.lava > 0 && !emitSet) {
      emitSet = true;
      // glowing cracks in the low ground, fading out up the slopes; pulsing slowly
      const lowK = float(1).sub(smoothstep(B.low[1] + 1, B.mid[1], y)).mul(flat).mul(float(1).sub(wet));
      // jagged: a fine noise bends the crack line; only where a slow noise says the crust is broken
      const crack = abs(vnoise(cc.mul(0.3).add(vec2(11.7, 5.3))).add(vnoise(cc.mul(1.7)).mul(0.12)).sub(0.56));
      const broken = smoothstep(0.45, 0.6, vnoise(cc.mul(0.035).add(vec2(2.2, 8.8))));
      const wide = float(0.006).add(vnoise(cc.mul(0.05)).mul(0.016)).mul(broken);
      const k = float(1).sub(smoothstep(wide.mul(0.4), wide, crack)).mul(lowK).mul(g.lava);
      const pulse = sin(time.mul(1.6).add(cc.x.mul(0.21)).add(cc.y.mul(0.17))).mul(0.25).add(0.75);
      c = mix(c, hex('#2a1a14'), clamp(k.mul(3), 0, 1).mul(0.7));
      emit = emit.add(mix(hex('#ff5a10'), hex('#ffb040'), k).mul(k).mul(pulse).mul(1.6));
    }
    if (g.snow > 0) {
      const line = smoothstep(g.snowLine - 4, g.snowLine + 6, y);
      const drift = vnoise(cc.mul(0.13).add(vec2(-7.7, 3.1)));
      const sk = clamp(drift.add(line.mul(0.6)).sub(1 - g.snow).mul(3), 0, 1).mul(smoothstep(0.15, 0.6, flat)).mul(float(1).sub(wet.mul(0.8)));
      c = mix(c, mix(hex('#dfe8f0'), hex('#f4f8fb'), n1), sk);
    }
    if (g.petals > 0) {
      const ph = hash12(vec2(gx, gz).add(91.7));
      const pk = ph.lessThan(float(g.petals * 0.035).mul(grassy).mul(nearK).mul(smoothstep(0.45, 0.7, n1.add(n2.mul(0.5)))));
      const pc = g.petalColors.map((h) => pal(hexRGB(h)));
      const pi = hash12(vec2(gx, gz).add(13.3));
      const petal = select(pi.lessThan(0.25), pc[0], select(pi.lessThan(0.5), pc[1 % pc.length], select(pi.lessThan(0.75), pc[2 % pc.length], pc[3 % pc.length])));
      c = select(pk, petal, c);
    }
    return c;
  };

  // --- top of a column at cc, height y
  const topCol = (y: N) => {
    const n1 = vnoise(cc.mul(0.07).add(41.7)), n2 = vnoise(cc.mul(0.28).add(vec2(-13.1, 42.2))), n3 = vnoise(cc.mul(0.9).add(vec2(43.3, 7.9)));
    let c = mix(pal(PALETTE.bed), pal(PALETTE.bank), smoothstep(B.bank[0], B.bank[1], y));
    c = mix(c, pal(PALETTE.low), smoothstep(B.low[0], B.low[1], y));
    c = mix(c, pal(PALETTE.mid), smoothstep(B.mid[0], B.mid[1], y).mul(0.9));
    c = mix(c, pal(PALETTE.high), smoothstep(B.high[0], B.high[1], y));
    const grassy = smoothstep(B.low[0], B.low[1], y);
    // warm / cool drift, dry patches, moss
    c = c.mul(mix(vec3(0.88, 1.0, 1.05), vec3(1.1, 1.03, 0.82), smoothstep(0.25, 0.75, n1)));
    c = mix(c, pal(PALETTE.high), clamp(n2.sub(0.6).mul(2), 0, 0.45).mul(grassy));
    c = mix(c, COL.moss, clamp(n3.oneMinus().sub(0.68).mul(2), 0, 0.6).mul(grassy));
    // steep ground: rocky ledges
    c = mix(c, mix(rockDark, rockLight, n3), L.a.mul(0.85));
    if (TG) c = themeTop(c, y, n1, n2, grassy);
    return c;
  };

  // --- side of a cliff (riser > LOW_STEP_M)
  const u = gx.add(gz).add(1).mul(G); // along-the-wall coordinate, per grain
  const depth = yTop.sub(yq);
  const rimC = mix(COL.grassRim, COL.soilB, vnoise(vec2(u.mul(2), yq)).mul(0.25));
  const soilT = vnoise(vec2(u.mul(0.4), 5.5)).mul(0.2).add(0.12);
  let soilC = mix(COL.soilA, COL.soilB, vnoise(vec2(u.mul(1.3), yq.mul(3))));
  soilC = mix(soilC, COL.soilD, select(hash12(vec2(gx.add(gz), row).add(7.7)).lessThan(0.08), float(0.7), float(0)));
  const warp = vnoise(vec2(u.mul(0.18), 1.5)).sub(0.5).mul(0.35).add(vnoise(vec2(u.mul(1.1), yq)).sub(0.5).mul(0.08));
  const s = yq.add(warp).div(0.3);
  const band = floor(s.add(vnoise(vec2(floor(s), 3.5)).mul(0.6)));
  const h1 = hash12(vec2(band, 9.3)), h2 = hash12(vec2(band, 17.7));
  let rockC = mix(rockDark, rockLight, h1)
    .mul(mix(vec3(1.05, 1.0, 0.92), vec3(0.94, 0.97, 1.04), h2))
    .mul(vnoise(vec2(u.mul(0.05), yq.mul(0.1))).mul(0.24).add(0.88));
  if (TG && TG.strataK > 0) {
    // the theme's strata: broad bands of its four colours, warped along the wall
    const sb = floor(yq.add(warp.mul(2)).div(TG.strataM).add(vnoise(vec2(u.mul(0.03), 7.7)).mul(1.5)));
    const sh = hash12(vec2(sb, 41.3));
    const sc = TG.strata.map((h) => pal(hexRGB(h)));
    const strC = select(sh.lessThan(0.3), sc[0], select(sh.lessThan(0.55), sc[1], select(sh.lessThan(0.8), sc[2], sc[3])));
    rockC = mix(rockC, strC.mul(vnoise(vec2(u.mul(0.4), yq.mul(0.6))).mul(0.16).add(0.92)), TG.strataK);
  }
  if (TG && TG.basalt > 0) {
    // columnar joints: vertical columns ~0.7 m wide, each its own shade, dark seams between
    const col = floor(u.div(0.75));
    const seam = fract(u.div(0.75)).lessThan(G * 1.3).or(fract(yq.div(2.6).add(hash12(vec2(col, 3.1)))).lessThan(0.05));
    rockC = rockC.mul(hash12(vec2(col, 8.8)).mul(0.28).add(0.86));
    rockC = mix(rockC, hex('#1c1918'), select(seam, float(0.75 * TG.basalt), float(0)));
  }
  const crack = abs(vnoise(vec2(u.mul(1.4), yq.mul(0.8))).sub(0.5)).lessThan(0.02).and(vnoise(vec2(u.mul(0.5), yq.mul(0.5))).greaterThan(0.45));
  rockC = mix(rockC, COL.crack, select(crack, float(0.6), float(0)));
  const mv = vnoise(vec2(u.mul(0.7), yq.mul(0.9))).add(clamp(depth.oneMinus().sub(0.6), 0, 0.4).mul(0.5));
  rockC = mix(rockC, COL.rockMoss, clamp(mv.sub(0.7).mul(2.5), 0, 0.7).mul(TG ? Math.min(1.5, TG.cliffMoss) : 1));
  if (TG && TG.snow > 0) {
    // snow on the ledges: the top grain of every rock step, and drifts on the upper rows
    const ledge = depth.lessThan(G * 1.5).or(depth.lessThan(G * 3).and(hash12(vec2(u.mul(8).floor(), row)).lessThan(0.4)));
    rockC = mix(rockC, hex('#e8eff5'), select(ledge, float(Math.min(1, TG.snow * 1.1)), float(0)));
  }
  // the grass lip and soil only under a column that is not itself on the cliff face: a steep
  // slope's columns are all rock, so the strata run on across them (no repeated green bands)
  const layered = L.a.lessThan(0.5);
  const cliffC = select(layered.and(depth.lessThan(0.07)), rimC, select(layered.and(depth.lessThan(soilT)), soilC, rockC));

  let c = select(isTop, topCol(P.y), select(low, topCol(yTop).mul(nearK.mul(-0.06).add(1)), cliffC));
  // paved: flags on top, their cut stone on the risers (stairs), never grass or soil
  const course = floor(yq.div(G * 3));
  const cutC = select(fract(yq.div(G * 3)).lessThan(0.34), COL.grout, mix(COL.flagA, COL.flagB, hash12(vec2(floor(u.div(0.75).add(mod(course, 2).mul(0.5))), course).add(5.3))));
  c = select(paved, select(isTop, paveC, cutC), c);
  c = select(street.and(paved.not()), select(isTop, settC, cutC), c);
  c = select(lane.and(isTop), laneC, c);
  // water's edge: wet and dark
  c = mix(c, mix(c, pal(PALETTE.bed), 0.4).mul(0.8), wet);
  // per-grain value jitter (faded with distance so far ground does not shimmer)
  c = c.mul(hash13(vec3(gx, row, gz)).mul(2).sub(1).mul(0.07).mul(jAmp).add(1));

  // --- light: baked sun/shadow of the smooth surface, turned per face
  const wrap = (d: N) => clamp(d.add(0.35).div(1.35), 0, 1);
  const faceDif = wrap(float(SUN[0]).mul(nx).add(float(SUN[1]).mul(ny)).add(float(SUN[2]).mul(nz)));
  // low steps turn only half way up close and not at all far away (soft steps in the grass, not
  // dark contour lines)
  const turn = clamp(faceDif.div((SUN[1] + 0.35) / 1.35), 0, 1.15);
  // cliff walls keep their turn up close and half of it far away (steep slopes drawn in coarse
  // steps do not read as a pyramid of light ledges and dark risers)
  const dif = L.r.mul(select(low, mix(float(1), turn, nearK.mul(0.5)), mix(float(1), turn, nearK.mul(0.5).add(0.5))));
  const shade = dif.mul(0.48).add(0.7).mul(select(isTop, float(1), select(low, nearK.mul(-0.05).add(1), nearK.mul(-0.05).add(0.95))));
  const amb = mix(pal(PALETTE.shadowTint), vec3(1, 1, 1), dif).mul(0.38).add(0.62);
  // creases at a wall's foot darker, its top edge (the lip) lighter
  const above = P.y.sub(yTop.sub(riser));
  const creaseK = select(low, nearK.mul(0.1), float(0.22));
  const crease = select(isTop, float(1), smoothstep(0, 0.07, above).sub(1).mul(creaseK).add(1));
  const lip = select(isTop.or(low), float(1), select(yTop.sub(P.y).lessThan(0.02), float(1.12), float(1)));
  let v = c.mul(shade).mul(amb).mul(vec3(PALETTE.sun[0], PALETTE.sun[1], 1)).mul(L.g).mul(crease).mul(lip);
  v = v.add(select(isTop, L.b.mul(0.1), float(0)));
  // look-hq: the sun's shadow map over the baked light (only the sun's share of it)
  v = v.mul(sunShade(clamp(dif.mul(1.25), 0, 1)));
  if (map.light !== undefined && map.light !== 1) v = v.mul(map.light);
  if (TG && TG.lava > 0) v = v.add(select(isTop.or(low), emit, vec3(0, 0, 0)));
  const m = new THREE.MeshBasicNodeMaterial();
  m.colorNode = vec4(pow(clamp(v, 0, 1), vec3(2.2)), 1);
  m.name = 'voxterrain';
  return m;
}

// ---------------------------------------------------------------- chunks & regions

interface Chunk {
  x0: number;
  z0: number;
  size: number;
  step: number; // 0 = not built
  pos: Float32Array; // 4 vertices × xyz per quad
  face: Float32Array; // 4 vertices × (yTop, riser, code) per quad
  yMin: number;
  yMax: number;
  region: number;
}

interface Region {
  chunks: number[];
  mesh: THREE.Mesh | null;
  dirty: boolean;
  /** the far group whose one mesh draws this region now (then it has no mesh of its own) */
  owner: FarGroup | null;
}

/**
 * Far terrain as fewer draw calls: a square of regions (2×2, and 4×4 made of four of those) that lies wholly past
 * the last lod ring is drawn as one mesh. Its chunks are all at the coarsest step and stay so while it is merged,
 * so the mesh is built once; when the camera comes near it splits back into its regions (or its 2×2 groups).
 */
interface FarGroup {
  regions: number[];
  chunks: number[];
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  kids: FarGroup[];
  mesh: THREE.Mesh | null;
  merged: boolean;
}

/** a far group merges this far (m) past the last lod ring, and splits again at FAR_SPLIT_M past it (hysteresis) */
const FAR_MERGE_M = 14;
const FAR_SPLIT_M = 6;

/**
 * Whether a far group at `distM` (camera to its box, on the ground plane) is drawn merged: past the last lod ring
 * `lodM` by FAR_MERGE_M, and once merged until it is nearer than FAR_SPLIT_M past it. Both are beyond the
 * chunks' own hysteresis (LOD_HYST_M), so no chunk of a merged group wants a finer step.
 */
export function farMerged(distM: number, lodM: number, merged: boolean): boolean {
  return distM > lodM + (merged ? FAR_SPLIT_M : FAR_MERGE_M);
}

/** Vertex data for a chunk's quads (4 vertices each). */
function chunkVerts(q: ReturnType<typeof chunkQuads>, step: number): { pos: Float32Array; face: Float32Array; yMin: number; yMax: number } {
  const nq = q.tops.length / 5 + q.sides.length / 6 + q.skirts.length / 6;
  const pos = new Float32Array(nq * 12), face = new Float32Array(nq * 12);
  let o = 0, yMin = Infinity, yMax = -Infinity;
  const put = (x: number, y: number, z: number, yTop: number, riser: number, code: number) => {
    pos[o] = x;
    pos[o + 1] = y;
    pos[o + 2] = z;
    face[o] = yTop;
    face[o + 1] = riser;
    face[o + 2] = code;
    o += 3;
  };
  const t = q.tops;
  for (let i = 0; i < t.length; i += 5) {
    const [x0, z0, x1, z1, y] = [t[i], t[i + 1], t[i + 2], t[i + 3], t[i + 4]];
    put(x0, y, z0, y, 0, 0);
    put(x0, y, z1, y, 0, 0);
    put(x1, y, z1, y, 0, 0);
    put(x1, y, z0, y, 0, 0);
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
  }
  const lowMax = Math.max(LOW_STEP_M, step) + 1e-4;
  const walls = (s: Float32Array, skirt: boolean) => {
    for (let i = 0; i < s.length; i += 6) {
      const [ax, az, bx, bz, lo, hi] = [s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4], s[i + 5]];
      // normal = up × d: d along +z → +x (1), −z → −x (2), −x → +z (3), +x → −z (4)
      const dir = bz > az ? 1 : bz < az ? 2 : bx < ax ? 3 : 4;
      const riser = skirt ? 0 : hi - lo;
      const code = dir + (riser <= lowMax ? 8 : 0);
      put(bx, lo, bz, hi, riser, code);
      put(ax, lo, az, hi, riser, code);
      put(ax, hi, az, hi, riser, code);
      put(bx, hi, bz, hi, riser, code);
      if (lo < yMin) yMin = lo;
    }
  };
  walls(q.sides, false);
  walls(q.skirts, true);
  return { pos, face, yMin, yMax };
}

/**
 * Disposes a region's geometry but not the index it shares with every other region: three's renderer drops the GPU
 * buffers of a disposed geometry's attributes, its index included, and every region drawn next would upload the shared
 * index again and rebuild its vertex array (a region rebuild per lod change, many a second while the camera moves).
 */
export function releaseGeometry(g: THREE.BufferGeometry): void {
  g.index = null;
  g.dispose();
}

export class VoxTerrain {
  readonly group = new THREE.Group();
  /** After each update: chunks in total, rebuilt this update, still waiting, quads drawn, meshes (draw calls at most). */
  readonly stats = { chunks: 0, rebuilt: 0, pending: 0, quads: 0, meshes: 0 };
  /** the 4×4-region far groups (each with its 2×2 kids) */
  private readonly far: FarGroup[] = [];
  /** the camera position, lod scale and merge switch of the last full pass over the chunks */
  private passX = NaN;
  private passZ = NaN;
  private passScale = NaN;
  private passMerge = true;
  /** false: every region keeps its own mesh (tests of the region path, debugging) */
  mergeFar = true;
  private readonly chunks: Chunk[] = [];
  private readonly regions: Region[] = [];
  private readonly material: THREE.MeshBasicNodeMaterial;
  private readonly textures: THREE.Texture[];
  private index: THREE.BufferAttribute | null = null;
  private first = true;
  /** the lod distances × this (graphics quality; a change remeshes over the next updates) */
  distScale = 1;

  constructor(private readonly map: MapData) {
    this.group.name = 'terrain';
    const { hf } = map;
    const light = dataTexture(groundLight(hf, sunOf(map)), hf.n, hf.n);
    const water = dataTexture(waterNear(map), map.grid, map.grid);
    this.textures = [light, water];
    this.material = terrainMaterial(map, light, water);
    const nc = Math.ceil(hf.size / CHUNK_M);
    const nr = Math.ceil(nc / REGION_CHUNKS);
    for (let r = 0; r < nr * nr; r++) this.regions.push({ chunks: [], mesh: null, dirty: false, owner: null });
    for (let j = 0; j < nc; j++)
      for (let i = 0; i < nc; i++) {
        const region = Math.floor(j / REGION_CHUNKS) * nr + Math.floor(i / REGION_CHUNKS);
        // the last row/column reaches past the map edge (250 → 256), where heightAt clamps
        const x0 = i * CHUNK_M, z0 = j * CHUNK_M, size = CHUNK_M;
        this.regions[region].chunks.push(this.chunks.length);
        this.chunks.push({ x0, z0, size, step: 0, pos: new Float32Array(0), face: new Float32Array(0), yMin: 0, yMax: 0, region });
      }
    this.stats.chunks = this.chunks.length;
    const group = (ri0: number, rj0: number, n: number): FarGroup => {
      const g: FarGroup = { regions: [], chunks: [], x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity, kids: [], mesh: null, merged: false };
      for (let rj = rj0; rj < Math.min(nr, rj0 + n); rj++)
        for (let ri = ri0; ri < Math.min(nr, ri0 + n); ri++) {
          g.regions.push(rj * nr + ri);
          for (const ci of this.regions[rj * nr + ri].chunks) {
            const c = this.chunks[ci];
            g.chunks.push(ci);
            g.x0 = Math.min(g.x0, c.x0);
            g.z0 = Math.min(g.z0, c.z0);
            g.x1 = Math.max(g.x1, c.x0 + c.size);
            g.z1 = Math.max(g.z1, c.z0 + c.size);
          }
        }
      return g;
    };
    for (let rj = 0; rj < nr; rj += 4)
      for (let ri = 0; ri < nr; ri += 4) {
        const g = group(ri, rj, 4);
        for (let kj = rj; kj < Math.min(nr, rj + 4); kj += 2)
          for (let ki = ri; ki < Math.min(nr, ri + 4); ki += 2) g.kids.push(group(ki, kj, 2));
        this.far.push(g);
      }
  }

  /** Picks each chunk's step from its distance to (camX, camZ); remeshes chunks whose step changed. */
  update(camX: number, camZ: number): void {
    // nothing waiting and the camera within half a metre of the last full pass: no chunk's step can have changed
    // (the lod rings have 4 m of hysteresis), so the 4000-odd chunks are not walked again
    if (!this.first && this.stats.pending === 0 && this.passScale === this.distScale && this.passMerge === this.mergeFar
      && Math.abs(camX - this.passX) < 0.5 && Math.abs(camZ - this.passZ) < 0.5) {
      this.stats.rebuilt = 0;
      return;
    }
    this.passX = camX;
    this.passZ = camZ;
    this.passScale = this.distScale;
    this.passMerge = this.mergeFar;
    const want: { c: number; step: number; d: number }[] = [];
    for (let ci = 0; ci < this.chunks.length; ci++) {
      const c = this.chunks[ci];
      const dx = Math.max(c.x0 - camX, 0, camX - (c.x0 + c.size));
      const dz = Math.max(c.z0 - camZ, 0, camZ - (c.z0 + c.size));
      const d = Math.hypot(dx, dz);
      let step = lodStep(d, this.distScale);
      if (c.step && step > c.step) {
        // coarser only once well past the edge
        step = Math.max(c.step, lodStep(Math.max(0, d - LOD_HYST_M), this.distScale));
      }
      if (step !== c.step) want.push({ c: ci, step, d });
    }
    want.sort((a, b) => a.d - b.d);
    const max = this.first ? want.length : Math.min(want.length, REBUILDS_PER_UPDATE);
    // time-sliced: at least one chunk a frame, more while within REBUILD_MS (a region remesh follows each)
    const t0 = performance.now();
    let n = 0;
    while (n < max && (this.first || n === 0 || performance.now() - t0 < REBUILD_MS)) {
      this.buildChunk(want[n].c, want[n].step);
      n++;
    }
    this.first = false;
    this.stats.rebuilt = n;
    this.stats.pending = want.length - n;
    this.mergeGroups(camX, camZ);
    for (const r of this.regions) if (r.dirty && !r.owner) this.buildRegion(r);
  }

  /** merges and splits the far groups for this camera position (a 4×4 group first, else each of its 2×2 kids) */
  private mergeGroups(camX: number, camZ: number): void {
    const lodM = VOX.terrainLodM[1] * this.distScale, coarse = VOX.terrainStep * 4;
    const want = (g: FarGroup): boolean => {
      if (!this.mergeFar || g.regions.length < 2) return false;
      const dx = Math.max(g.x0 - camX, 0, camX - g.x1), dz = Math.max(g.z0 - camZ, 0, camZ - g.z1);
      if (!farMerged(Math.hypot(dx, dz), lodM, g.merged)) return false;
      for (const ci of g.chunks) if (this.chunks[ci].step !== coarse) return false;
      return true;
    };
    for (const g of this.far) {
      const all = want(g);
      // the kids first: a kid that splits frees its regions before the parent (or nobody) takes them
      for (const k of g.kids) this.setMerged(k, !all && want(k));
      this.setMerged(g, all);
    }
  }

  private setMerged(g: FarGroup, on: boolean): void {
    if (on === g.merged) return;
    g.merged = on;
    if (!on) {
      if (g.mesh) {
        this.stats.quads -= (g.mesh.geometry.drawRange.count as number) / 6;
        releaseGeometry(g.mesh.geometry);
        this.group.remove(g.mesh);
        g.mesh = null;
        this.stats.meshes--;
      }
      for (const ri of g.regions) {
        const r = this.regions[ri];
        if (r.owner !== g) continue;
        r.owner = null;
        r.dirty = true;
      }
      return;
    }
    for (const ri of g.regions) {
      const r = this.regions[ri];
      r.owner = g;
      r.dirty = false;
      if (!r.mesh) continue;
      this.stats.quads -= (r.mesh.geometry.drawRange.count as number) / 6;
      releaseGeometry(r.mesh.geometry);
      this.group.remove(r.mesh);
      r.mesh = null;
      this.stats.meshes--;
    }
    g.mesh = this.meshOf(g.chunks, null);
    g.mesh.name = 'terrain-far';
  }

  private buildChunk(ci: number, step: number): void {
    const c = this.chunks[ci];
    const v = chunkVerts(chunkQuads(this.map.visualHeightAt ?? this.map.hf.heightAt, c.x0, c.z0, c.size, step), step);
    Object.assign(c, v, { step });
    this.regions[c.region].dirty = true;
  }

  private sharedIndex(quads: number): THREE.BufferAttribute {
    if (!this.index || this.index.count < quads * 6) {
      let cap = 1024;
      while (cap < quads) cap *= 2;
      const idx = new Uint32Array(cap * 6);
      for (let q = 0; q < cap; q++) idx.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3], q * 6);
      this.index = new THREE.BufferAttribute(idx, 1);
    }
    return this.index;
  }

  private buildRegion(r: Region): void {
    r.dirty = false;
    r.mesh = this.meshOf(r.chunks, r.mesh);
  }

  /** one mesh of these chunks' quads: a new one, or `mesh` with its geometry replaced */
  private meshOf(chunks: readonly number[], mesh: THREE.Mesh | null): THREE.Mesh {
    let floats = 0;
    for (const ci of chunks) floats += this.chunks[ci].pos.length;
    const pos = new Float32Array(floats), face = new Float32Array(floats);
    let o = 0, yMin = Infinity, yMax = -Infinity, x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const ci of chunks) {
      const c = this.chunks[ci];
      pos.set(c.pos, o);
      face.set(c.face, o);
      o += c.pos.length;
      yMin = Math.min(yMin, c.yMin);
      yMax = Math.max(yMax, c.yMax);
      x0 = Math.min(x0, c.x0);
      z0 = Math.min(z0, c.z0);
      x1 = Math.max(x1, c.x0 + c.size);
      z1 = Math.max(z1, c.z0 + c.size);
    }
    const quads = floats / 12;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aFace', new THREE.BufferAttribute(face, 3));
    g.setIndex(this.sharedIndex(quads));
    g.setDrawRange(0, quads * 6);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(x0, yMin, z0), new THREE.Vector3(x1, yMax, z1));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    if (mesh) {
      this.stats.quads -= (mesh.geometry.drawRange.count as number) / 6;
      releaseGeometry(mesh.geometry);
      mesh.geometry = g;
    } else {
      mesh = new THREE.Mesh(g, this.material);
      mesh.name = 'terrain-region';
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.stats.meshes++;
    }
    this.stats.quads += quads;
    return mesh;
  }

  dispose(): void {
    let indexFreed = false;
    const groups = this.far.flatMap((g) => [g, ...g.kids]);
    for (const r of [...this.regions, ...groups]) {
      if (!r.mesh) continue;
      // the last holder of the shared index takes it along (the first one disposed here)
      if (!indexFreed && r.mesh.geometry.index === this.index) {
        r.mesh.geometry.dispose();
        indexFreed = true;
      } else releaseGeometry(r.mesh.geometry);
      this.group.remove(r.mesh);
      r.mesh = null;
    }
    this.material.dispose();
    for (const t of this.textures) t.dispose();
    for (const g of groups) g.merged = false;
    for (const r of this.regions) r.owner = null;
    this.stats.quads = 0;
    this.stats.meshes = 0;
  }
}
