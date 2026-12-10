import * as THREE from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { CubePool } from './fxpool';
import { MINE_FX, mineAudio, mineStrike } from './minefx';

const pools = () => ({ lit: new CubePool(64, new THREE.MeshBasicMaterial()), add: new CubePool(64, new THREE.MeshBasicMaterial()) });

describe('pick strike effects (Task 39 addition)', () => {
  afterEach(() => { mineAudio.tink = null; });
  it('throws crystal chips (lit pool) and a spark (additive pool) at the point', () => {
    const p = pools();
    mineStrike(p, new THREE.Vector3(1, 0.3, -2), [1, 0], 7);
    expect(p.lit.live).toBe(MINE_FX.chips);
    expect(p.add.live).toBe(MINE_FX.sparks);
    // the chips start at the point and fly up and back toward the miner (+Z here)
    const m = new THREE.Matrix4(), v = new THREE.Vector3();
    p.lit.step(1e-4, () => -10);
    p.lit.mesh.getMatrixAt(0, m);
    expect(v.setFromMatrixPosition(m).distanceTo(new THREE.Vector3(1, 0.3, -2))).toBeLessThan(0.01);
    p.lit.step(0.05, () => -10);
    let up = 0, back = 0;
    for (let i = 0; i < MINE_FX.chips; i++) {
      p.lit.mesh.getMatrixAt(i, m);
      v.setFromMatrixPosition(m);
      if (v.y > 0.3) up++;
      if (v.z > -2) back++;
    }
    expect(up).toBe(MINE_FX.chips);
    expect(back).toBe(MINE_FX.chips);
  });
  it('is repeatable from its seed', () => {
    const a = pools(), b = pools();
    mineStrike(a, new THREE.Vector3(0, 0, 0), [0, 1], 42);
    mineStrike(b, new THREE.Vector3(0, 0, 0), [0, 1], 42);
    a.lit.step(0.1, () => -10); b.lit.step(0.1, () => -10);
    expect(Array.from(a.lit.mesh.instanceMatrix.array)).toEqual(Array.from(b.lit.mesh.instanceMatrix.array));
  });
  it('calls the tink audio hook once per strike with the point (no hook: nothing happens)', () => {
    const p = pools();
    expect(() => mineStrike(p, new THREE.Vector3(0, 0, 0), [0, 1], 1)).not.toThrow();
    const calls: number[][] = [];
    mineAudio.tink = (x, y, z) => calls.push([x, y, z]);
    mineStrike(p, new THREE.Vector3(2, 0.5, 3), [2, 4], 2);
    expect(calls).toEqual([[2, 0.5, 3]]);
  });
});
