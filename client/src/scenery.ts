// Set dressing (M10): the theme's trees, rocks, ruins, huts, fences, banners, lanterns, shrines, reeds, spires,
// cinder cones and floating rocks, placed deterministically on ground nobody walks on (masks.png's unplayable
// cells, kept clear of every prop box such as a bridge deck, and of the playable cells by a margin) and on the
// apron past the map edge. Drawing only: nothing here is a collision box or touches the sim.
// Each model (kind × variant × look) is two InstancedMeshes, fine (12.5 cm grains) near and 4× coarser far;
// instances are binned in 64 m tiles, and a recompose (camera moved or turned) picks the tiles in the view and
// the level per instance by distance, up to the fog's end.
import { sunShadeFlat } from './look/sun';
import { foliage } from './look/foliage';
import * as THREE from 'three/webgpu';
import { attribute, float, mix, vec3, vec4 } from 'three/tsl';
import { treeSwayNode } from './sway';
import type { DressEntry, Theme } from './biome';
import { hexRGB } from './biome';
import { type Apron, outside } from './backdrop';
import { type MapData } from './terrain';
import { coarsen, meshVoxArrays, type MeshArrays } from './voxcore';
import { type SceneryKind, type SceneryLook, type SceneryModel, SCENERY_KINDS, SCENERY_VARIANTS, sceneryModel } from './scenerymodels';

/** one placed instance */
export interface Placed {
  kind: SceneryKind;
  look: SceneryLook;
  variant: number;
  x: number;
  y: number;
  z: number;
  /** quarter turns (0..3): the voxels stay on the world's axes */
  turn: number;
  scale: number;
  /** field: M11 battlefield dressing at a collision box (always drawn); decor: M11 low walk-through decor (near only) */
  zone: DressEntry['zone'] | 'landmark' | 'field' | 'decor';
}

function hash2(x: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 0x8da6b343) ^ Math.imul(z | 0, 0xd8163841) ^ Math.imul(seed | 0, 0xcb1ab31f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** footprint radius (m) per kind (the solid part at the ground; the placer keeps it on unwalkable cells) */
const FOOT: Partial<Record<SceneryKind, number>> = {};
const MODELS = new Map<string, SceneryModel>();
/** sceneryModel, built once per kind, variant and look */
export function modelOf(kind: SceneryKind, variant: number, look: SceneryLook): SceneryModel {
  const key = `${kind}/${variant}/${look}`;
  let m = MODELS.get(key);
  if (!m) MODELS.set(key, (m = sceneryModel(kind, variant, look)));
  return m;
}
/** the widest footprint of a kind's variants */
export const footOf = (kind: SceneryKind, look: SceneryLook): number => {
  if (FOOT[kind] === undefined) {
    let r = 0;
    for (let v = 0; v < SCENERY_VARIANTS[kind]; v++) r = Math.max(r, modelOf(kind, v, look).footprint);
    FOOT[kind] = r;
  }
  return FOOT[kind]!;
};
/** how far (m) a kind keeps from the nearest playable cell: crowns and roofs should not hang over a lane */
const CLEAR: Partial<Record<SceneryKind, number>> = {
  pine: 2.5, oak: 3.5, birch: 2, blossom: 2.5, olive: 2, cypress: 1.5, deadtree: 2, hut: 2.5, stilthut: 2.5, lighthouse: 4,
  hoodoo: 1.5, basalt: 1, icespire: 1.5, cinder: 2, ruinwall: 1.2, column: 1,
};
const clearOf = (kind: SceneryKind) => CLEAR[kind] ?? 0.8;

/**
 * Where the theme's dressing goes on a map. `apron` = the land past the edge (null: none). Pure and
 * deterministic: the same map gives the same list.
 */
export function placeScenery(map: MapData, theme: Theme, apron: Apron | null): Placed[] {
  const { hf, grid } = map;
  const S = hf.size, mc = S / grid;
  const playable = map.playable ?? map.territory;
  const out: Placed[] = [];
  // distance (m) from every cell to the nearest playable cell (two-pass chamfer), so a test is one lookup
  const dist = new Float32Array(grid * grid);
  for (let k = 0; k < dist.length; k++) dist[k] = playable[k] ? 0 : 1e9;
  const D1 = mc, D2 = mc * Math.SQRT2;
  for (let j = 0; j < grid; j++)
    for (let i = 0; i < grid; i++) {
      const k = j * grid + i;
      let d = dist[k];
      if (i > 0) d = Math.min(d, dist[k - 1] + D1);
      if (j > 0) {
        d = Math.min(d, dist[k - grid] + D1);
        if (i > 0) d = Math.min(d, dist[k - grid - 1] + D2);
        if (i < grid - 1) d = Math.min(d, dist[k - grid + 1] + D2);
      }
      dist[k] = d;
    }
  for (let j = grid - 1; j >= 0; j--)
    for (let i = grid - 1; i >= 0; i--) {
      const k = j * grid + i;
      let d = dist[k];
      if (i < grid - 1) d = Math.min(d, dist[k + 1] + D1);
      if (j < grid - 1) {
        d = Math.min(d, dist[k + grid] + D1);
        if (i < grid - 1) d = Math.min(d, dist[k + grid + 1] + D2);
        if (i > 0) d = Math.min(d, dist[k + grid - 1] + D2);
      }
      dist[k] = d;
    }
  // near water (within 4 m of a water cell)
  const wet = new Uint8Array(grid * grid);
  const R = Math.max(1, Math.ceil(4 / mc));
  for (let j = 0; j < grid; j++)
    for (let i = 0; i < grid; i++) {
      if (!map.water[j * grid + i]) continue;
      for (let b = -R; b <= R; b++) for (let a = -R; a <= R; a++) {
        const ii = i + a, jj = j + b;
        if (ii >= 0 && jj >= 0 && ii < grid && jj < grid) wet[jj * grid + ii] = 1;
      }
    }
  const cellOf = (x: number, z: number) => Math.min(grid - 1, Math.max(0, Math.floor(z / mc))) * grid + Math.min(grid - 1, Math.max(0, Math.floor(x / mc)));
  const boxes = hf.props;
  const inBox = (x: number, z: number, r: number) => {
    for (const b of boxes) if (x >= b.min[0] - r && x <= b.max[0] + r && z >= b.min[2] - r && z <= b.max[2] + r) return true;
    return false;
  };
  // flat enough: the ground under the footprint varies by at most 1.2 m (the models' roots reach 0.5-1 m down)
  const flatAt = (h: (x: number, z: number) => number, x: number, z: number, r: number): number | null => {
    const rr = Math.max(0.6, r);
    let lo = Infinity, hi = -Infinity;
    for (const [dx, dz] of [[0, 0], [rr, 0], [-rr, 0], [0, rr], [0, -rr], [rr * 0.7, rr * 0.7], [-rr * 0.7, -rr * 0.7], [rr * 0.7, -rr * 0.7], [-rr * 0.7, rr * 0.7]]) {
      const y = h(x + dx, z + dz);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    return hi - lo <= 1.2 ? lo + 0.05 : null;
  };
  const H = (x: number, z: number) => hf.heightAt(x, z);
  /** may a kind with footprint r stand at (x, z) inside the map? every cell under it (plus its clearance) unwalkable */
  const freeIn = (kind: SceneryKind, r: number, x: number, z: number): boolean => {
    if (x < r || z < r || x > S - r || z > S - r) return false;
    const need = r + clearOf(kind) + mc * 0.75;
    if (dist[cellOf(x, z)] < need) return false;
    if (inBox(x, z, r + 2)) return false;
    return true;
  };
  const byZone = (zone: DressEntry['zone']) => theme.dress.entries.filter((e) => e.zone === zone);
  const pickFrom = (es: DressEntry[], r: number): DressEntry | null => {
    let sum = 0;
    for (const e of es) sum += e.w;
    let a = r * sum;
    for (const e of es) if ((a -= e.w) <= 0) return e;
    return es[es.length - 1] ?? null;
  };
  const land = byZone('land'), wetE = byZone('wet'), edgeE = byZone('edge'), apronE = byZone('apron');
  // groves: a slow noise decides where trees gather (clearings between); rocks and small things go anywhere
  const grove = (x: number, z: number) => {
    const n = (Math.sin(x * 0.043 + z * 0.017) + Math.sin(z * 0.051 - x * 0.023) + Math.sin((x + z) * 0.019)) / 3;
    return n * 0.5 + 0.5;
  };
  const tree = new Set<SceneryKind>(['pine', 'oak', 'birch', 'blossom', 'olive', 'cypress', 'deadtree']);
  const place = (e: DressEntry, x: number, z: number, y: number, seed: number, zone: Placed['zone']) => {
    out.push({
      kind: e.kind, look: e.look, variant: Math.floor(hash2(x * 10, z * 10, seed + 5) * SCENERY_VARIANTS[e.kind]) % SCENERY_VARIANTS[e.kind],
      x, y, z, turn: Math.floor(hash2(x * 10, z * 10, seed + 6) * 4), scale: 0.88 + hash2(x * 10, z * 10, seed + 7) * 0.26, zone,
    });
  };

  // inside the map: a jittered lattice over the unwalkable ground
  // a fine lattice (thin rims and ledges get candidates too), thinned to the density
  const step0 = Math.sqrt(100 / Math.max(0.05, theme.dress.density * 2)); // the unwalkable ground inside is scarce: dress it thickly
  const step = Math.min(step0, 2.5), keepP = (step / step0) ** 2;
  for (let gz = step / 2; gz < S; gz += step)
    for (let gx = step / 2; gx < S; gx += step) {
      if (hash2(gx * 7, gz * 7, 10) > keepP) continue;
      const x = gx + (hash2(gx, gz, 11) - 0.5) * step * 0.9, z = gz + (hash2(gx, gz, 12) - 0.5) * step * 0.9;
      const c = cellOf(x, z);
      if (playable[c]) continue;
      const near = dist[c];
      let es = land;
      let zone: Placed['zone'] = 'land';
      if (wet[c] && wetE.length && hash2(gx, gz, 13) < 0.75) {
        es = wetE;
        zone = 'wet';
      } else if (near < 9 && edgeE.length && hash2(gx, gz, 14) < 0.22) {
        es = edgeE;
        zone = 'edge';
      }
      const e = pickFrom(es, hash2(gx, gz, 15));
      if (!e) continue;
      if (tree.has(e.kind) && grove(x, z) < 0.38) continue;
      const r = footOf(e.kind, e.look);
      if (!freeIn(e.kind, r, x, z)) continue;
      const y = flatAt(H, x, z, r);
      if (y === null) continue;
      place(e, x, z, y, 21, zone);
    }

  // past the edge: the apron, thinning with distance (none beyond ~A·0.8: the fog has it)
  if (apron && theme.dress.apronDensity > 0 && apronE.length) {
    const reach = Math.min(apron.A * 0.8, 340);
    const st = Math.sqrt(100 / theme.dress.apronDensity);
    for (let gz = -reach; gz < S + reach; gz += st)
      for (let gx = -reach; gx < S + reach; gx += st) {
        const x = gx + (hash2(gx, gz, 31) - 0.5) * st * 0.9, z = gz + (hash2(gx, gz, 32) - 0.5) * st * 0.9;
        const d = outside(S, x, z);
        if (d < 3 || d > reach) continue;
        if (hash2(gx, gz, 33) > 1 - 0.75 * (d / reach)) continue; // fewer far out
        const e = pickFrom(apronE, hash2(gx, gz, 34));
        if (!e) continue;
        if (e.kind === 'floatrock') {
          // in the air past the edge: islands above and below the rim
          const y = apron.edgeMax + (hash2(gx, gz, 35) - 0.55) * 70;
          if (d < 25) continue;
          place(e, x, z, y, 41, 'apron');
          continue;
        }
        if (tree.has(e.kind) && grove(x, z) < 0.3) continue;
        const r = footOf(e.kind, e.look);
        const y = flatAt(apron.height, x, z, r);
        if (y === null) continue;
        if (apron.seaY !== null && y < apron.seaY + (e.kind === 'reeds' || e.kind === 'boat' ? -0.3 : 0.5)) continue;
        place(e, x, z, y, 41, 'apron');
      }
  }
  // the landmark: on the apron's shore past a corner
  if (apron && theme.dress.landmark) {
    for (let k = 0; k < 40; k++) {
      const a = Math.PI * 1.25 + k * 0.37, d = 70 + k * 6;
      const x = S / 2 + Math.cos(a) * (S * 0.71 + d), z = S / 2 + Math.sin(a) * (S * 0.71 + d);
      const y = flatAt(apron.height, x, z, 5);
      if (y === null || (apron.seaY !== null && y < apron.seaY + 0.8)) continue;
      out.push({ kind: theme.dress.landmark, look: 'plain', variant: 0, x, y, z, turn: 0, scale: 1, zone: 'landmark' });
      break;
    }
  }
  return out;
}

/**
 * M11: the battlefield's own dressing. Every 'scenery' prop (a collision box the map generator placed: groves,
 * rocks, ruins, huts, shrines...) gets its model at the box, and the decor cells (meta.json decor: walkable ground
 * off the routes, paving, spawns, nodes and building sites) get low walk-through decor (flowers, rubble, old
 * paving, mushrooms, leaf litter) at the theme's floor density. Pure and deterministic.
 */
export function fieldScenery(map: MapData, theme: Theme): Placed[] {
  const out: Placed[] = [];
  for (const p of map.hf.props) {
    const s = p.scenery;
    if (!s || !(SCENERY_KINDS as readonly string[]).includes(s.model)) continue;
    out.push({ kind: s.model as SceneryKind, look: s.look as SceneryLook, variant: s.variant, x: s.at[0], y: s.at[1], z: s.at[2], turn: s.turn & 3, scale: s.scale, zone: 'field' });
  }
  const dec = map.decor, es = theme.dress.floor;
  if (!dec || !es?.length || theme.dress.floorDensity <= 0) return out;
  const { hf, grid } = map;
  const S = hf.size, mc = S / grid;
  const isDecor = (x: number, z: number) => x >= 0 && z >= 0 && x < S && z < S && dec[Math.floor(z / mc) * grid + Math.floor(x / mc)] === 1;
  let sum = 0;
  for (const e of es) sum += e.w;
  const st = Math.sqrt(100 / theme.dress.floorDensity);
  for (let gz = st / 2; gz < S; gz += st)
    for (let gx = st / 2; gx < S; gx += st) {
      const x = gx + (hash2(gx * 3, gz * 3, 51) - 0.5) * st * 0.9, z = gz + (hash2(gx * 3, gz * 3, 52) - 0.5) * st * 0.9;
      if (!isDecor(x, z)) continue;
      let a = hash2(gx * 3, gz * 3, 53) * sum;
      let e = es[es.length - 1];
      for (const q of es) if ((a -= q.w) <= 0) { e = q; break; }
      const r = footOf(e.kind, e.look);
      // the whole patch on decor cells, on ground flat within 0.35 m
      let ok = true, lo = Infinity, hi = -Infinity;
      for (const [dx, dz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r * 0.7, r * 0.7], [-r * 0.7, -r * 0.7], [r * 0.7, -r * 0.7], [-r * 0.7, r * 0.7]]) {
        if (!isDecor(x + dx, z + dz)) { ok = false; break; }
        const y = hf.heightAt(x + dx, z + dz);
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      }
      if (!ok || hi - lo > 0.35) continue;
      out.push({
        kind: e.kind, look: e.look, variant: Math.floor(hash2(x * 10, z * 10, 55) * SCENERY_VARIANTS[e.kind]) % SCENERY_VARIANTS[e.kind],
        x, y: lo + 0.02, z, turn: Math.floor(hash2(x * 10, z * 10, 56) * 4), scale: 0.85 + hash2(x * 10, z * 10, 57) * 0.3, zone: 'decor',
      });
    }
  return out;
}

// ---------------------------------------------------------------- drawing

const TILE_M = 64;

interface ModelSlot {
  key: string;
  fine: THREE.InstancedMesh;
  far: THREE.InstancedMesh;
  phaseFine: THREE.InstancedBufferAttribute;
  phaseFar: THREE.InstancedBufferAttribute;
  radius: number;
  height: number;
  tris: [number, number];
}

interface Tile {
  cx: number;
  cz: number;
  y0: number;
  y1: number;
  items: number[]; // indices into placed
}

/** a model's mesh arrays plus a per-vertex glow flag (1 on the glow grains) */
export function modelArrays(m: SceneryModel, coarse: number): { arr: MeshArrays; glow: Float32Array } {
  let g = m.grid, gl = m.glow, grain = m.grain;
  for (let i = 0; i < coarse; i++) {
    g = coarsen(g);
    if (gl) gl = coarsen(gl);
    grain *= 2;
  }
  const opts = { origin: m.origin, columns: true, noBottom: true, rows: true, sideRuns: true, seed: 3 };
  const a = meshVoxArrays(g, grain, opts);
  if (!gl) return { arr: a, glow: new Float32Array(a.position.length / 3) };
  const b = meshVoxArrays(gl, grain, opts);
  const n = a.position.length / 3, nb = b.position.length / 3;
  const pos = new Float32Array((n + nb) * 3), col = new Float32Array((n + nb) * 3), idx = new Uint32Array(a.index.length + b.index.length);
  pos.set(a.position);
  pos.set(b.position, n * 3);
  col.set(a.color);
  col.set(b.color, n * 3);
  idx.set(a.index);
  for (let i = 0; i < b.index.length; i++) idx[a.index.length + i] = b.index[i] + n;
  const glow = new Float32Array(n + nb);
  glow.fill(1, n);
  return { arr: { position: pos, color: col, index: idx }, glow };
}

export function geometryOf(a: MeshArrays, glow: Float32Array): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(a.color, 3));
  geo.setAttribute('aGlow', new THREE.BufferAttribute(glow, 1));
  geo.setIndex(new THREE.BufferAttribute(a.index, 1));
  return geo;
}

export class Scenery {
  readonly group = new THREE.Group();
  readonly placed: Placed[];
  /** after the last recompose: instances drawn fine / far, triangles, models */
  readonly stats = { fine: 0, far: 0, triangles: 0, models: 0, placed: 0 };
  private readonly slots = new Map<string, ModelSlot>();
  private readonly slotOf: ModelSlot[] = [];
  private readonly tiles: Tile[] = [];
  private readonly matSway: THREE.MeshBasicNodeMaterial;
  private readonly matRigid: THREE.MeshBasicNodeMaterial;
  private readonly frustum = new THREE.Frustum();
  private readonly m4 = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  /** the camera's forward when last composed */
  private readonly fwd = new THREE.Vector3(0, 0, 0);
  /** culls with a wider view than the camera's, so small turns need no recompose */
  private readonly cull = new THREE.PerspectiveCamera();
  private lastX = NaN;
  private lastZ = NaN;
  private dirty = true;
  /** the share of the placed instances drawn (graphics quality) */
  private densityK = 1;
  /** the fine/far switch and the far limit (m) */
  fineM = 70;
  farM = 420;
  /**
   * perf: the sun's shadow map only shades the ground within `shadowM` of the camera (LookSun.castM), so a model
   * casts only when one of its fine instances stands within that plus its own shadow's reach (its height ×
   * `shadowReach`, the sun's cotangent); the far models never cast. 0: nothing casts.
   */
  shadowM = 48;
  shadowReach = 1.5;

  constructor(placed: Placed[], theme: Theme) {
    this.group.name = 'scenery';
    this.placed = placed;
    this.stats.placed = placed.length;
    const sun = hexRGB(theme.sky.sun), L = theme.sky.light;
    // unlit voxels tinted by the sun's colour and the theme's light; glow grains stay bright
    const tint = vec3(sun[0] * L, sun[1] * L, Math.min(1, sun[2] * 1.02) * L);
    const glowK = theme.sky.light < 0.9 ? 1.5 : 1.15;
    const colour = vec4(attribute('color', 'vec3').mul(mix(tint, vec3(glowK, glowK, glowK), attribute('aGlow', 'float'))).mul(sunShadeFlat()), 1);
    this.matRigid = new THREE.MeshBasicNodeMaterial();
    this.matRigid.colorNode = colour;
    this.matRigid.name = 'scenery';
    this.matSway = new THREE.MeshBasicNodeMaterial();
    this.matSway.colorNode = vec4(foliage(colour.rgb), 1);
    // crowns sway: the bend grows with the square of the height (the trunk's foot stays put)
    this.matSway.positionNode = treeSwayNode(attribute('aPhase', 'float'));
    this.matSway.name = 'scenery-sway';

    // the models used, and the tiles
    const tileKey = new Map<string, Tile>();
    placed.forEach((p, i) => {
      const key = `${p.kind}/${p.variant}/${p.look}`;
      let s = this.slots.get(key);
      if (!s) {
        s = this.makeSlot(key, p, placed.filter((q) => q.kind === p.kind && q.variant === p.variant && q.look === p.look).length);
        this.slots.set(key, s);
      }
      this.slotOf[i] = s;
      const tk = `${Math.floor(p.x / TILE_M)},${Math.floor(p.z / TILE_M)}`;
      let t = tileKey.get(tk);
      if (!t) {
        t = { cx: (Math.floor(p.x / TILE_M) + 0.5) * TILE_M, cz: (Math.floor(p.z / TILE_M) + 0.5) * TILE_M, y0: Infinity, y1: -Infinity, items: [] };
        tileKey.set(tk, t);
        this.tiles.push(t);
      }
      t.items.push(i);
      t.y0 = Math.min(t.y0, p.y - 1);
      t.y1 = Math.max(t.y1, p.y + s.height * p.scale);
    });
    this.stats.models = this.slots.size;
  }

  private makeSlot(key: string, p: Placed, count: number): ModelSlot {
    const m = modelOf(p.kind, p.variant, p.look);
    const big = p.kind === 'lighthouse' || p.kind === 'floatrock';
    const fineA = modelArrays(m, 0), farA = modelArrays(m, big ? 1 : 2);
    const mat = m.sway > 0 ? this.matSway : this.matRigid;
    const mk = (a: { arr: MeshArrays; glow: Float32Array }) => {
      const geo = geometryOf(a.arr, a.glow);
      const phase = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
      geo.setAttribute('aPhase', phase);
      const im = new THREE.InstancedMesh(geo, mat, count);
      im.count = 0;
      im.frustumCulled = false;
      im.matrixAutoUpdate = false;
      im.name = `scenery-${key}`;
      // LookSun.refresh marks the scenery's meshes casters: update() decides it per model instead
      im.userData.noShadow = true;
      im.castShadow = false;
      this.group.add(im);
      return { im, phase };
    };
    const f = mk(fineA), r = mk(farA);
    return {
      key, fine: f.im, far: r.im, phaseFine: f.phase, phaseFar: r.phase,
      radius: Math.max(m.footprint * 2.5, m.height * 0.6), height: m.height,
      tris: [fineA.arr.index.length / 3, farA.arr.index.length / 3],
    };
  }

  set density(k: number) {
    if (k !== this.densityK) {
      this.densityK = k;
      this.dirty = true;
    }
  }

  /** picks what to draw for the camera (matrices up to date); cheap when it has not moved or turned */
  update(camera: THREE.PerspectiveCamera): void {
    const cx = camera.position.x, cz = camera.position.z;
    const e = camera.matrixWorld.elements;
    // recompose (and re-upload the instance buffers) only after a 10° turn or a 6 m move: a following camera
    // turns a little every frame, and the cull view is 30° wider than the camera's to cover that
    const fx = -e[8], fy = -e[9], fz = -e[10];
    const turned = fx * this.fwd.x + fy * this.fwd.y + fz * this.fwd.z < Math.cos((10 * Math.PI) / 180);
    if (!this.dirty && !turned && Math.hypot(cx - this.lastX, cz - this.lastZ) < 6 && camera.fov + 30 <= this.cull.fov + 1e-6) return;
    this.fwd.set(fx, fy, fz);
    this.lastX = cx;
    this.lastZ = cz;
    this.dirty = false;
    const cull = this.cull;
    cull.fov = Math.min(camera.fov + 30, 150);
    cull.aspect = camera.aspect * 1.3;
    cull.near = camera.near;
    cull.far = camera.far;
    cull.updateProjectionMatrix();
    this.m4.multiplyMatrices(cull.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4, camera.coordinateSystem);
    for (const s of this.slots.values()) {
      s.fine.count = 0;
      s.far.count = 0;
      s.fine.castShadow = false;
    }
    const box = new THREE.Box3();
    const fine2 = this.fineM * this.fineM, far2 = this.farM * this.farM, decor2 = (this.fineM * 0.75) ** 2;
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), pos = new THREE.Vector3(), sc = new THREE.Vector3();
    let nf = 0, nr = 0, tris = 0;
    for (const t of this.tiles) {
      const dx = Math.max(0, Math.abs(t.cx - cx) - TILE_M / 2), dz = Math.max(0, Math.abs(t.cz - cz) - TILE_M / 2);
      if (dx * dx + dz * dz > far2) continue;
      box.min.set(t.cx - TILE_M / 2 - 8, t.y0, t.cz - TILE_M / 2 - 8);
      box.max.set(t.cx + TILE_M / 2 + 8, t.y1, t.cz + TILE_M / 2 + 8);
      if (!this.frustum.intersectsBox(box)) continue;
      for (const i of t.items) {
        const p = this.placed[i];
        // the quality keeps a fixed share (landmarks and the battlefield's collision dressing always)
        if (p.zone !== 'landmark' && p.zone !== 'field' && hash2(i, 7, 99) > this.densityK) continue;
        const d2 = (p.x - cx) ** 2 + (p.z - cz) ** 2;
        if (d2 > far2) continue;
        // low decor only near (fine): far away it is a few grains
        if (p.zone === 'decor' && d2 > decor2) continue;
        const s = this.slotOf[i];
        this.sphere.center.set(p.x, p.y + s.height * 0.5, p.z);
        this.sphere.radius = s.radius * p.scale + 1;
        if (!this.frustum.intersectsSphere(this.sphere)) continue;
        const fine = d2 < fine2;
        const im = fine ? s.fine : s.far;
        // (+8 m: the camera moves up to 6 m before the next recompose)
        if (fine && !im.castShadow && this.shadowM > 0 && d2 < (this.shadowM + 8 + s.radius * p.scale + s.height * p.scale * this.shadowReach) ** 2) im.castShadow = true;
        const k = im.count++;
        q.setFromAxisAngle(up, (p.turn * Math.PI) / 2);
        pos.set(p.x, p.y, p.z);
        sc.set(p.scale, p.scale, p.scale);
        this.m4.compose(pos, q, sc);
        im.setMatrixAt(k, this.m4);
        (fine ? s.phaseFine : s.phaseFar).setX(k, (p.x * 0.37 + p.z * 0.23) % 6.283);
        if (fine) nf++;
        else nr++;
        tris += s.tris[fine ? 0 : 1];
      }
    }
    for (const s of this.slots.values())
      for (const [im, ph] of [[s.fine, s.phaseFine], [s.far, s.phaseFar]] as const) {
        if (im.count === 0) continue;
        im.instanceMatrix.clearUpdateRanges();
        im.instanceMatrix.addUpdateRange(0, im.count * 16);
        im.instanceMatrix.needsUpdate = true;
        ph.clearUpdateRanges();
        ph.addUpdateRange(0, im.count);
        ph.needsUpdate = true;
      }
    this.stats.fine = nf;
    this.stats.far = nr;
    this.stats.triangles = tris;
  }

  dispose(): void {
    for (const s of this.slots.values())
      for (const im of [s.fine, s.far]) {
        im.geometry.dispose();
        im.dispose();
      }
    this.matSway.dispose();
    this.matRigid.dispose();
    this.group.clear();
  }
}
