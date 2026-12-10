// Animation level of detail (spec 6.13): how often a body's bones are posed, by its distance from
// the camera, and the cull test that stands in for three's (a skinned body is frustumCulled = false,
// since its rest-pose bounds would drop a fallen body or a dash arc).
import * as THREE from 'three/webgpu';
import { ANIM } from '../master';

/** Infinity (every frame) within lod_full_m, lod_mid_hz within lod_mid_m, else lod_far_hz; 0 when !inView */
export function animUpdateHz(distM: number, inView: boolean): number {
  if (!inView) return 0;
  if (distM <= ANIM.lod_full_m) return Infinity;
  return distM <= ANIM.lod_mid_m ? ANIM.lod_mid_hz : ANIM.lod_far_hz;
}

/**
 * a pose is due this much (ms) before its full period: frame times wobble around the display's period, and a strict
 * test (period 33.3 ms, two 60 Hz frames 33.2 ms) would put it off a whole frame now and then (an uneven cadence)
 */
export const POSE_SLACK_MS = 2;

/** an off-screen body this close to the camera is still drawn: its sun shadow can fall on screen */
export const OFFSCREEN_DRAW_M = 12;

/** whether a body is drawn (and its bones' matrices updated): on screen, or off it but near the camera */
export function bodyDrawn(inView: boolean, distM: number): boolean {
  return inView || distM <= OFFSCREEN_DRAW_M;
}

/** the radius of the sphere round a body that decides whether it is on screen */
export const CULL_RADIUS_M = 2.5;

const sphere = new THREE.Sphere();

/** whether a body standing at (x, y, z) may be on screen: a CULL_RADIUS_M sphere centred 1 m above its feet */
export function inCullSphere(frustum: THREE.Frustum, x: number, y: number, z: number): boolean {
  sphere.center.set(x, y + 1, z);
  sphere.radius = CULL_RADIUS_M;
  return frustum.intersectsSphere(sphere);
}
