// The look's water (look-hq), over the stylised ripple colour each water material already makes:
//   depth:   the ground under the sheet (the viewport's depth) sets the colour (shallow: clear, tinted toward the
//            bed; deep: the water's own colour, darker) and the opacity
//   foam:    a stepped white rim where the sheet meets the shore
//   fresnel: at grazing angles the sky (the fog's horizon colour, bluer up) is reflected
//   sun:     a sharp sun glint off the ripple normal (above white: the bloom picks it up)
// 中 and 高 only: the 低 phone keeps the plain ripple colour (no depth read).
import * as THREE from 'three/webgpu';
import { cameraNear, cameraFar, cameraPosition, clamp, dot, exp, float, floor, fract, max, mix, normalize, perspectiveDepthToViewZ, positionView, positionWorld, pow, reference, reflect, screenUV, sin, smoothstep, time, vec3, vec4, viewportDepthTexture } from 'three/tsl';
import { SUN_DIR } from './sun';
import type { Quality } from '../quality';

type V3 = THREE.Node<'vec3'>;

/**
 * Upgrades a water material: `ripple` is its linear ripple colour, `opacity` its plain opacity. The plain node stays
 * for 低; setWaterQuality picks one.
 */
export function premiumWater(m: THREE.MeshBasicNodeMaterial, ripple: V3, opacity: number): void {
  const { scene, sun } = refs;
  const plain = vec4(ripple, opacity);
  const P = positionWorld;
  const v = normalize(P.sub(cameraPosition));
  // a ripple normal (two moving sine fields; stepped a little, as the voxel look)
  const t = time;
  const gx = sin(P.x.mul(0.9).add(P.z.mul(0.35)).add(t.mul(1.1))).add(sin(P.x.mul(2.3).sub(P.z.mul(1.7)).add(t.mul(1.9))).mul(0.5));
  const gz = sin(P.z.mul(0.8).sub(P.x.mul(0.4)).add(t.mul(0.9))).add(sin(P.z.mul(2.1).add(P.x.mul(1.3)).sub(t.mul(1.6))).mul(0.5));
  const n = normalize(vec3(gx.mul(0.06), 1, gz.mul(0.06)));
  // depth of water along the view, then vertical
  const sceneZ = perspectiveDepthToViewZ(viewportDepthTexture(screenUV), cameraNear, cameraFar);
  const along = max(positionView.z.sub(sceneZ), 0);
  const depth = along.mul(max(v.y.negate(), 0.08));
  const deepK = float(1).sub(exp(depth.mul(-0.9)));
  const shallow = ripple.mul(vec3(1.15, 1.18, 1.05)).add(vec3(0.02, 0.05, 0.04));
  const deep = ripple.mul(vec3(0.42, 0.55, 0.68));
  let c: V3 = mix(shallow, deep, deepK);
  // sky reflection
  const fog = scene?.fog ? (reference('color', 'color', scene.fog) as unknown as V3) : vec3(0.7, 0.8, 0.9);
  const r = reflect(v, n);
  const sky = mix(fog, fog.mul(vec3(0.55, 0.74, 1.12)), clamp(r.y.mul(2.5), 0, 1));
  const cosT = clamp(dot(v.negate(), n), 0, 1);
  const F = float(0.03).add(pow(float(1).sub(cosT), 5).mul(0.6));
  c = mix(c, sky, F);
  // sun glint
  const sunCol = sun ? (reference('color', 'color', sun) as unknown as V3) : vec3(1, 0.95, 0.85);
  const spec = pow(max(dot(r, SUN_DIR), 0), 180).mul(3.2);
  c = c.add(sunCol.mul(spec));
  // shore foam: stepped bands where the water is shallow
  // a soft broken band (value noise on 25 cm cells, drifting), wider than the bank's block steps
  const q = floor(P.xz.mul(4)).add(floor(t.mul(2)));
  const nz = fract(sin(q.x.mul(127.1).add(q.y.mul(311.7))).mul(43758.5453));
  const edge = smoothstep(0.3, 0.0, depth.add(nz.mul(0.12)));
  const foam = edge.mul(edge).mul(smoothstep(0.25, 0.6, nz.add(edge.mul(0.5))));
  c = mix(c, vec3(0.9, 0.94, 0.95), foam.mul(0.7));
  const a = clamp(mix(float(opacity * 0.55), float(Math.min(1, opacity + 0.15)), smoothstep(0.0, 1.4, depth)).add(foam.mul(0.6)).add(F.mul(0.3)), 0, 1);
  const rich = vec4(c, a);
  m.userData.lookWater = { plain, rich };
  m.colorNode = quality === 'low' ? plain : rich;
  m.addEventListener('dispose', () => WATERS.delete(m));
  WATERS.add(m);
}

const WATERS = new Set<THREE.MeshBasicNodeMaterial>();
let quality: Quality = 'high';
const refs: { scene: THREE.Scene | null; sun: THREE.DirectionalLight | null } = { scene: null, sun: null };
/** the scene drawn (its fog colour is the sky the water reflects) and its sun */
export function setWaterScene(scene: THREE.Scene, sun: THREE.DirectionalLight): void {
  refs.scene = scene;
  refs.sun = sun;
}

export function setWaterQuality(q: Quality): void {
  quality = q;
  for (const m of WATERS) {
    const w = m.userData.lookWater as { plain: THREE.Node; rich: THREE.Node };
    const next = q === 'low' ? w.plain : w.rich;
    if (m.colorNode !== next) {
      m.colorNode = next as THREE.Node<'vec4'>;
      m.needsUpdate = true;
    }
  }
}
