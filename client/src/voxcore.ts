// The voxel look's core, free of three.js so a Web Worker can use it: the constants, the grain
// grid, face-culled meshing to plain typed arrays, and 2x2x2 coarsening. voxlook.ts wraps the
// arrays into three.js geometry.

/** Voxel-look constants (metres / seconds). Not part of tuning.json. */
export const VOX = {
  charGrain: 0.022,
  charCoarseM: 25,
  terrainStep: 0.125,
  terrainLodM: [60, 120] as const,
  grassGrain: 0.022,
  grassFadeStartM: 8,
  grassRadiusM: 25,
  propGrain: 0.044,
  propGrainFar: 0.088,
  propCoarseM: 60,
  footAirM: 0.5,
  footSmoothS: 0.1,
};

/** Dense grain grid; each cell is 0xRRGGBB, 0 = empty. Out-of-range reads are empty, writes are ignored. */
export class VoxGrid {
  readonly data: Uint32Array;
  constructor(readonly sx: number, readonly sy: number, readonly sz: number) {
    this.data = new Uint32Array(sx * sy * sz);
  }
  private idx(x: number, y: number, z: number): number {
    if (x < 0 || y < 0 || z < 0 || x >= this.sx || y >= this.sy || z >= this.sz) return -1;
    return x + this.sx * (y + this.sy * z);
  }
  set(x: number, y: number, z: number, rgb: number): void {
    const i = this.idx(x, y, z);
    if (i >= 0) this.data[i] = rgb;
  }
  get(x: number, y: number, z: number): number {
    const i = this.idx(x, y, z);
    return i < 0 ? 0 : this.data[i];
  }
  /** Inclusive on both ends. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, rgb: number): void {
    for (let z = z0; z <= z1; z++)
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.set(x, y, z, rgb);
  }
}

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^ Math.imul(z | 0, 0xcb1ab31f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// Per-direction: normal, 4 corner offsets (CCW seen from outside), flat shade (top brightest, bottom darkest).
const FACES: { n: [number, number, number]; c: number[][]; shade: number }[] = [
  { n: [1, 0, 0], c: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], shade: 0.8 },
  { n: [-1, 0, 0], c: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]], shade: 0.8 },
  { n: [0, 1, 0], c: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], shade: 1.0 },
  { n: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], shade: 0.5 },
  { n: [0, 0, 1], c: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]], shade: 0.7 },
  { n: [0, 0, -1], c: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], shade: 0.7 },
];

/** sRGB byte -> linear (as THREE.Color.setHex does with colour management on) */
const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
});

/** A mesh as plain arrays: positions and linear vertex colours (xyz / rgb per vertex), triangle indices. */
export interface MeshArrays {
  position: Float32Array;
  color: Float32Array;
  index: Uint32Array;
}

export type MeshVoxOpts = { origin?: [number, number, number]; jitter?: number; seed?: number; columns?: boolean; noBottom?: boolean; rows?: boolean; sideRuns?: boolean };

/**
 * Face-culled mesh of a grid. Vertex colours carry per-grain jitter (deterministic from seed)
 * and a flat per-face shade. `origin` is the corner of grain (0,0,0) in metres.
 * `columns`: vertical runs of one colour share one side quad (jitter from the run's lowest grain)
 * and downward faces at y = 0 are left out; far fewer triangles for thin upright shapes.
 * `noBottom`: no downward faces at all (for things nobody sees from below).
 * `sideRuns`: one-grain-high side faces of one colour share one quad along the face (stepped roofs),
 * and with `rows` lone upward/downward faces run along z instead (roofs whose ridge runs along z).
 * `rows`: upward (and downward) faces of one colour run along x share one quad (jitter from the run's
 * first grain); for wide flat tops (roofs, wall walks, a big body's back and belly) that would
 * otherwise cost a quad per grain.
 */
export function meshVoxArrays(g: VoxGrid, grain: number, opts: MeshVoxOpts = {}): MeshArrays {
  const [ox, oy, oz] = opts.origin ?? [0, 0, 0];
  const jitter = opts.jitter ?? 0.06;
  const seed = opts.seed ?? 0;
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  let cr = 0, cg = 0, cb = 0;
  for (let z = 0; z < g.sz; z++)
    for (let y = 0; y < g.sy; y++)
      for (let x = 0; x < g.sx; x++) {
        const rgb = g.get(x, y, z);
        if (rgb === 0) continue;
        let j = -1; // colour and jitter, worked out at the grain's first visible face
        for (const f of FACES) {
          if (g.get(x + f.n[0], y + f.n[1], z + f.n[2]) !== 0) continue;
          if (opts.noBottom && f.n[1] < 0) continue;
          let rise = 1; // grains the quad spans upward
          let run = 1; // grains the quad spans along x (rows, upward and downward faces)
          let runZ = 1; // grains the quad spans along z (rows along z, sideRuns on ±x faces)
          if (opts.rows && f.n[1] !== 0) {
            const dy = f.n[1];
            if (x > 0 && g.get(x - 1, y, z) === rgb && g.get(x - 1, y + dy, z) === 0) continue;
            while (g.get(x + run, y, z) === rgb && g.get(x + run, y + dy, z) === 0) run++;
            if (run === 1 && opts.sideRuns) {
              // a lone grain along x: run along z instead over grains that are lone along x too
              const open = (xx: number, zz: number) => g.get(xx, y, zz) === rgb && g.get(xx, y + dy, zz) === 0;
              const lone = (zz: number) => open(x, zz) && !open(x - 1, zz) && !open(x + 1, zz);
              if (lone(z - 1)) continue;
              while (lone(z + runZ)) runZ++;
            }
          }
          if (opts.columns) {
            if (f.n[1] < 0 && y === 0) continue;
            if (f.n[1] === 0) {
              // not the lowest grain of its run: the run's first quad already covers it
              if (y > 0 && g.get(x, y - 1, z) === rgb && g.get(x + f.n[0], y - 1, z + f.n[2]) === 0) continue;
              while (g.get(x, y + rise, z) === rgb && g.get(x + f.n[0], y + rise, z + f.n[2]) === 0) rise++;
            }
          }
          if (opts.sideRuns && f.n[1] === 0 && rise === 1) {
            // one-grain-high side faces of one colour run along the face (roof steps, ledges)
            const nx = f.n[0], nz = f.n[2];
            const single = (xx: number, zz: number) =>
              g.get(xx, y, zz) === rgb && g.get(xx + nx, y, zz + nz) === 0 &&
              !(opts.columns && ((g.get(xx, y + 1, zz) === rgb && g.get(xx + nx, y + 1, zz + nz) === 0) || (y > 0 && g.get(xx, y - 1, zz) === rgb && g.get(xx + nx, y - 1, zz + nz) === 0)));
            const ax = nx !== 0 ? 0 : 1, az = nx !== 0 ? 1 : 0; // step along z for ±x faces, along x for ±z faces
            if (single(x - ax, z - az)) continue;
            let k = 1;
            while (single(x + ax * k, z + az * k)) k++;
            if (ax) run = k;
            else runZ = k;
          }
          if (j < 0) {
            cr = SRGB_TO_LINEAR[(rgb >> 16) & 255];
            cg = SRGB_TO_LINEAR[(rgb >> 8) & 255];
            cb = SRGB_TO_LINEAR[rgb & 255];
            j = 1 + (hash3(x + seed * 7919, y, z ^ (seed * 104729)) * 2 - 1) * jitter;
          }
          const base = pos.length / 3;
          const k = f.shade * j;
          for (const o of f.c) {
            pos.push(ox + (x + o[0] * run) * grain, oy + (y + o[1] * rise) * grain, oz + (z + o[2] * runZ) * grain);
            col.push(cr * k, cg * k, cb * k);
          }
          idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
  return { position: new Float32Array(pos), color: new Float32Array(col), index: new Uint32Array(idx) };
}

/** Several meshes as one (indices offset). */
export function mergeArrays(parts: MeshArrays[]): MeshArrays {
  if (parts.length === 1) return parts[0];
  let nv = 0, ni = 0;
  for (const p of parts) {
    nv += p.position.length;
    ni += p.index.length;
  }
  const out: MeshArrays = { position: new Float32Array(nv), color: new Float32Array(nv), index: new Uint32Array(ni) };
  let ov = 0, oi = 0;
  for (const p of parts) {
    out.position.set(p.position, ov);
    out.color.set(p.color, ov);
    const base = ov / 3;
    for (let i = 0; i < p.index.length; i++) out.index[oi + i] = p.index[i] + base;
    ov += p.position.length;
    oi += p.index.length;
  }
  return out;
}

/** 2x2x2 -> 1 grain. Filled if any of the 8 is filled; colour is the most common (ties: first seen). */
export function coarsen(g: VoxGrid): VoxGrid {
  const out = new VoxGrid(Math.ceil(g.sx / 2), Math.ceil(g.sy / 2), Math.ceil(g.sz / 2));
  const cols: number[] = [];
  const counts: number[] = [];
  for (let z = 0; z < out.sz; z++)
    for (let y = 0; y < out.sy; y++)
      for (let x = 0; x < out.sx; x++) {
        let n = 0;
        for (let d = 0; d < 8; d++) {
          const v = g.get(x * 2 + (d & 1), y * 2 + ((d >> 1) & 1), z * 2 + (d >> 2));
          if (v === 0) continue;
          const i = cols.indexOf(v);
          if (i < 0 || i >= n) {
            cols[n] = v;
            counts[n++] = 1;
          } else counts[i]++;
        }
        if (n === 0) continue;
        let best = 0;
        for (let i = 1; i < n; i++) if (counts[i] > counts[best]) best = i;
        out.set(x, y, z, cols[best]);
      }
  return out;
}

