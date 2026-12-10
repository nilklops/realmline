import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { OFFSCREEN_DRAW_M } from './anim/lod';
import { Horses } from './horses';
import type { ActorRig } from './rigs';

describe('Horses: off-screen horses', () => {
  it('a mounted horse off screen and far is not drawn nor its matrices updated; back in view it is', () => {
    const scene = new THREE.Scene();
    const horses = new Horses(scene, () => 11.7);
    const rider = { root: new THREE.Group() } as unknown as ActorRig;
    const s = { x: 0, y: 0, z: 0, yaw: 0, mounted: true, onGround: true };
    horses.frame(7, rider, s, 0, 10, true);
    const horse = scene.children.find((o) => o !== rider.root)!;
    expect(horse).toBeDefined();
    expect(horse.visible).toBe(true);
    horses.frame(7, rider, s, 16, OFFSCREEN_DRAW_M + 20, false);
    expect(horse.visible).toBe(false);
    expect(horse.matrixWorldAutoUpdate).toBe(false);
    // off screen but near: drawn (its shadow)
    horses.frame(7, rider, s, 32, 5, false);
    expect(horse.visible).toBe(true);
    horses.frame(7, rider, s, 48, OFFSCREEN_DRAW_M + 20, true);
    expect(horse.visible).toBe(true);
    expect(horse.matrixWorldAutoUpdate).toBe(true);
  });
});
