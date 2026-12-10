import { describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { Heightfield, type MapData } from './terrain';
import { VOX, columnTop } from './voxlook';
import { CHUNK_M, VoxTerrain, bakeGroundLight, chunkQuads, farMerged, lodStep } from './voxterrain';

const S = 0.125;

/** Merged [lo, hi] intervals cover [a, b] (tolerance 1e-6). */
function covers(iv: [number, number][], a: number, b: number): boolean {
  iv.sort((p, q) => p[0] - q[0]);
  let reach = a;
  for (const [lo, hi] of iv) {
    if (lo > reach + 1e-6) break;
    reach = Math.max(reach, hi);
  }
  return reach >= b - 1e-6;
}

/** Side faces on the vertical plane `axis`=v covering the column span [s0, s1] along the other axis. */
function sidesOn(sides: Float32Array, axis: 'x' | 'z', v: number, s0: number, s1: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < sides.length; i += 6) {
    const [x0, z0, x1, z1, lo, hi] = sides.subarray(i, i + 6);
    if (axis === 'x') {
      if (Math.abs(x0 - v) > 1e-6 || Math.abs(x1 - v) > 1e-6) continue;
      if (Math.min(z0, z1) > s0 + 1e-6 || Math.max(z0, z1) < s1 - 1e-6) continue;
    } else {
      if (Math.abs(z0 - v) > 1e-6 || Math.abs(z1 - v) > 1e-6) continue;
      if (Math.min(x0, x1) > s0 + 1e-6 || Math.max(x0, x1) < s1 - 1e-6) continue;
    }
    out.push([lo, hi]);
  }
  return out;
}

function rng(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
}

const wavy = (x: number, z: number) => 2 + Math.sin(x * 0.4) * 1.5 + z * 0.1;

describe('voxterrain', () => {
  it('a flat chunk is one top quad and no inner sides', () => {
    const q = chunkQuads(() => 1.0, 0, 0, 8, 0.125);
    expect(q.tops.length / 5).toBe(1);
    expect(q.sides.length).toBe(0);
    expect(Array.from(q.tops)).toEqual([0, 0, 8, 8, 1]);
  });

  it('tops sit exactly at columnTop of every column they cover', () => {
    const q = chunkQuads(wavy, 16, 8, 8, S);
    const r = rng(7);
    for (let n = 0; n < 200; n++) {
      const x = 16 + r() * 8, z = 8 + r() * 8;
      let hits = 0;
      for (let i = 0; i < q.tops.length; i += 5) {
        const [x0, z0, x1, z1, y] = q.tops.subarray(i, i + 5);
        if (x >= x0 && x < x1 && z >= z0 && z < z1) {
          hits++;
          expect(y).toBe(Math.fround(columnTop(wavy, x, z)));
        }
      }
      expect(hits).toBe(1);
    }
  });

  it('tops tile the chunk without overlap', () => {
    const q = chunkQuads(wavy, 16, 8, 8, S);
    let area = 0;
    for (let i = 0; i < q.tops.length; i += 5) area += (q.tops[i + 2] - q.tops[i]) * (q.tops[i + 3] - q.tops[i + 1]);
    expect(area).toBeCloseTo(64, 6);
    expect(q.tops.length / 5).toBeLessThan(64 * 64); // merged, not one per column
  });

  it('every height step between neighbouring columns has a side face (no holes)', () => {
    const x0 = 16, z0 = 8, n = 8 / S;
    const q = chunkQuads(wavy, x0, z0, 8, S);
    const top = (i: number, j: number) => columnTop(wavy, x0 + (i + 0.5) * S, z0 + (j + 0.5) * S);
    let steps = 0;
    // i, j from -1: the pair across the chunk edge (outside neighbour) is checked too
    for (let j = 0; j < n; j++)
      for (let i = -1; i < n; i++) {
        const a = top(i, j), b = top(i + 1, j);
        if (a === b) continue;
        steps++;
        const iv = sidesOn(q.sides, 'x', x0 + (i + 1) * S, z0 + j * S, z0 + (j + 1) * S);
        expect(covers(iv, Math.min(a, b), Math.max(a, b))).toBe(true);
      }
    for (let i = 0; i < n; i++)
      for (let j = -1; j < n; j++) {
        const a = top(i, j), b = top(i, j + 1);
        if (a === b) continue;
        steps++;
        const iv = sidesOn(q.sides, 'z', z0 + (j + 1) * S, x0 + i * S, x0 + (i + 1) * S);
        expect(covers(iv, Math.min(a, b), Math.max(a, b))).toBe(true);
      }
    expect(steps).toBeGreaterThan(100);
  });

  it('side faces point toward the lower column (normal = up × (x1−x0, z1−z0))', () => {
    const q = chunkQuads(wavy, 16, 8, 8, S);
    for (let i = 0; i < q.sides.length; i += 6) {
      const [x0, z0, x1, z1] = q.sides.subarray(i, i + 4);
      const len = Math.hypot(x1 - x0, z1 - z0);
      const nx = (z1 - z0) / len, nz = -(x1 - x0) / len;
      const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
      const front = columnTop(wavy, mx + nx * S * 0.5, mz + nz * S * 0.5);
      const back = columnTop(wavy, mx - nx * S * 0.5, mz - nz * S * 0.5);
      expect(back).toBeGreaterThan(front);
    }
  });

  it('chunk edges carry skirts so a neighbour drawn at another step leaves no gap', () => {
    const q = chunkQuads(wavy, 16, 8, 8, S);
    // every boundary column has a skirt reaching at least VOX-coarse discrepancy below its lower side
    const n = 8 / S;
    for (let j = 0; j < n; j++) {
      const z = 8 + (j + 0.5) * S;
      for (const [x, xo] of [[16, 16 - S / 2], [24, 24 + S / 2]] as const) {
        const own = columnTop(wavy, x === 16 ? 16 + S / 2 : 24 - S / 2, z);
        const nb = columnTop(wavy, xo, z);
        const iv = sidesOn(q.skirts, 'x', x, z - S / 2, z + S / 2);
        expect(covers(iv, Math.min(own, nb) - 0.5, Math.min(own, nb))).toBe(true);
      }
    }
  });

  it('lod step chooses 0.125 / 0.25 / 0.5 by distance', () => {
    expect(lodStep(10)).toBe(0.125);
    expect(lodStep(60)).toBe(0.25);
    expect(lodStep(130)).toBe(0.5);
    expect(lodStep(VOX.terrainLodM[0] - 0.01)).toBe(VOX.terrainStep);
  });

  it('lod step: a distance scale (graphics quality) shortens both lod distances', () => {
    expect(lodStep(40, 1)).toBe(0.125);
    expect(lodStep(40, 0.55)).toBe(0.25); // 33 m
    expect(lodStep(70, 0.55)).toBe(0.5); // 66 m
    expect(lodStep(70, 0.75)).toBe(0.25); // 45 / 90 m
  });

  it('coarser lod stays within half its step of the fine surface', () => {
    const r = rng(11);
    for (let n = 0; n < 500; n++) {
      const x = r() * 100, z = r() * 100;
      const slope = Math.hypot(0.6 * Math.abs(Math.cos(x * 0.4)), 0.1);
      const d = Math.abs(columnTop(wavy, x, z, 0.5) - columnTop(wavy, x, z, 0.125));
      // rounding: 0.25 (coarse) + 0.0625 (fine); column centres differ by ≤ 0.1875 per axis
      expect(d).toBeLessThanOrEqual(0.25 + 0.0625 + slope * 0.1875 * Math.SQRT2 + 1e-9);
    }
  });

  it('bakes finite ground light in [0,1]', () => {
    const n = 33;
    const h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 10 + (i > 16 ? 4 : 0) + Math.sin(j * 0.3);
    const light = bakeGroundLight(new Heightfield(h, n, 1, 32));
    expect(light.length).toBe(n * n * 4);
    for (const v of light) expect(v >= 0 && v <= 1).toBe(true);
    const avg = (k: number, i0: number, i1: number) => {
      let s = 0, c = 0;
      for (let j = 4; j < n - 4; j++) for (let i = i0; i < i1; i++) (s += light[(j * n + i) * 4 + k]), c++;
      return s / c;
    };
    // the foot of the 4 m wall is a hollow (darker ao), its lip a rim (brighter)
    expect(avg(1, 15, 17)).toBeLessThan(avg(1, 2, 6));
    expect(avg(2, 17, 19)).toBeGreaterThan(avg(2, 25, 29));
  });
});

describe('VoxTerrain', () => {
  const map = (): MapData => {
    const grid = 64, n = grid + 1, size = 64;
    const h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 5 + Math.sin(i * 0.3) * 2 + j * 0.05;
    const z = new Uint8Array(grid * grid);
    return { hf: new Heightfield(h, n, size / grid, size), water: z, buildable: z, territory: z, grid, heightScale: 0.001 };
  };

  it('builds every chunk on the first update, then only chunks whose step changed, a few per frame', () => {
    const t = new VoxTerrain(map());
    expect(CHUNK_M).toBe(8);
    t.update(0, 0);
    expect(t.stats.chunks).toBe(64);
    expect(t.stats.rebuilt).toBe(64);
    expect(t.stats.quads).toBeGreaterThan(0);
    t.update(0, 0);
    expect(t.stats.rebuilt).toBe(0);
    // far away: every chunk wants a coarser step, but only a few are redone per frame
    t.update(400, 400);
    expect(t.stats.rebuilt).toBeGreaterThan(0);
    expect(t.stats.rebuilt).toBeLessThanOrEqual(4);
    let frames = 0;
    while (t.stats.rebuilt > 0 && frames++ < 100) t.update(400, 400);
    expect(t.stats.pending).toBe(0);
    expect(frames).toBeGreaterThan(5);
    t.dispose();
    expect(t.group.children.length).toBe(0);
  });

  it('a chunk at the lod edge does not flip back and forth', () => {
    const t = new VoxTerrain(map());
    t.update(-60, 4); // chunk 0 is ~60 m away: just coarse
    t.update(-59.5, 4);
    while (t.stats.pending > 0) t.update(-59.5, 4);
    t.update(-60.5, 4); // back across the edge by half a metre: no rebuild (hysteresis)
    expect(t.stats.rebuilt).toBe(0);
    t.dispose();
  });
});

describe('VoxTerrain shared index', () => {
  it('a region rebuild disposes its old geometry without the index the other regions share', () => {
    const grid = 64, n = grid + 1, size = 64;
    const h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 5 + Math.sin(i * 0.3) * 2 + j * 0.05;
    const z = new Uint8Array(grid * grid);
    const t = new VoxTerrain({ hf: new Heightfield(h, n, size / grid, size), water: z, buildable: z, territory: z, grid, heightScale: 0.001 });
    t.update(0, 0);
    const meshes = t.group.children as THREE.Mesh[];
    const shared = meshes[0].geometry.index;
    expect(shared).not.toBeNull();
    const old = meshes.map((m) => m.geometry);
    const disposedIndex: unknown[] = [];
    for (const g of old) g.addEventListener('dispose', () => disposedIndex.push(g.index));
    while (t.stats.pending > 0 || t.stats.rebuilt > 0) t.update(400, 400);
    // every region was rebuilt: each old geometry went without its index, the new ones still share one
    expect(disposedIndex.length).toBe(old.length);
    expect(disposedIndex.every((i) => i === null)).toBe(true);
    for (const m of meshes) expect(m.geometry.index).toBe(meshes[0].geometry.index);
    t.dispose();
  });
});

describe('VoxTerrain rebuild budget', () => {
  it('after the first update, a slow chunk build stops the update after one chunk', () => {
    const grid = 64, n = grid + 1, size = 64;
    const h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 5 + Math.sin(i * 0.3) * 2 + j * 0.05;
    const z = new Uint8Array(grid * grid);
    const t = new VoxTerrain({ hf: new Heightfield(h, n, size / grid, size), water: z, buildable: z, territory: z, grid, heightScale: 0.001 });
    t.update(0, 0);
    expect(t.stats.rebuilt).toBe(64); // the first update builds everything
    const real = performance.now.bind(performance);
    let fake = 0;
    performance.now = () => (fake += 5); // every reading 5 ms later: each chunk "takes" longer than the budget
    try {
      t.update(400, 400);
      expect(t.stats.rebuilt).toBe(1);
      expect(t.stats.pending).toBeGreaterThan(0);
    } finally {
      performance.now = real;
    }
    t.dispose();
  });
});

describe('VoxTerrain far groups', () => {
  const big = (): MapData => {
    const grid = 128, n = grid + 1, size = 256;
    const h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 5 + Math.sin(i * 0.2) * 2 + Math.cos(j * 0.15) * 3;
    const z = new Uint8Array(grid * grid);
    return { hf: new Heightfield(h, n, size / grid, size), water: z, buildable: z, territory: z, grid, heightScale: 0.001 };
  };

  it('merges past the last lod ring and splits nearer, with hysteresis', () => {
    expect(farMerged(130, 120, false)).toBe(false);
    expect(farMerged(135, 120, false)).toBe(true);
    expect(farMerged(130, 120, true)).toBe(true);
    expect(farMerged(125, 120, true)).toBe(false);
  });

  it('far regions are drawn as few meshes with the same quads; coming near splits them again', () => {
    const plain = new VoxTerrain(big());
    plain.mergeFar = false;
    plain.update(40, 40);
    const t = new VoxTerrain(big());
    t.update(40, 40);
    expect(plain.stats.meshes).toBe(64);
    expect(plain.group.children.length).toBe(64);
    expect(t.stats.quads).toBe(plain.stats.quads);
    expect(t.stats.meshes).toBe(t.group.children.length);
    expect(t.stats.meshes).toBeLessThan(50);
    expect(t.group.children.some((m) => m.name === 'terrain-far')).toBe(true);
    // every region is drawn exactly once: the meshes' quads add up, and their boxes tile the map
    let area = 0;
    for (const m of t.group.children as THREE.Mesh[]) {
      const b = m.geometry.boundingBox!;
      area += (b.max.x - b.min.x) * (b.max.z - b.min.z);
    }
    expect(area).toBe(256 * 256);
    // walk to the far corner: what was merged there splits into regions, what is now far merges
    for (const v of [t, plain]) {
      v.update(230, 230);
      for (let k = 0; k < 2000 && (v.stats.pending > 0 || v.stats.rebuilt > 0); k++) v.update(230, 230);
    }
    expect(t.stats.pending).toBe(0);
    expect(t.stats.quads).toBe(plain.stats.quads);
    expect(t.stats.meshes).toBe(t.group.children.length);
    expect(t.stats.meshes).toBeLessThan(50);
    const near = (t.group.children as THREE.Mesh[]).filter((m) => m.geometry.boundingBox!.max.x > 200 && m.geometry.boundingBox!.max.z > 200);
    expect(near.length).toBeGreaterThan(0);
    expect(near.every((m) => m.name === 'terrain-region')).toBe(true);
    t.dispose();
    expect(t.group.children.length).toBe(0);
    expect(t.stats.meshes).toBe(0);
    plain.dispose();
  });
});
