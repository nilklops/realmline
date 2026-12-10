// The baked clips played the way the game plays them (a slerp per bone between keys), sampled at 240 Hz,
// not only at the keys: nothing sinks into the ground through a fall, lying, getting up or a death; no
// held item (the pickaxe in the mining clip) passes through the body.
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { G, GRIP_OF_STYLE, GRIPS, type Grip, INFANTRY_BONES } from './bones';
import { clipEntry, clipNames } from './library';
import { boneGrains, makeSkeleton } from './skin';
import { heldHulls } from './pickaxe';
import { bodyVols, volGap } from './solve';

const HZ = 240;
type Sampled = Record<string, { p: THREE.Vector3; q: THREE.Quaternion }>;
/** one mixer per clip, sampled at any time (a fresh skeleton per sample is too slow at 240 Hz) */
function player(grip: Grip, name: string): (t: number) => Sampled {
  const e = clipEntry(grip, name), { root, bones } = makeSkeleton(INFANTRY_BONES);
  const mixer = new THREE.AnimationMixer(root), a = mixer.clipAction(e.clip);
  if (!e.loop) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
  a.setEffectiveWeight(1).play();
  return (t) => {
    a.time = t;
    mixer.update(0);
    root.updateMatrixWorld(true);
    const o: Sampled = {};
    for (const [n, b] of Object.entries(bones)) o[n] = { p: b.getWorldPosition(new THREE.Vector3()), q: b.getWorldQuaternion(new THREE.Quaternion()) };
    return o;
  };
}
const dense = (d: number) => Array.from({ length: Math.round(d * HZ) + 1 }, (_, i) => (i / Math.round(d * HZ)) * d);

describe('clips between their keys (240 Hz)', { timeout: 600_000 }, () => {
  it('no grain of any style (body, skirt or robe, held item) is more than 1 cm into the ground through down, lie, getup and death', () => {
    for (const [style, grip] of Object.entries(GRIP_OF_STYLE)) {
      const grains = boneGrains(style, 0, false).map((g) => {
        const b = INFANTRY_BONES[g.bone];
        return { bone: b.name, local: new THREE.Vector3(...g.p).sub(new THREE.Vector3(...b.at)) };
      });
      for (const name of ['down_F', 'down_B', 'lie_F', 'lie_B', 'getup_F', 'getup_B', 'death_F', 'death_B']) {
        const play = player(grip, name), w = new THREE.Vector3();
        let low = Infinity, at = '';
        for (const t of dense(clipEntry(grip, name).duration)) {
          const s = play(t);
          for (const g of grains) {
            const y = w.copy(g.local).applyQuaternion(s[g.bone].q).add(s[g.bone].p).y - G / 2;
            if (y < low) { low = y; at = `t=${t.toFixed(3)} ${g.bone}`; }
          }
        }
        expect(low, `${style} ${name} ${at}`).toBeGreaterThanOrEqual(-0.01);
      }
    }
  });
  it('no held item enters the head, hips or thighs between the keys of any clip', () => {
    for (const grip of GRIPS)
      for (const name of clipNames(grip)) {
        if (clipEntry(grip, name).additive) continue; // a hit plays on top of another clip
        const play = player(grip, name), w = new THREE.Vector3();
        let worst = Infinity, at = '';
        for (const t of dense(clipEntry(grip, name).duration)) {
          const s = play(t), vols = bodyVols((b) => s[b].p, (b) => s[b].q);
          for (const f of heldHulls(grip, name))
            for (const h of f.hull) {
              w.set(...h).applyQuaternion(s[f.bone].q).add(s[f.bone].p);
              for (const v of vols) { const g = volGap(w, v); if (g < worst) { worst = g; at = `t=${t.toFixed(3)} ${f.bone}`; } }
            }
        }
        expect(worst, `${grip}:${name} ${at}`).toBeGreaterThanOrEqual(-0.002);
      }
  });
});
