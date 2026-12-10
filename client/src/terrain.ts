// The battlefield: heightfield queries (same bilinear rule as sim.World),
// camera/aim raycasts, the shared palette and sun, and the surroundings,
// water and prop meshes. The ground itself is voxterrain.ts.
import { premiumWater } from './look/water';
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { abs, clamp, float, floor, fract, positionWorld, pow, select, sin, smoothstep, time, vec2, vec3, vec4 } from 'three/tsl';
import { decodePNG } from './png';
import { type SkyOverride, type Theme, sunVector, themeFor } from './biome';

export type V3 = [number, number, number];

export interface Prop {
  kind: string;
  min: V3;
  max: V3;
  /** M11 battlefield dressing (kind 'scenery'): the model drawn at the box (scenerymodels.ts), its look, variant,
   *  quarter turn and scale, anchored at `at` (the lowest ground under it) */
  scenery?: { model: string; look: string; variant: number; turn: number; scale: number; at: V3; yaw?: number; name?: string };
  /** town props (W1): the side the front looks to (n/s/w/e), a model look (shelf goods, fence style…), the interior it belongs to */
  face?: string;
  look?: string;
  bld?: string;
}

/** bucket edge (m) of the prop index */
const PROP_BUCKET = 16;

export class Heightfield {
  /**
   * n × n samples `cell` m apart covering [ox, ox + size] × [oz, oz + size] (world metres). The origin is 0 on
   * every war and town map (x − 0 is x: bit-identical to before); the open world's slice puts it at its corner.
   */
  constructor(
    readonly h: Float32Array,
    readonly n: number,
    readonly cell: number,
    readonly size: number,
    readonly props: Prop[] = [],
    readonly ox = 0,
    readonly oz = 0,
  ) {}

  /** a copy of the samples covering [x0, x1] × [z0, z1] (grown to a square on the sample grid, clamped to this
   *  field) with the props given; the open world hands the prop workers these instead of the whole slice */
  crop(x0: number, z0: number, x1: number, z1: number, props: Prop[] = []): Heightfield {
    const c = this.cell, last = this.n - 1;
    let i0 = Math.max(0, Math.floor((x0 - this.ox) / c)), j0 = Math.max(0, Math.floor((z0 - this.oz) / c));
    const i1 = Math.min(last, Math.ceil((x1 - this.ox) / c)), j1 = Math.min(last, Math.ceil((z1 - this.oz) / c));
    const m = Math.min(this.n, Math.max(2, i1 - i0 + 1, j1 - j0 + 1));
    i0 = Math.min(i0, this.n - m);
    j0 = Math.min(j0, this.n - m);
    const h = new Float32Array(m * m);
    for (let j = 0; j < m; j++) h.set(this.h.subarray((j0 + j) * this.n + i0, (j0 + j) * this.n + i0 + m), j * m);
    return new Heightfield(h, m, c, (m - 1) * c, props, this.ox + i0 * c, this.oz + j0 * c);
  }

  // M11: a bucket index over props (the war maps' dressing adds hundreds of boxes; surfaceAt runs per body per frame)
  private idxLen = -1;
  private idxVer = -1;
  private version = 0;
  private buckets: number[][] = [];
  private bn = 0;
  private stamp = new Uint32Array(0);
  private stampN = 0;

  /** props was changed in place (BuildingLayer rewrites it): rebuild the index on the next query */
  propsChanged(): void {
    this.version++;
  }

  /** the square the prop index covers: [x0, z0, size] (the whole field; the open world's paged heights cover
   *  only the pages they hold) */
  protected propSpan(): [number, number, number] {
    return [this.ox, this.oz, this.size];
  }
  private spanX = 0;
  private spanZ = 0;

  private index(): void {
    if (this.idxLen === this.props.length && this.idxVer === this.version) return;
    this.idxLen = this.props.length;
    this.idxVer = this.version;
    const [sx, sz, size] = this.propSpan();
    this.spanX = sx;
    this.spanZ = sz;
    const bn = (this.bn = Math.max(1, Math.ceil(size / PROP_BUCKET)));
    this.buckets = Array.from({ length: bn * bn }, () => []);
    const c = (v: number) => Math.min(bn - 1, Math.max(0, Math.floor(v / PROP_BUCKET)));
    const ox = sx, oz = sz;
    this.props.forEach((p, k) => {
      for (let j = c(p.min[2] - oz); j <= c(p.max[2] - oz); j++) for (let i = c(p.min[0] - ox); i <= c(p.max[0] - ox); i++) this.buckets[j * bn + i].push(k);
    });
    if (this.stamp.length < this.props.length) this.stamp = new Uint32Array(this.props.length * 2);
  }

  /** the props whose XZ rectangle may touch [x0, x1] x [z0, z1] (each once) */
  private near(x0: number, z0: number, x1: number, z1: number, out: Prop[]): Prop[] {
    out.length = 0;
    if (this.props.length < 32) {
      out.push(...this.props);
      return out;
    }
    this.index();
    const bn = this.bn, c = (v: number) => Math.min(bn - 1, Math.max(0, Math.floor(v / PROP_BUCKET)));
    const st = ++this.stampN;
    const ox = this.spanX, oz = this.spanZ;
    for (let j = c(z0 - oz); j <= c(z1 - oz); j++)
      for (let i = c(x0 - ox); i <= c(x1 - ox); i++)
        for (const k of this.buckets[j * bn + i]) {
          if (this.stamp[k] === st) continue;
          this.stamp[k] = st;
          out.push(this.props[k]);
        }
    return out;
  }
  private readonly nearBuf: Prop[] = [];

  /** Bilinear terrain height, clamped at the edge (as sim.World.HeightAt). */
  heightAt = (x: number, z: number): number => {
    const n = this.n, last = n - 1;
    const fx = Math.min(last, Math.max(0, (x - this.ox) / this.cell));
    const fz = Math.min(last, Math.max(0, (z - this.oz) / this.cell));
    const ix = Math.min(Math.floor(fx), n - 2), iz = Math.min(Math.floor(fz), n - 2);
    const tx = fx - ix, tz = fz - iz;
    const h = this.h;
    const a = h[iz * n + ix] + (h[iz * n + ix + 1] - h[iz * n + ix]) * tx;
    const b = h[(iz + 1) * n + ix] + (h[(iz + 1) * n + ix + 1] - h[(iz + 1) * n + ix]) * tx;
    return a + (b - a) * tz;
  };

  /** Highest walkable surface at (x, z): terrain or a prop top covering the point. */
  surfaceAt = (x: number, z: number, below = Infinity): number => {
    let y = this.heightAt(x, z);
    for (const p of this.near(x, z, x, z, this.nearBuf)) {
      if (x >= p.min[0] && x <= p.max[0] && z >= p.min[2] && z <= p.max[2] && p.max[1] > y && p.max[1] <= below) y = p.max[1];
    }
    return y;
  };

  /** Fraction of a→b where it first enters a prop box, or 1. */
  propHit = (a: V3, b: V3): number => {
    let best = 1;
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    for (const p of this.near(Math.min(a[0], b[0]), Math.min(a[2], b[2]), Math.max(a[0], b[0]), Math.max(a[2], b[2]), this.nearBuf)) {
      let t0 = 0, t1 = best;
      let ok = true;
      for (let k = 0; k < 3 && ok; k++) {
        if (Math.abs(d[k]) < 1e-12) {
          if (a[k] < p.min[k] || a[k] > p.max[k]) ok = false;
          continue;
        }
        let ta = (p.min[k] - a[k]) / d[k], tb = (p.max[k] - a[k]) / d[k];
        if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta);
        t1 = Math.min(t1, tb);
        if (t0 > t1) ok = false;
      }
      if (ok && t0 < best) best = t0;
    }
    return best;
  };

  /**
   * The first point where the ray from o along unit dir meets the terrain or
   * a prop, within maxDist; null if none.
   */
  raycast(o: V3, dir: V3, maxDist: number): V3 | null {
    const at = (t: number): V3 => [o[0] + dir[0] * t, o[1] + dir[1] * t, o[2] + dir[2] * t];
    const under = (t: number) => {
      const p = at(t);
      return p[1] <= this.heightAt(p[0], p[2]);
    };
    let hit = -1;
    const step = this.cell * 0.5;
    let prev = 0;
    if (!under(0)) {
      for (let t = step; t <= maxDist; t += step) {
        if (under(t)) {
          let lo = prev, hi = t;
          for (let i = 0; i < 20; i++) {
            const m = (lo + hi) / 2;
            if (under(m)) hi = m;
            else lo = m;
          }
          hit = hi;
          break;
        }
        prev = t;
      }
    }
    const far = hit >= 0 ? hit : maxDist;
    const tp = this.propHit(o, at(far)) * far;
    if (tp < far) return at(tp);
    return hit >= 0 ? at(hit) : null;
  }
}

export interface MapData {
  hf: Heightfield;
  water: Uint8Array; // 1 per mask cell (Grid×Grid)
  /** masks.png G (BuildableMask), 1 per cell */
  buildable: Uint8Array;
  /** Territory mask: masks.png R (Playable) plus meta territoryExtra runs [j, i0, i1) */
  territory: Uint8Array;
  /** masks.png R (Playable) alone, 1 per cell: the scenery stays off these cells (M10) */
  playable?: Uint8Array;
  /** M11: meta.json decor runs, 1 per cell: walkable cells where low walk-through decor may lie (never a route,
   *  paved, spawn, buildable, water or node cell) */
  decor?: Uint8Array;
  grid: number;
  heightScale: number;
  /** ground colour height bands (default MATCH_BANDS; the town sets its own) */
  bands?: GroundBands;
  /** paved cells (grid×grid, 1 = stone flags, no grass): the town's plaza and stairs */
  paved?: Uint8Array;
  /** the drawn ground height where it differs from the sim's (stairs drawn as steps); default hf.heightAt */
  visualHeightAt?: (x: number, z: number) => number;
  /** the map's own colours (meta.json look.palette over PALETTE; M7 war maps), default PALETTE */
  palette?: Palette;
  /** cliff stone colours (look.palette rock / rockDark), default the terrain's own */
  cliff?: { light: RGB; dark: RGB };
  /** fog distance factor (look.fogScale: a misty map draws its fog nearer), default 1 */
  fogScale?: number;
  /** the map ships a ground.png (look.ground) */
  hasGround?: boolean;
  /** the map's biome theme (look.theme, M10): sky, light, ground detail, cover, dressing, backdrop, ambient */
  theme?: Theme;
  /** the direction toward the sun (the theme's), default SUN */
  sun?: V3;
  /** brightness of the unlit voxels (the theme's light; dusk maps are darker), default 1 */
  light?: number;
}

/** meta.json `look` (M7 war maps): ground bands, colours over PALETTE (#rrggbb), fog distance, ground.png */
export interface MapLook {
  bands?: GroundBands;
  palette?: Partial<Record<keyof Palette, string>>;
  fogScale?: number;
  ground?: boolean;
  /** the biome theme's id (biome.ts THEMES) */
  theme?: string;
  /** the map's own sky over its theme's (a sunset) */
  sky?: SkyOverride;
}

const SKY_KEYS = ['sky', 'fog', 'sun', 'shadowTint'] as const;

/** Applies a meta.json look to a loaded map (bands, palette, cliff colours, fog scale, ground flag). */
export function applyLook(map: MapData, look: MapLook | undefined): void {
  if (!look) return;
  if (look.bands) map.bands = look.bands;
  const theme = themeFor(look.theme, look.sky) ?? undefined;
  if (look.palette || theme) {
    const pal = { ...PALETTE } as Palette;
    // the theme's ground colours, then the map's own (tuned to its height bands), then the theme's sky
    // and light (a theme owns its time of day: the map's old sky, fog and sun are left behind)
    const set = (k: string, v: unknown) => {
      if (k in pal && typeof v === 'string') (pal as Record<string, RGB>)[k] = hex(v);
    };
    for (const [k, v] of Object.entries(theme?.palette ?? {})) set(k, v);
    for (const [k, v] of Object.entries(look.palette ?? {})) if (!theme || !(SKY_KEYS as readonly string[]).includes(k)) set(k, v);
    if (theme) {
      set('sky', theme.sky.zenith);
      set('fog', theme.sky.fog);
      set('sun', theme.sky.sun);
      set('shadowTint', theme.sky.shadowTint);
      if (!look.palette?.water) set('water', theme.water.color);
    }
    map.palette = pal;
    const rk = look.palette?.rock || look.palette?.rockDark || theme?.palette.rock || theme?.palette.rockDark;
    if (rk) map.cliff = { light: pal.rock, dark: pal.rockDark };
  }
  if (theme) {
    map.theme = theme;
    map.sun = sunVector(theme.sky);
    map.light = theme.sky.light;
  }
  if (typeof look.fogScale === 'number' && look.fogScale > 0) map.fogScale = look.fogScale;
  if (theme) map.fogScale = (map.fogScale ?? 1) * theme.sky.fogScale;
  if (look.ground) map.hasGround = true;
}

/** The map's palette (its look, else the shared one). */
export const paletteOf = (map: MapData): Palette => map.palette ?? PALETTE;

/**
 * Ground colour by absolute height (smoothstep ranges in metres): bed → bank, → low grass,
 * → mid (drier green, 90 %), → high (dry). Tuned on twin_river; the town's raised levels have their own.
 */
export interface GroundBands { bank: [number, number]; low: [number, number]; mid: [number, number]; high: [number, number] }
export const MATCH_BANDS: GroundBands = { bank: [5.8, 8], low: [8, 9.4], mid: [10.2, 13.5], high: [14.5, 19] };

/** Loads height.png, masks.png, meta.json and props.json from baseUrl (ending in /). */
export async function loadMap(baseUrl: string, size: number, grid: number): Promise<MapData> {
  const get = async (f: string) => {
    const r = await fetch(baseUrl + f);
    if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
    return r;
  };
  const [meta, props, hb, mb] = await Promise.all([
    get('meta.json').then((r) => r.json()),
    get('props.json').then((r) => r.json()),
    get('height.png').then((r) => r.arrayBuffer()),
    get('masks.png').then((r) => r.arrayBuffer()),
  ]);
  const hi = await decodePNG(hb);
  const n = grid + 1;
  if (hi.width !== n || hi.height !== n || hi.bitDepth !== 16 || hi.channels !== 1) throw new Error('height.png の形式が違います');
  const h = new Float32Array(n * n);
  // float32(float64(v) * heightScale), as mapdata.Load
  for (let i = 0; i < n * n; i++) h[i] = Math.fround(hi.data[i] * meta.heightScale);
  const mi = await decodePNG(mb);
  const water = new Uint8Array(grid * grid);
  const buildable = new Uint8Array(grid * grid);
  const territory = new Uint8Array(grid * grid);
  for (let i = 0; i < grid * grid; i++) {
    water[i] = mi.data[i * 4 + 2] >= 128 ? 1 : 0;
    buildable[i] = mi.data[i * 4 + 1] >= 128 ? 1 : 0;
    territory[i] = mi.data[i * 4] >= 128 ? 1 : 0;
  }
  const playable = territory.slice();
  for (const [j, i0, i1] of (meta.territoryExtra ?? []) as [number, number, number][]) for (let i = i0; i < i1; i++) territory[j * grid + i] = 1;
  type PropJSON = { kind: string; min: number[]; max: number[]; model?: string; look?: string; variant?: number; turn?: number; scale?: number; at?: number[] };
  const ps: Prop[] = props.map((p: PropJSON) => {
    const o: Prop = { kind: p.kind, min: p.min.map(Math.fround) as V3, max: p.max.map(Math.fround) as V3 };
    const q = p as PropJSON & { face?: string; bld?: string };
    if (typeof q.face === 'string') o.face = q.face;
    if (p.kind !== 'scenery' && typeof q.look === 'string') o.look = q.look;
    if (typeof q.bld === 'string') o.bld = q.bld;
    if (p.kind === 'scenery' && p.model && p.at)
      o.scenery = { model: p.model, look: p.look ?? 'plain', variant: p.variant ?? 0, turn: p.turn ?? 0, scale: p.scale ?? 1, at: p.at as V3 };
    return o;
  });
  const out: MapData = { hf: new Heightfield(h, n, Math.fround(size / grid), size, ps), water, buildable, territory, playable, grid, heightScale: meta.heightScale };
  if (meta.decor) {
    const decor = new Uint8Array(grid * grid);
    for (const [j, i0, i1] of meta.decor as [number, number, number][]) for (let i = i0; i < i1; i++) decor[j * grid + i] = 1;
    out.decor = decor;
  }
  applyLook(out, meta.look as MapLook | undefined);
  return out;
}

/** Props as the 7-float boxes simSetBoxes takes (id = prop index). */
export function propBoxes(props: Prop[]): Float32Array {
  const out = new Float32Array(props.length * 7);
  props.forEach((p, i) => out.set([...p.min, ...p.max, i], i * 7));
  return out;
}

// ---------------------------------------------------------------- shading

export type RGB = [number, number, number];
const hex = (s: string): RGB => {
  const v = parseInt(s.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const toLinear = (c: number) => Math.pow(Math.max(0, c), 2.2);

/** Smooth value noise in [0,1] (deterministic hash). */
export function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const hsh = (i: number, j: number) => {
    let k = (i * 374761393 + j * 668265263) | 0;
    k = Math.imul(k ^ (k >>> 13), 1274126177);
    return ((k ^ (k >>> 16)) >>> 0) / 4294967295;
  };
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hsh(ix, iz), b = hsh(ix + 1, iz), c = hsh(ix, iz + 1), d = hsh(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export const PALETTE: Record<'bed' | 'bank' | 'low' | 'mid' | 'high' | 'rock' | 'rockDark' | 'shadowTint' | 'sun' | 'sky' | 'fog' | 'water', RGB> = {
  bed: hex('#6b6a52'),
  bank: hex('#8f8a5e'),
  low: hex('#5f8d47'),
  mid: hex('#86a24f'),
  high: hex('#c4b26e'),
  rock: hex('#ad977c'),
  rockDark: hex('#8a7560'),
  shadowTint: hex('#5a6aa0'),
  sun: hex('#fff1d6'),
  sky: hex('#9fc3e6'),
  fog: hex('#c9dcea'),
  water: hex('#3f86a6'),
};

export type Palette = typeof PALETTE;

/** The map's sun direction (its theme's), else SUN. */
export const sunOf = (map: Pick<MapData, 'sun'>): V3 => map.sun ?? SUN;

/** Sun direction (toward the sun), shared by the baked terrain and the actor lights. */
export const SUN: V3 = (() => {
  const v: V3 = [-0.55, 0.62, 0.38];
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
})();

/** Land beyond the map edge, so the horizon is not a void (it fades into the fog). */
export function buildSurroundings(map: MapData): THREE.Mesh {
  const s = map.hf.size;
  let edge = 0;
  for (let i = 0; i < map.hf.n; i++) edge += map.hf.h[i];
  edge /= map.hf.n;
  const g = new THREE.RingGeometry(s * 0.72, s * 6, 64, 1);
  g.rotateX(-Math.PI / 2);
  const pal = paletteOf(map);
  const c = mix(pal.mid, pal.fog, 0.3);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(...c.map(toLinear) as RGB) }));
  m.position.set(s / 2, edge - 1.5, s / 2);
  m.name = 'surroundings';
  return m;
}

/** A water sheet just above the river beds (terrain elsewhere hides it). */
export function buildWater(map: MapData): THREE.Mesh {
  const { hf, water, grid } = map;
  let bed = Infinity;
  for (let j = 0; j < grid; j++) for (let i = 0; i < grid; i++) if (water[j * grid + i]) bed = Math.min(bed, hf.h[j * hf.n + i]);
  if (!isFinite(bed)) bed = 0;
  const g = new THREE.PlaneGeometry(hf.size, hf.size, 1, 1);
  g.rotateX(-Math.PI / 2);
  const th = map.theme;
  const mat = th ? themedWater(map, th) : new THREE.MeshBasicMaterial({ color: new THREE.Color(...paletteOf(map).water.map(toLinear) as RGB), transparent: true, opacity: 0.78, depthWrite: false });
  const m = new THREE.Mesh(g, mat);
  m.position.set(hf.size / 2, bed + 0.45, hf.size / 2);
  m.renderOrder = 1;
  m.name = 'water';
  return m;
}

/** M10 water: ripples drifting with the theme's flow, glints, darker toward deep water; or a cracked ice sheet */
function themedWater(map: MapData, th: Theme): THREE.MeshBasicNodeMaterial {
  const base = paletteOf(map).water;
  const L = map.light ?? 1;
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const p = positionWorld.xz;
  const hsh = (q: THREE.Node<'vec2'>) => fract(sin(q.x.mul(127.1).add(q.y.mul(311.7))).mul(43758.5453));
  const vn = (q: THREE.Node<'vec2'>) => {
    const i = floor(q), f = fract(q);
    const u = f.mul(f).mul(f.mul(-2).add(3));
    return TSL.mix(TSL.mix(hsh(i), hsh(i.add(vec2(1, 0))), u.x), TSL.mix(hsh(i.add(vec2(0, 1))), hsh(i.add(vec2(1, 1))), u.x), u.y);
  };
  const B = vec3(base[0], base[1], base[2]);
  let c: THREE.Node<'vec3'>;
  if (th.water.ice) {
    // ice: pale, a little blue where the noise is deep, white crack lines (voxel-snapped)
    const q = floor(p.div(0.125)).mul(0.125);
    const n1 = vn(q.mul(0.08)), n2 = vn(q.mul(0.5).add(3.3));
    const crack = abs(vn(q.mul(0.18).add(9.1)).sub(0.5)).lessThan(0.018).or(abs(vn(q.mul(0.41).add(1.7)).sub(0.5)).lessThan(0.012));
    c = TSL.mix(B, vec3(0.9, 0.95, 0.98), n1.mul(0.45).add(0.25)).mul(n2.mul(0.08).add(0.95));
    c = select(crack, vec3(0.97, 0.99, 1.0), c);
  } else {
    const f = th.water.flow;
    const t = time.mul(f);
    const q = p.mul(0.35);
    const r1 = vn(q.add(vec2(t.mul(0.35), t.mul(0.12))));
    const r2 = vn(q.mul(2.3).add(vec2(t.mul(-0.22), t.mul(0.4))).add(7.7));
    const w = r1.mul(0.6).add(r2.mul(0.4));
    // stepped ripple bands (voxel look), and sparkling crests
    const band = floor(w.mul(6)).div(6);
    c = B.mul(band.mul(0.22).add(0.86));
    const glint = smoothstep(0.78, 0.84, w).mul(sin(time.mul(3).add(p.x.mul(1.3)).add(p.y.mul(0.7))).mul(0.5).add(0.5));
    c = c.add(vec3(glint, glint, glint).mul(0.22));
  }
  const lin = pow(clamp(c.mul(L), 0, 1), vec3(2.2));
  mat.colorNode = vec4(lin, float(th.water.opacity));
  if (!th.water.ice) premiumWater(mat, lin, th.water.opacity);
  mat.name = 'water';
  return mat;
}
