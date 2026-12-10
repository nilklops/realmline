import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { rng, RibbonPool, RIBBON_BREAK_M, ARROW_STICK_MS, ArrowPool, CubePool, FxPools, type CubeSpawn } from './fxpool';
import { FXT } from './master';

const white = new THREE.Color(1, 1, 1);
const cube = (o: Partial<CubeSpawn> = {}): CubeSpawn => ({ pos: [0, 1, 0], vel: [0, 0, 0], size: 0.1, life: 10, colour: white, g: 0, ...o });
const posOf = (m: THREE.InstancedMesh, i: number) => {
  const M = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  m.getMatrixAt(i, M); M.decompose(p, q, s); return { p, s };
};
const tris = (p: RibbonPool) => p.mesh.geometry.drawRange.count / 3;

describe('rng', () => {
  it('is deterministic', () => {
    const a = rng(7), b = rng(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe('RibbonPool', () => {
  it('drops samples older than the life', () => {
    const p = new RibbonPool(64);
    p.add(1, [0, 1, 0], [0, 2, 0], white, 0);
    p.add(1, [0.1, 1, 0], [0.1, 2, 0], white, 10);
    p.step(121, 120);
    expect(p.live).toBe(1);
    p.step(131, 120);
    expect(p.live).toBe(0);
    expect(tris(p)).toBe(0);
  });
  it('a sample with its own life outlives the default (Task 43: slash waves, streaks)', () => {
    const p = new RibbonPool(64);
    p.add(1, [0, 1, 0], [0, 2, 0], white, 0, 1, 250);
    p.add(1, [0.1, 1, 0], [0.1, 2, 0], white, 0, 1, 250);
    p.step(200, 120);
    expect(p.live).toBe(2);
    expect(tris(p)).toBe(4);
    p.step(251, 120);
    expect(p.live).toBe(0);
  });
  it('joins samples of one key, never of two keys', () => {
    const p = new RibbonPool(64);
    p.add(1, [0, 1, 0], [0, 2, 0], white, 0);
    p.add(1, [0.2, 1, 0], [0.2, 2, 0], white, 0);
    p.add(2, [5, 1, 0], [5, 2, 0], white, 0);
    p.add(2, [5.2, 1, 0], [5.2, 2, 0], white, 0);
    p.step(1, 120);
    expect(tris(p)).toBe(8); // 2 segments × 4 triangles
  });
  it('breaks the strip across a jump in position', () => {
    const p = new RibbonPool(64);
    p.add(1, [0, 1, 0], [0, 2, 0], white, 0);
    p.add(1, [RIBBON_BREAK_M + 0.1, 1, 0], [RIBBON_BREAK_M + 0.1, 2, 0], white, 0);
    p.step(1, 120);
    expect(tris(p)).toBe(0);
  });
  it('is one drawable for any number of keys', () => {
    const p = new RibbonPool(256), g = new THREE.Group();
    g.add(p.mesh);
    for (let k = 0; k < 20; k++) p.add(k, [k, 1, 0], [k, 2, 0], white, 0);
    let draws = 0;
    g.traverse((o) => { if ((o as THREE.Mesh).isMesh) draws++; });
    expect(draws).toBe(1);
  });
  it('keeps the newest maxSamples when full', () => {
    const p = new RibbonPool(8);
    for (let i = 0; i < 12; i++) p.add(1, [i * 0.01, 1, 0], [i * 0.01, 2, 0], white, i);
    expect(p.live).toBe(8);
  });
});

describe('CubePool', () => {
  it('align: no start rotation and no spin', () => {
    const pool = new CubePool(4, new THREE.MeshBasicMaterial());
    pool.spawn({ pos: [0, 5, 0], vel: [0, 0, 0], size: 0.25, life: 1, colour: new THREE.Color(), g: 0, hold: true, align: true });
    pool.step(0.3, () => 0);
    const M = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    pool.mesh.getMatrixAt(0, M); M.decompose(p, q, sc);
    expect(q.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 6);
  });
  it('keeps live at the cap and reuses the oldest slot', () => {
    const pool = new CubePool(16, new THREE.MeshBasicMaterial());
    for (let k = 0; k < 26; k++) pool.spawn(cube({ pos: [k, 1, 0] }));
    pool.step(0, () => 0);
    expect(pool.live).toBe(16);
    expect(posOf(pool.mesh, 0).p.x).toBeCloseTo(16); // spawn #16 replaced slot 0
    expect(posOf(pool.mesh, 9).p.x).toBeCloseTo(25);
    expect(posOf(pool.mesh, 10).p.x).toBeCloseTo(10);
  });
  it('bounces once on the terrain height and rests on it', () => {
    const pool = new CubePool(4, new THREE.MeshBasicMaterial());
    pool.spawn(cube({ pos: [0, 5, 0], size: 0.1, g: -14 }));
    const ys: number[] = [];
    for (let i = 0; i < 300; i++) { pool.step(1 / 60, () => 3.2); ys.push(posOf(pool.mesh, 0).p.y); }
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(3.2 + 0.05 - 1e-6);
    expect(ys.at(-1)).toBeCloseTo(ys.at(-11)!, 5); // at rest
  });
  it('writes no matrices once every cube is dead', () => {
    const pool = new CubePool(8, new THREE.MeshBasicMaterial());
    for (let k = 0; k < 5; k++) pool.spawn(cube({ life: 0.05 }));
    pool.step(0.1, () => 0); // they die here (zeroed once)
    expect(pool.live).toBe(0);
    expect(pool.mesh.count).toBe(0);
    const spy = vi.spyOn(pool.mesh, 'setMatrixAt');
    pool.step(0.016, () => 0);
    expect(spy).not.toHaveBeenCalled();
  });
  it('mesh.count is the high-water mark of live slots', () => {
    const pool = new CubePool(32, new THREE.MeshBasicMaterial());
    for (let k = 0; k < 7; k++) pool.spawn(cube());
    pool.step(0, () => 0);
    expect(pool.mesh.count).toBe(7);
  });
  it('a hold cube keeps its full size until it dies', () => {
    const pool = new CubePool(2, new THREE.MeshBasicMaterial());
    pool.spawn(cube({ life: 1, hold: true, size: 0.2 }));
    pool.step(0.9, () => 0);
    expect(posOf(pool.mesh, 0).s.x).toBeCloseTo(0.2);
  });
});

describe('ArrowPool', () => {
  it('flies from → to, sticks for ARROW_STICK_MS, then is gone', () => {
    const a = new ArrowPool(8);
    a.spawn([0, 10, 0], [0, 0, 0], 1000, 500);
    a.step(1250);
    expect(posOf(a.mesh, 0).p.y).toBeCloseTo(5, 1);
    a.step(1500 + ARROW_STICK_MS - 1);
    expect(posOf(a.mesh, 0).p.y).toBeCloseTo(0, 1);
    a.step(1500 + ARROW_STICK_MS + 1);
    expect(a.mesh.count).toBe(0);
  });
  it('an arrow is not drawn before its t0', () => {
    const a = new ArrowPool(8);
    a.spawn([0, 10, 0], [0, 0, 0], 1000, 500);
    const scaleX = () => { const M = new THREE.Matrix4(); a.mesh.getMatrixAt(0, M); return Math.hypot(M.elements[0], M.elements[1], M.elements[2]); };
    a.step(999);
    expect(scaleX()).toBe(0);
    a.step(1000);
    expect(scaleX()).toBeCloseTo(1);
  });
});

describe('FxPools', () => {
  it('is exactly 5 drawables with the tuning caps', () => {
    const P = new FxPools();
    const draws: THREE.Object3D[] = [];
    P.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) draws.push(o); });
    expect(draws).toHaveLength(5);
    expect(P.lit.mesh.instanceMatrix.count).toBe(FXT.pool_lit);
    expect(P.add.mesh.instanceMatrix.count).toBe(FXT.pool_add);
    expect(draws.every((o) => o.frustumCulled === false)).toBe(true);
  });
  it('draws counts only the pools with something to draw (Game.fxStats)', () => {
    const P = new FxPools(), ground = () => -100;
    expect(P.draws).toBe(0);
    P.lit.spawn(cube({ g: 0 }));
    P.step(0, 0.01, ground);
    expect(P.draws).toBe(1);
    P.add.spawn(cube());
    P.arrows.spawn([0, 1, 0], [0, 1, -10], 0, 500);
    P.step(10, 0.01, ground);
    expect(P.draws).toBe(3);
    P.ribbons.add(1, [0, 1, 0], [0, 2, 0], white, 10);
    P.ribbons.add(1, [0.05, 1, 0], [0.05, 2, 0], white, 20);
    P.step(20, 0.01, ground);
    expect(P.draws).toBe(4);
    // everything dies: back to 0
    P.step(5000, 20, ground);
    expect(P.draws).toBe(0);
  });
});
