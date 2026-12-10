import * as THREE from 'three/webgpu';
import { attribute, positionGeometry, positionLocal } from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { grassSwayNode, treeSwayNode, treeSwayOffset } from './sway';

type N = { getChildren(): Iterable<N>; isNode?: boolean };

/** every node reachable from n (n included) */
function reach(n: N, seen = new Set<N>()): Set<N> {
  if (!n || seen.has(n)) return seen;
  seen.add(n);
  for (const c of n.getChildren()) reach(c, seen);
  return seen;
}

/** the operator node's second input: positionLocal.add(offset) → offset */
function offsetOf(n: unknown): N {
  const op = n as { aNode: N; bNode: N };
  expect(op.aNode).toBe(positionLocal);
  return op.bNode;
}

describe('the wind on instanced models (trees spinning in a circle)', () => {
  it('a placed tree: the base point is time-invariant, the top sways, the yaw is static', () => {
    // three applies the instance matrix first (positionLocal is placed); the sway adds an offset by the
    // model-space height. The trunk base (model y 0) of a tree 140 m up the land must never move.
    const m = new THREE.Matrix4().compose(new THREE.Vector3(2400, 140, 1800), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2), new THREE.Vector3(1.2, 1.2, 1.2));
    const base = new THREE.Vector3(0, 0, 0).applyMatrix4(m);
    const top = new THREE.Vector3(0, 9, 0).applyMatrix4(m);
    let topMove = 0;
    for (let t = 0; t < 60; t += 0.37) {
      const o = treeSwayOffset(0, t, 1.3);
      expect(base.clone().add(new THREE.Vector3(...o)).distanceTo(base)).toBe(0);
      const ot = treeSwayOffset(9, t, 1.3);
      topMove = Math.max(topMove, Math.hypot(ot[0], ot[2]));
      // the sway is small against the tree's height (the old bug moved trees by tens of metres)
      expect(Math.hypot(ot[0], ot[2])).toBeLessThan(0.25);
    }
    expect(topMove).toBeGreaterThan(0.05);
    // the instance matrix holds no time: composing it twice gives the same base
    expect(new THREE.Vector3().applyMatrix4(m).equals(base)).toBe(true);
    expect(top.y).toBeGreaterThan(base.y);
  });

  it('the bend reads the model-space height (positionGeometry), never the placed position', () => {
    for (const node of [treeSwayNode(attribute('aPhase', 'float')), grassSwayNode(attribute('aPhase', 'float'))]) {
      const off = reach(offsetOf(node));
      expect(off.has(positionGeometry as unknown as N)).toBe(true);
      expect(off.has(positionLocal as unknown as N)).toBe(false);
    }
  });
});
