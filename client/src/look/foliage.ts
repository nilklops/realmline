// The look's foliage (look-hq) for the swaying scenery (trees, bushes): the crowns were flat bands of two greens.
//   height AO: the underside and the inside of a crown are darker than its top (the model's own height)
//   translucency: looking toward the sun, leaves glow yellow-green (light through them)
//   a little variation per voxel cell so a crown reads as leaves, not a painted blob
import { attribute, cameraPosition, cross, dFdx, dFdy, dot, float, floor, fract, max, mix, normalize, positionLocal, positionWorld, pow, sin, smoothstep, vec3 } from 'three/tsl';
import type * as THREE from 'three/webgpu';
import { SUN_DIR } from './sun';

type V3 = THREE.Node<'vec3'>;

export function foliage(c: V3): V3 {
  const leafy = smoothstep(1.2, 1.6, c.y.div(max(max(c.x, c.z), 0.004)));
  const ao = mix(float(0.7), float(1.08), smoothstep(0.6, 5.5, positionLocal.y));
  const cell = floor(positionWorld.mul(8));
  const n = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))).mul(43758.5453)).sub(0.5).mul(0.14);
  const v = normalize(positionWorld.sub(cameraPosition));
  const trans = pow(max(dot(v, SUN_DIR), 0), 4).mul(0.45);
  const leaf = c.mul(ao.add(n)).add(vec3(0.16, 0.2, 0.04).mul(trans).mul(c.y.mul(2).add(0.2)));
  return mix(c.mul(mix(float(0.85), float(1), smoothstep(0.3, 2.5, positionLocal.y))), leaf, leafy) as V3;
}

/**
 * The same for merged models whose geometry is in world space (the town props loader's trees): a multiplier from the
 * vertex colour (leaves: green over red and blue) and the face normal (screen derivatives): undersides darker, a
 * little per-cell variation, light through the leaves toward the sun.
 */
export function foliageFlatFactor(): V3 {
  const c = attribute('color', 'vec3');
  // green over red and blue by a ratio (the colours may be linear: small differences)
  const leafy = smoothstep(1.2, 1.6, c.y.div(max(max(c.x, c.z), 0.004)));
  const n = normalize(cross(dFdx(positionWorld), dFdy(positionWorld)));
  const ny = n.y.mul(n.dot(cameraPosition.sub(positionWorld)).sign());
  const ao = mix(float(0.62), float(1.08), ny.mul(0.5).add(0.5));
  const cell = floor(positionWorld.mul(8));
  const jn = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))).mul(43758.5453)).sub(0.5).mul(0.22);
  const v = normalize(positionWorld.sub(cameraPosition));
  const trans = pow(max(dot(v, SUN_DIR), 0), 4).mul(0.35);
  const k = ao.add(jn).add(trans);
  return mix(vec3(1, 1, 1), vec3(k, k, k.mul(0.92).add(0.08)), leafy) as V3;
}
