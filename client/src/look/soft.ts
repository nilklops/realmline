// The look's soft puffs (look-hq): smoke and steam cubes with soft edges (the faces fade where they turn away from
// the view, so a cube reads as a puff, not a box) and a soft-particle fade where they cut into the ground or a wall
// (the viewport's depth). The cubes stay cubes: the voxel look.
import * as THREE from 'three/webgpu';
import { abs, cameraFar, cameraNear, clamp, float, materialColor, materialOpacity, normalView, perspectiveDepthToViewZ, positionView, pow, screenUV, vec4, viewportDepthTexture } from 'three/tsl';

export function softPuff(color: THREE.ColorRepresentation, opacity: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ color, transparent: true, opacity, depthWrite: false });
  const face = pow(abs(normalView.z), 1.6);
  const sceneZ = perspectiveDepthToViewZ(viewportDepthTexture(screenUV), cameraNear, cameraFar);
  const soft = clamp(positionView.z.sub(sceneZ).div(0.6), 0, 1);
  m.colorNode = vec4(materialColor, 1);
  m.opacityNode = materialOpacity.mul(face.mul(0.75).add(0.25)).mul(soft).mul(float(1));
  return m as unknown as THREE.MeshBasicMaterial;
}
