import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { VOX, VoxGrid, coarsen, columnTop, footOffset, meshVox, meshVoxArrays, visualSurfaceAt } from './voxlook';

const isFlat = (p: { getY(i: number): number }, _a: 'y', i: number) => {
  const f = Math.floor(i / 4) * 4; return [1, 2, 3].every((k) => p.getY(f + k) === p.getY(f));
};

describe('voxlook', () => {
  it('culls faces between filled grains', () => {
    const g = new VoxGrid(2, 1, 1); g.set(0, 0, 0, 0xff0000); g.set(1, 0, 0, 0xff0000);
    expect(meshVox(g, 0.1).index!.count / 6).toBe(10);
  });
  it('places grains at origin + index x grain', () => {
    const g = new VoxGrid(1, 1, 1); g.set(0, 0, 0, 1);
    const p = meshVox(g, 0.5, { origin: [1, 2, 3] }).getAttribute('position');
    expect(p.count).toBe(24);
    for (let i = 0; i < p.count; i++) {
      expect(p.getX(i)).toBeGreaterThanOrEqual(1 - 1e-6); expect(p.getX(i)).toBeLessThanOrEqual(1.5 + 1e-6);
      expect(p.getY(i)).toBeGreaterThanOrEqual(2 - 1e-6); expect(p.getY(i)).toBeLessThanOrEqual(2.5 + 1e-6);
      expect(p.getZ(i)).toBeGreaterThanOrEqual(3 - 1e-6); expect(p.getZ(i)).toBeLessThanOrEqual(3.5 + 1e-6);
    }
  });
  it('jitter is deterministic for a seed', () => {
    const g = new VoxGrid(3, 3, 3); g.box(0, 0, 0, 2, 2, 2, 0x808080);
    const col = (seed: number) => Array.from(meshVox(g, 0.1, { seed }).getAttribute('color').array);
    expect(col(5)).toEqual(col(5));
    expect(col(5)).not.toEqual(col(6));
  });
  it('shades top brightest and bottom darkest', () => {
    const g = new VoxGrid(1, 1, 1); g.set(0, 0, 0, 0x808080);
    const geo = meshVox(g, 1, { jitter: 0 });
    const p = geo.getAttribute('position'), c = geo.getAttribute('color');
    const faceShade = (test: (i: number) => boolean) => {
      for (let f = 0; f < 6; f++) { const i = f * 4; if ([0, 1, 2, 3].every((k) => test(i + k))) return c.getX(i); }
      return -1;
    };
    const top = faceShade((i) => p.getY(i) === 1 && isFlat(p, 'y', i));
    const bottom = faceShade((i) => p.getY(i) === 0 && isFlat(p, 'y', i));
    expect(top).toBeGreaterThan(bottom);
    expect(bottom).toBeGreaterThan(0);
    const vals = new Set<number>(); for (let i = 0; i < c.count; i++) vals.add(Math.round(c.getX(i) * 1e4));
    expect(vals.size).toBe(4); // top, bottom, two side shades
  });
  it('coarsen keeps thin parts and takes the majority colour', () => {
    const g = new VoxGrid(4, 4, 4); g.set(0, 0, 0, 0x111111);
    g.box(2, 0, 0, 3, 1, 1, 0x222222); g.set(3, 1, 1, 0x333333);
    const c = coarsen(g);
    expect([c.sx, c.sy, c.sz]).toEqual([2, 2, 2]);
    expect(c.get(0, 0, 0)).toBe(0x111111); expect(c.get(1, 0, 0)).toBe(0x222222); expect(c.get(0, 1, 1)).toBe(0);
  });
  it('columnTop rounds the column-centre height to 12.5 cm', () => {
    const h = (x: number, _z: number) => x * 0.3;
    expect(columnTop(h, 1.01, 0)).toBeCloseTo(Math.round((1.0625 * 0.3) / 0.125) * 0.125, 6);
    expect(Math.abs(columnTop(h, 1.01, 0) - h(1.01, 0))).toBeLessThanOrEqual(0.125 / 2 + 0.3 * 0.125 / 2 + 1e-9);
  });
  it('visualSurfaceAt uses a prop top above the ground', () => {
    const prop = { heightAt: () => 4, surfaceAt: () => 10.62 };
    expect(visualSurfaceAt(prop, 1, 1)).toBe(10.62);
    const bare = { heightAt: () => 4.03, surfaceAt: () => 4.03 };
    expect(visualSurfaceAt(bare, 1, 1)).toBeCloseTo(columnTop(bare.heightAt, 1, 1), 9);
  });
  it('footOffset is full on the ground and zero 0.5 m up', () => {
    expect(VOX.footAirM).toBe(0.5);
    expect(footOffset(1.05, 1.0, 1.0)).toBeCloseTo(0.05);
    expect(footOffset(1.05, 1.0, 1.25)).toBeCloseTo(0.025);
    expect(footOffset(1.05, 1.0, 1.6)).toBe(0);
    expect(footOffset(1.05, 1.0, 0.98)).toBeCloseTo(0.05);
  });
});

describe('meshVox columns', () => {
  it('merges vertical runs into one side quad and skips floor faces', () => {
    const g = new VoxGrid(3, 6, 3);
    g.box(1, 0, 1, 1, 4, 1, 0x40a040); // a 1x1x5 blade
    const plain = meshVox(g, 0.1).index!.count / 6;
    const merged = meshVox(g, 0.1, { columns: true });
    expect(plain).toBe(22); // 5 grains x 4 sides + top + bottom
    expect(merged.index!.count / 6).toBe(5); // 4 side quads + top
    const p = merged.getAttribute('position');
    let yMax = 0;
    for (let i = 0; i < p.count; i++) yMax = Math.max(yMax, p.getY(i));
    expect(yMax).toBeCloseTo(0.5, 6);
  });

  it('keeps a quad per colour band', () => {
    const g = new VoxGrid(1, 4, 1);
    g.box(0, 0, 0, 0, 1, 0, 0x40a040);
    g.box(0, 2, 0, 0, 3, 0, 0x80f080);
    expect(meshVox(g, 0.1, { columns: true }).index!.count / 6).toBe(4 * 2 + 1);
  });
});

describe('meshVox rows', () => {
  it('merges upward faces along x per colour run and covers the same area', () => {
    const g = new VoxGrid(6, 1, 2);
    g.box(0, 0, 0, 5, 0, 1, 0x808080);
    g.box(3, 0, 1, 5, 0, 1, 0x404040); // second row splits into two colour runs
    const geo = meshVox(g, 0.1, { rows: true, noBottom: true });
    const p = geo.getAttribute('position'), idx = geo.getIndex()!;
    let tops = 0, area = 0;
    for (let q = 0; q < idx.count / 6; q++) {
      const v = [0, 1, 2, 3].map((k) => idx.getX(q * 6 + (k === 3 ? 5 : k)));
      if (!v.every((i) => Math.abs(p.getY(i) - 0.1) < 1e-6)) continue;
      tops++;
      const xs = v.map((i) => p.getX(i)), zs = v.map((i) => p.getZ(i));
      area += (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs));
    }
    expect(tops).toBe(3);
    expect(area).toBeCloseTo(6 * 2 * 0.01, 6);
  });
  it('does not merge across a covered grain', () => {
    const g = new VoxGrid(3, 2, 1);
    g.box(0, 0, 0, 2, 0, 0, 0x808080);
    g.set(1, 1, 0, 0x808080);
    const geo = meshVox(g, 0.1, { rows: true, noBottom: true });
    const p = geo.getAttribute('position');
    let maxW = 0;
    const idx = geo.getIndex()!;
    for (let q = 0; q < idx.count / 6; q++) {
      const v = [0, 1, 2, 5].map((k) => idx.getX(q * 6 + k));
      if (!v.every((i) => Math.abs(p.getY(i) - 0.1) < 1e-6)) continue;
      const xs = v.map((i) => p.getX(i));
      maxW = Math.max(maxW, Math.max(...xs) - Math.min(...xs));
    }
    expect(maxW).toBeCloseTo(0.1, 6);
  });

  it('merges downward faces along x too when the bottom is kept', () => {
    // a 6×1×3 slab of one colour: each z row's bottom (and top) is one quad
    const g = new VoxGrid(6, 1, 3);
    g.box(0, 0, 0, 5, 0, 2, 0x808080);
    const a = meshVoxArrays(g, 0.1, { rows: true, jitter: 0 });
    let bottoms = 0, tops = 0;
    for (let q = 0; q < a.index.length / 6; q++) {
      const ys = [0, 1, 2, 5].map((k) => a.position[a.index[q * 6 + k] * 3 + 1]);
      if (ys.every((y) => Math.abs(y) < 1e-6)) bottoms++;
      if (ys.every((y) => Math.abs(y - 0.1) < 1e-6)) tops++;
    }
    expect(bottoms).toBe(3);
    expect(tops).toBe(3);
  });

  it('meshes to plain arrays with the colours THREE.Color gives (linear from sRGB)', () => {
    for (const rgb of [0x000001, 0x0a0a0a, 0x5f9cff, 0xb9ad94, 0xffffff, 0x123456]) {
      const g = new VoxGrid(1, 1, 1);
      g.set(0, 0, 0, rgb);
      const a = meshVoxArrays(g, 1, { jitter: 0 });
      expect(a.position).toBeInstanceOf(Float32Array);
      expect(a.index).toBeInstanceOf(Uint32Array);
      const c = new THREE.Color().setHex(rgb);
      // the top face (shade 1) is the third face written
      const v = 2 * 4 * 3;
      expect(a.color[v]).toBeCloseTo(c.r, 6);
      expect(a.color[v + 1]).toBeCloseTo(c.g, 6);
      expect(a.color[v + 2]).toBeCloseTo(c.b, 6);
      const geo = meshVox(g, 1, { jitter: 0 });
      expect(Array.from(geo.getAttribute('color').array)).toEqual(Array.from(a.color));
    }
  });
});
