import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { Heightfield, type MapData, type Prop } from './terrain';
import { GRASS_CELL_M, VoxGrass, grassAt, grassKeep } from './voxgrass';
import { VOX, columnTop } from './voxlook';

const grid = 64, size = 64;
function fixture(props: Prop[] = []): MapData {
  const n = 65;
  const h = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      let y = 10 + Math.sin(i * 0.3) * 0.4;
      if (i >= 40) y += 3; // a cliff along x = 40
      h[j * n + i] = y;
    }
  const water = new Uint8Array(grid * grid);
  for (let j = 0; j < grid; j++) water[j * grid + 10] = 1; // water column x in [10, 11)
  const z = new Uint8Array(grid * grid);
  return { hf: new Heightfield(h, n, size / (n - 1), size, props), water, buildable: z, territory: z, grid, heightScale: 0.001 };
}

const scan = (map: MapData, x0: number, z0: number, x1: number, z1: number, f: (x: number, z: number, k: ReturnType<typeof grassAt>) => void, boxes?: { min: number[]; max: number[] }[]) => {
  for (let x = x0; x < x1; x += 0.07) for (let z = z0; z < z1; z += 0.07) f(x, z, grassAt(map, x, z, boxes));
};

describe('grassAt', () => {
  it('is deterministic per position and grows all four kinds', () => {
    const map = fixture();
    const kinds = new Set<string>();
    scan(map, 14, 14, 38, 30, (x, z, k) => {
      expect(grassAt(map, x, z)).toBe(k);
      if (k) kinds.add(k);
    });
    expect([...kinds].sort()).toEqual(['flower', 'gravel', 'pebble', 'tuft']);
  });

  it('never grows on water, inside prop or building boxes, or on cliff rims', () => {
    const bridge: Prop = { kind: 'bridge', min: [20, 9.8, 20], max: [24, 10.3, 22] };
    const map = fixture([bridge]);
    const bld = { min: [26, 9, 20], max: [28, 12, 22] };
    let grew = 0;
    scan(map, 9, 18, 12, 24, (x, z, k) => {
      if (x >= 10 && x < 11) expect(k).toBeNull();
    });
    scan(map, 20, 20, 24, 22, (x, z, k) => expect(k).toBeNull());
    scan(map, 26, 20, 28, 22, (x, z, k) => expect(k).toBeNull(), [bld]);
    scan(map, 26, 20, 28, 22, (x, z, k) => (k ? grew++ : 0)); // without the building it does grow
    expect(grew).toBeGreaterThan(0);
    // the 3 m ramp over x in [39, 40] is a cliff: nothing grows on it
    scan(map, 39.05, 18, 39.95, 30, (x, z, k) => expect(k).toBeNull());
    let near = 0;
    scan(map, 38, 18, 39.5, 30, (x, z, k) => (k ? near++ : 0));
    expect(near).toBeGreaterThan(0);
  });
});

describe('VoxGrass', () => {
  const cam = { x: 32, z: 24 };
  const run = (map: MapData, boxes: { min: number[]; max: number[] }[] = [], x = cam.x, z = cam.z) => {
    const g = new VoxGrass(map);
    for (let i = 0; i < 40; i++) g.update(x, z, boxes);
    return g;
  };
  const count = (g: VoxGrass, ci: number, cj: number, x: number, z: number) => g.cellInstances(ci, cj, x, z).length;

  it('thins out with distance and is empty beyond the radius', () => {
    const map = fixture();
    // same cell, camera moved away along z: 4, 16, 24, 26 m from the cell centre
    const cx = 28, cz = 28; // a flat cell [28,32)x[28,32)
    const counts = [4, 16, 24, 28].map((d) => {
      const g = run(map, [], 30, 30 - d);
      return count(g, cx / GRASS_CELL_M, cz / GRASS_CELL_M, 30, 30 - d);
    });
    expect(counts[0]).toBeGreaterThan(counts[1]);
    expect(counts[1]).toBeGreaterThan(counts[2]);
    expect(counts[3]).toBe(0);
    expect(grassKeep(VOX.grassFadeStartM)).toBe(1);
    expect(grassKeep(VOX.grassRadiusM)).toBe(0);
  });

  it('sits on columnTop', () => {
    const map = fixture();
    const g = run(map);
    let n = 0;
    for (let cj = 4; cj < 8; cj++)
      for (let ci = 6; ci < 10; ci++)
        for (const [x, y, z] of g.cellInstances(ci, cj, cam.x, cam.z)) {
          expect(y).toBeCloseTo(columnTop((px, pz) => map.hf.heightAt(px, pz), x, z), 5);
          n++;
        }
    expect(n).toBeGreaterThan(50);
  });

  it('keeps instance and triangle counts bounded', () => {
    const cam3 = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 500);
    cam3.position.set(cam.x, 13, cam.z);
    cam3.lookAt(cam.x, 11, cam.z + 10);
    cam3.updateMatrixWorld();
    const g = new VoxGrass(fixture());
    for (let i = 0; i < 80; i++) g.update(cam.x, cam.z, [], cam3);
    expect(g.stats.instances).toBeGreaterThan(0);
    expect(g.stats.triangles).toBeLessThan(600_000); // game view, on fully grassy ground
  });

  it('density (graphics quality) thins the layer at once; 1 draws what it drew before', () => {
    const cam3 = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 500);
    cam3.position.set(cam.x, 13, cam.z);
    cam3.lookAt(cam.x, 11, cam.z + 10);
    cam3.updateMatrixWorld();
    const g = new VoxGrass(fixture());
    for (let i = 0; i < 80; i++) g.update(cam.x, cam.z, [], cam3);
    const full = g.stats.instances;
    expect(g.density).toBe(1);
    g.density = 0.3;
    g.update(cam.x, cam.z, [], cam3);
    expect(g.stats.instances).toBeGreaterThan(full * 0.15);
    expect(g.stats.instances).toBeLessThan(full * 0.45);
    g.density = 1;
    g.update(cam.x, cam.z, [], cam3);
    expect(g.stats.instances).toBe(full);
  });

  it('a building placed later removes the grass under it', () => {
    const map = fixture();
    const g = new VoxGrass(map);
    for (let i = 0; i < 40; i++) g.update(cam.x, cam.z, []);
    const ci = 7, cj = 5; // [28,32) x [20,24)
    const before = g.cellInstances(ci, cj, cam.x, cam.z);
    expect(before.some(([x, , z]) => x > 29 && x < 31 && z > 21 && z < 23)).toBe(true);
    const boxes = [{ min: [29, 9, 21], max: [31, 14, 23] }];
    for (let i = 0; i < 40; i++) g.update(cam.x, cam.z, boxes);
    const after = g.cellInstances(ci, cj, cam.x, cam.z);
    expect(after.some(([x, , z]) => x > 29 && x < 31 && z > 21 && z < 23)).toBe(false);
    expect(after.length).toBeGreaterThan(0);
  });

  it('composes only cells in view, and again when the camera turns', () => {
    const map = fixture();
    const cam3 = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 500);
    cam3.position.set(cam.x, 12, cam.z);
    cam3.lookAt(cam.x, 12, cam.z + 10); // looking +z
    cam3.updateMatrixWorld();
    const g = new VoxGrass(map);
    for (let i = 0; i < 60; i++) g.update(cam.x, cam.z, [], cam3);
    const all = run(map);
    expect(g.stats.instances).toBeLessThan(all.stats.instances * 0.7);
    expect(g.stats.instances).toBeGreaterThan(0);
    for (const [ci, cj] of g.visibleCells()) {
      // no cell that lies wholly behind the camera plane (z < cam.z - 4) is composed
      expect((cj + 1) * GRASS_CELL_M).toBeGreaterThan(cam.z - 1);
      void ci;
    }
    const before = g.stats.instances;
    cam3.lookAt(cam.x, 12, cam.z - 10); // turn around
    cam3.updateMatrixWorld();
    g.update(cam.x, cam.z, [], cam3);
    const behind = g.visibleCells().every(([, cj]) => cj * GRASS_CELL_M < cam.z + 1);
    expect(behind).toBe(true);
    expect(g.stats.instances).toBeGreaterThan(0);
    expect(g.stats.instances).not.toBe(before);
  });

  it('uploads only the used part of the instance buffers, and nothing when it did not change', () => {
    const map = fixture();
    const cam3 = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 500);
    cam3.position.set(cam.x, 13, cam.z);
    cam3.lookAt(cam.x, 11, cam.z + 10);
    cam3.updateMatrixWorld();
    const g = new VoxGrass(map);
    for (let i = 0; i < 60; i++) g.update(cam.x, cam.z, [], cam3);
    type S = { mesh: THREE.InstancedMesh; tint: THREE.InstancedBufferAttribute; count: number };
    const slots = (g as unknown as { slots: S[] }).slots;
    // what the renderer does once it has uploaded a range
    const rendered = () => slots.forEach((s) => (s.mesh.instanceMatrix.clearUpdateRanges(), s.tint.clearUpdateRanges()));
    rendered();
    g.update(cam.x + 0.3, cam.z + 0.3, [], cam3); // moved: the fade changes, so does the content
    let used = 0;
    for (const s of slots) {
      if (s.mesh.instanceMatrix.updateRanges.length === 0) continue;
      used++;
      expect(s.mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: s.count * 16 }]);
      expect(s.tint.updateRanges).toEqual([{ start: 0, count: s.count * 3 }]);
      expect(s.count).toBeLessThan(6000);
    }
    expect(used).toBeGreaterThan(4);
    rendered();
    const versions = () => slots.map((s) => [s.mesh.instanceMatrix.version, s.tint.version]).flat();
    // a small turn (well under the culling margin) recomposes nothing
    const v0 = versions();
    cam3.rotateY(0.01);
    cam3.updateMatrixWorld();
    g.update(cam.x + 0.3, cam.z + 0.3, [], cam3);
    expect(versions()).toEqual(v0);
    // recomposing the same view uploads nothing
    const compose = () => (g as unknown as { compose(x: number, z: number): void }).compose(cam.x + 0.3, cam.z + 0.3);
    const v1 = versions();
    compose();
    expect(versions()).toEqual(v1);
  });
});
