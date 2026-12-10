// The wind on instanced voxel models (trees, bushes, grass).
//
// three's NodeMaterial.setupPosition applies an InstancedMesh's instance matrix to positionLocal BEFORE it
// runs material.positionNode, so inside positionNode `positionLocal` is the already placed position: its y
// is the world height (the terrain's elevation plus the model), not the height above the model's foot. A
// bend computed from it moved every instance — trunk base included — in a circle as wide as the terrain is
// high (the user's 「木がくるくる回転している位置も円形に動く」 in the open world, where the land is 20–300 m
// up). The height above the foot is read from the raw geometry (positionGeometry: model space, before the
// instance matrix), so the foot (y ≤ 0) never moves and only the upper part bends, by its own height.
import type { Node } from 'three/webgpu';
import { cos, float, positionGeometry, positionLocal, sin, time, vec3 } from 'three/tsl';

/** the bend (m) of a point h m above a tree's foot: grows with the square of the height */
export const TREE_BEND_K = 0.0022;

/** the wind's two gust terms (x, z) at time t for an instance phase ph (mirrors treeSwayNode) */
export function treeWind(t: number, ph: number): [number, number] {
  const w = Math.sin(t * 1.1 + ph) * 0.8 + Math.sin(t * 2.3 + ph * 1.7) * 0.25;
  return [w, Math.cos(t * 0.9 + ph * 1.3) * 0.6];
}

/** the offset (world axes, m) a tree's point h m above its foot sways by (CPU mirror of treeSwayNode) */
export function treeSwayOffset(h: number, t: number, ph: number): [number, number, number] {
  const hh = Math.max(0, h);
  const bend = hh * hh * TREE_BEND_K;
  const [wx, wz] = treeWind(t, ph);
  return [wx * bend, 0, wz * bend];
}

/** the model-space height above the foot (never the placed position's height: see the header) */
export const modelHeight = () => positionGeometry.y.max(0);

/** a tree's positionNode: the placed position plus the sway of its model-space height (phase per instance) */
export function treeSwayNode(ph: Node<'float'>) {
  const h = modelHeight();
  const bend = h.mul(h).mul(TREE_BEND_K);
  const w = sin(time.mul(1.1).add(ph)).mul(0.8).add(sin(time.mul(2.3).add(ph.mul(1.7))).mul(0.25));
  return positionLocal.add(vec3(w.mul(bend), float(0), cos(time.mul(0.9).add(ph.mul(1.3))).mul(bend).mul(0.6)));
}

/** grass blades: the bend grows with the blade's own height (k per m), the foot stays */
export function grassSwayNode(ph: Node<'float'>, kPerM = 0.22) {
  const k = modelHeight().mul(kPerM);
  return positionLocal.add(vec3(sin(time.mul(1.9).add(ph)).mul(k), float(0), cos(time.mul(1.4).add(ph.mul(1.3))).mul(k).mul(0.5)));
}
