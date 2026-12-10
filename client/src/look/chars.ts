// The look's character material (look-hq): the bodies' Lambert with a rim of light round the silhouette. The rim is
// tinted by team (blue A, red B; others a neutral sky white) so a body reads against dark ground, in a shadow or in
// a dim interior; it is emissive (the hit flash's emissive is added to it, as before).
import * as THREE from 'three/webgpu';
import { abs, float, materialEmissive, normalView, pow, uniform, vec3 } from 'three/tsl';

/** the rim's strength (0 on 低: the phone keeps the plain body) */
export const RIM = uniform(0.32);
const TEAM_RIM: [number, number, number][] = [
  [0.45, 0.68, 1.0],
  [1.0, 0.5, 0.42],
];
const NEUTRAL: [number, number, number] = [0.82, 0.86, 0.95];

export function charMaterial(team: number): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertNodeMaterial({ vertexColors: true });
  const c = TEAM_RIM[team] ?? NEUTRAL;
  const f = pow(float(1).sub(abs(normalView.z)), 3);
  m.emissiveNode = materialEmissive.add(vec3(...c).mul(f).mul(RIM));
  return m as unknown as THREE.MeshLambertMaterial;
}

export function setRimQuality(q: 'high' | 'mid' | 'low'): void {
  RIM.value = q === 'low' ? 0 : 0.32;
}
