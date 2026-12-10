// Test helpers for clips (tests only): sample a library clip on a fresh skeleton.
import * as THREE from 'three/webgpu';
import { DUMMY_BONES, type Grip, INFANTRY_BONES } from './bones';
import { clipEntry } from './library';
import { makeSkeleton } from './skin';

/**
 * Plays the clip alone (weight 1) on a rest skeleton at clip time t and returns every bone's model
 * position and rotation. An additive clip is sampled on top of the rest pose.
 */
export function sampleClip(grip: Grip | 'dummy', name: string, t: number): Record<string, { p: THREE.Vector3; q: THREE.Quaternion }> {
  const entry = clipEntry(grip, name);
  const { root, bones } = makeSkeleton(grip === 'dummy' ? DUMMY_BONES : INFANTRY_BONES);
  const mixer = new THREE.AnimationMixer(root);
  const action = mixer.clipAction(entry.clip);
  if (!entry.loop) {
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
  }
  action.setEffectiveWeight(1).play();
  action.time = t;
  mixer.update(0);
  root.updateMatrixWorld(true);
  const out: Record<string, { p: THREE.Vector3; q: THREE.Quaternion }> = {};
  for (const [n, b] of Object.entries(bones)) out[n] = { p: b.getWorldPosition(new THREE.Vector3()), q: b.getWorldQuaternion(new THREE.Quaternion()) };
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
  return out;
}
