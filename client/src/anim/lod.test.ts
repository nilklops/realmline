import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { CULL_RADIUS_M, OFFSCREEN_DRAW_M, animUpdateHz, bodyDrawn, inCullSphere } from './lod';

describe('animation LOD (spec 6.13)', () => {
  it('rates by distance; none out of view', () => {
    expect(animUpdateHz(10, true)).toBe(Infinity);
    expect(animUpdateHz(25, true)).toBe(Infinity);
    expect(animUpdateHz(40, true)).toBe(30);
    expect(animUpdateHz(80, true)).toBe(15);
    for (const d of [1, 40, 80]) expect(animUpdateHz(d, false)).toBe(0);
  });
  it('the cull sphere is 2.5 m round the body', () => {
    expect(CULL_RADIUS_M).toBe(2.5);
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 500); cam.updateMatrixWorld();
    const f = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    expect(inCullSphere(f, 0, 0, -10)).toBe(true);
    expect(inCullSphere(f, 0, 0, 10)).toBe(false);
  });
  it('a body off screen is drawn only near the camera (its sun shadow)', () => {
    expect(bodyDrawn(true, 200)).toBe(true);
    expect(bodyDrawn(false, OFFSCREEN_DRAW_M)).toBe(true);
    expect(bodyDrawn(false, OFFSCREEN_DRAW_M + 0.1)).toBe(false);
  });
});
