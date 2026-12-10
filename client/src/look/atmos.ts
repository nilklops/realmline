// The look's atmosphere (look-hq): the scene's fog as a node, so it can do more than a flat range fade.
//   distance fog: the scene's own THREE.Fog (near, far, colour: presets, maps and regions still move them)
//   height fog:   thicker in the low ground below the camera (valleys, ravines, the river beds)
//   aerial perspective: the haze in the direction of the sun is warmer and brighter (in-scattering), away from it a
//                 little bluer; far ground loses contrast before it fades
// Every node material with fog (the default) takes it; the sky dome has fog off.
import * as THREE from 'three/webgpu';
import { cameraPosition, clamp, dot, exp, float, fog, max, mix, normalize, positionView, positionWorld, pow, reference, smoothstep, uniform, vec3 } from 'three/tsl';
import { SUN_DIR } from './sun';
import { setWaterQuality, setWaterScene } from './water';

/** how strong the extra height fog is (0: the plain range fog, the 低 preset) */
export const HEIGHT_FOG = uniform(1);

export function installFog(scene: THREE.Scene, sun: THREE.DirectionalLight): void {
  setWaterScene(scene, sun);
  const f = scene.fog as THREE.Fog;
  const near = reference('near', 'float', f);
  const far = reference('far', 'float', f);
  const colour = reference('color', 'color', f) as unknown as THREE.Node<'vec3'>;
  const sunCol = reference('color', 'color', sun) as unknown as THREE.Node<'vec3'>;
  const d = positionView.z.negate();
  // the range fog eased in (a clearer middle distance on 中, 高; 低 keeps the plain ramp)
  const base = pow(smoothstep(near, far, d), mix(float(1), float(1.4), HEIGHT_FOG));
  // thinner air up high: ground above the eye (ridges, peaks) keeps more of its colour
  const up = clamp(positionWorld.y.sub(cameraPosition.y).div(260), 0, 1).mul(0.4).mul(HEIGHT_FOG);
  const baseH = base.mul(float(1).sub(up));
  // height fog: below the camera's eye, in a layer that thickens downward; reaches its strength over distance
  const below = cameraPosition.y.sub(positionWorld.y).sub(4);
  const dens = clamp(below.div(60), 0, 1).mul(0.3).add(0.015);
  // none close in (the play space stays clear), building past ~40 m
  const hf = float(1).sub(exp(d.mul(dens).mul(-0.003))).mul(HEIGHT_FOG).mul(smoothstep(40, 160, d));
  // the farthest range keeps some of its own value (a fully fogged range read as paper cut-outs); 低 fogs all the way
  const k = clamp(baseH.add(hf.mul(float(1).sub(baseH))), 0, mix(float(1), float(0.86), HEIGHT_FOG));
  // in-scattering toward the sun, a cooler haze away from it
  const v = normalize(positionWorld.sub(cameraPosition));
  const mie = pow(max(dot(v, SUN_DIR), 0), 5);
  const warm = mix(colour, colour.mul(sunCol.normalize().mul(1.25)).add(0.04), mie.mul(0.55).mul(HEIGHT_FOG));
  // aerial perspective: away from the sun the haze is bluer
  const cool = mix(warm, warm.mul(vec3(0.82, 0.93, 1.1)), float(1).sub(mie).mul(0.75).mul(HEIGHT_FOG));
  scene.fogNode = fog(cool, k);
}

/** the extra fog's strength for a preset (低 keeps the plain range fog's look) */
export function setFogQuality(q: 'high' | 'mid' | 'low'): void {
  setWaterQuality(q);
  HEIGHT_FOG.value = q === 'low' ? 0 : 1;
}
