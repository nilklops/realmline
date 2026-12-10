import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { Heightfield, type Prop } from './terrain';
import { VOX } from './voxlook';
import { buildVoxProps, disposeVoxProps, propParts } from './voxprops';

// the map's own props: the M11 battlefield dressing ('scenery') is drawn by scenery.ts, not here
const props: Prop[] = (JSON.parse(readFileSync(new URL('../../maps/twin_river_5/props.json', import.meta.url), 'utf8')) as Prop[]).filter((p) => p.kind !== 'scenery');
const n = 257;
const h = new Float32Array(n * n);
for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 6 + 0.02 * i + 0.5 * Math.sin(j * 0.2);
const hf = new Heightfield(h, n, 1, 256);
const g = VOX.propGrain;

/** world-space bounds of the filled grains of a grid */
function bounds(gr: { sx: number; sy: number; sz: number; get(x: number, y: number, z: number): number }, o: number[]) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let z = 0; z < gr.sz; z++)
    for (let y = 0; y < gr.sy; y++)
      for (let x = 0; x < gr.sx; x++) {
        if (!gr.get(x, y, z)) continue;
        const c = [x, y, z];
        for (let a = 0; a < 3; a++) {
          lo[a] = Math.min(lo[a], o[a] + c[a] * g);
          hi[a] = Math.max(hi[a], o[a] + (c[a] + 1) * g);
        }
      }
  return { lo, hi };
}

describe('voxel props', { timeout: 30_000 }, () => {
  it('has bridges, railings and rocks to check', () => {
    expect(new Set(props.map((p) => p.kind))).toEqual(new Set(['bridge', 'railing', 'rock']));
  });

  it('walkable surface matches the collision box within 5 cm', () => {
    for (const p of props) {
      const { walk, origin } = propParts(p, hf);
      const { lo, hi } = bounds(walk, origin);
      const axes = p.kind === 'railing' ? [0, 1, 2] : [0, 2];
      for (const a of axes) {
        expect(Math.abs(lo[a] - p.min[a])).toBeLessThanOrEqual(0.05);
        expect(Math.abs(hi[a] - p.max[a])).toBeLessThanOrEqual(0.05);
      }
      expect(Math.abs(hi[1] - p.max[1])).toBeLessThanOrEqual(0.05);
    }
  });

  it('the top layer of every prop covers the box footprint within 5 cm per side', () => {
    for (const p of props) {
      const { walk, origin } = propParts(p, hf);
      const ty = Math.round((p.max[1] - origin[1]) / g) - 1;
      const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
      for (let z = 0; z < walk.sz; z++)
        for (let x = 0; x < walk.sx; x++) {
          if (!walk.get(x, ty, z)) continue;
          lo[0] = Math.min(lo[0], origin[0] + x * g); hi[0] = Math.max(hi[0], origin[0] + (x + 1) * g);
          lo[1] = Math.min(lo[1], origin[2] + z * g); hi[1] = Math.max(hi[1], origin[2] + (z + 1) * g);
        }
      expect(Math.abs(lo[0] - p.min[0])).toBeLessThanOrEqual(0.05);
      expect(Math.abs(hi[0] - p.max[0])).toBeLessThanOrEqual(0.05);
      expect(Math.abs(lo[1] - p.min[2])).toBeLessThanOrEqual(0.05);
      expect(Math.abs(hi[1] - p.max[2])).toBeLessThanOrEqual(0.05);
    }
  });

  it('decoration never rises above the walkable top inside the box footprint', () => {
    for (const p of props) {
      const { deco, origin } = propParts(p, hf);
      let worst = -Infinity;
      for (let z = 0; z < deco.sz; z++)
        for (let y = 0; y < deco.sy; y++)
          for (let x = 0; x < deco.sx; x++) {
            if (!deco.get(x, y, z)) continue;
            const cx = origin[0] + (x + 0.5) * g, cz = origin[2] + (z + 0.5) * g;
            if (cx < p.min[0] || cx > p.max[0] || cz < p.min[2] || cz > p.max[2]) continue;
            worst = Math.max(worst, origin[1] + (y + 1) * g);
          }
      expect(worst).toBeLessThanOrEqual(p.max[1] + 1e-6);
    }
  });

  it('bridge legs reach the ground', () => {
    for (const p of props.filter((q) => q.kind === 'bridge')) {
      const { deco, origin } = propParts(p, hf);
      let legs = 0;
      for (let z = 0; z < deco.sz; z++)
        for (let x = 0; x < deco.sx; x++) {
          let y0 = 0;
          while (y0 < deco.sy && !deco.get(x, y0, z)) y0++;
          let y1 = y0;
          while (y1 < deco.sy && deco.get(x, y1, z)) y1++;
          if ((y1 - y0) * g < 1) continue; // braces and beams are short runs; legs are tall
          legs++;
          const ground = hf.heightAt(origin[0] + (x + 0.5) * g, origin[2] + (z + 0.5) * g);
          expect(origin[1] + y0 * g).toBeLessThanOrEqual(ground + 0.05);
        }
      expect(legs).toBeGreaterThan(2 * 4 * 4); // at least two legs of 4x4 grains
    }
  });

  it('decks have gaps between planks', () => {
    const p = props.find((q) => q.kind === 'bridge')!;
    const { walk } = propParts(p, hf);
    let gaps = 0;
    for (let x = 0; x < walk.sx; x++) {
      let any = false;
      for (let y = 0; y < walk.sy; y++) any ||= walk.get(x, y, 20) !== 0;
      if (!any) gaps++;
    }
    expect(gaps).toBeGreaterThan(walk.sx / 10);
  });

  it('builds one LOD per prop with a shared material, and disposes it once', () => {
    const grp = buildVoxProps(props, hf);
    expect(grp.children.length).toBe(props.length);
    const mats = new Set<THREE.Material>();
    let tris = 0;
    grp.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) mats.add(m.material as THREE.Material);
    });
    for (const l of grp.children as THREE.LOD[]) {
      expect(l.levels.length).toBe(2);
      const [fine, far] = l.levels.map((v) => (v.object as THREE.Mesh).geometry.getIndex()!.count / 3);
      expect(far).toBeLessThan(fine);
      tris += fine;
    }
    expect(mats.size).toBe(1);
    expect(tris).toBeLessThan(900_000); // all fine levels at once; only the near ones are drawn
    let disposed = 0;
    [...mats][0].addEventListener('dispose', () => disposed++);
    disposeVoxProps(grp);
    expect(disposed).toBe(1);
  });

  it('builds a prop whose grids come out empty (a sliver of a rock) without throwing', () => {
    const sliver: Prop = { kind: 'rock', min: [40, 6.5, 40], max: [40.01, 6.51, 40.01] };
    const parts = propParts(sliver, hf);
    expect(parts.walk.data.some((c) => c !== 0) || parts.deco.data.some((c) => c !== 0)).toBe(false);
    const grp = buildVoxProps([sliver], hf);
    expect(grp.children.length).toBe(1);
    disposeVoxProps(grp);
  });
});
