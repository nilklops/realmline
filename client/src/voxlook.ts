import * as THREE from 'three/webgpu';
import { type MeshArrays, type MeshVoxOpts, VOX, VoxGrid, meshVoxArrays } from './voxcore';

export { VOX, VoxGrid, coarsen, meshVoxArrays, mergeArrays, type MeshArrays, type MeshVoxOpts } from './voxcore';

/** three.js geometry over mesh arrays (the arrays are used as they are, not copied) */
export function arraysGeometry(a: MeshArrays): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(a.color, 3));
  geo.setIndex(new THREE.BufferAttribute(a.index, 1));
  return geo;
}

/**
 * Face-culled mesh of a grid. Vertex colours carry per-grain jitter (deterministic from seed)
 * and a flat per-face shade. `origin` is the corner of grain (0,0,0) in metres.
 * `columns`: vertical runs of one colour share one side quad (jitter from the run's lowest grain)
 * and downward faces at y = 0 are left out; far fewer triangles for thin upright shapes.
 * `noBottom`: no downward faces at all (for things nobody sees from below).
 * `rows`: upward faces of one colour run along x share one quad (jitter from the run's first grain);
 * for wide flat tops (roofs, wall walks) that would otherwise cost a quad per grain.
 */
export function meshVox(g: VoxGrid, grain: number, opts: MeshVoxOpts = {}): THREE.BufferGeometry {
  return arraysGeometry(meshVoxArrays(g, grain, opts));
}

/** Height of the centre of the step-wide column containing (x,z), rounded to `step`. */
export function columnTop(
  heightAt: (x: number, z: number) => number,
  x: number,
  z: number,
  step: number = VOX.terrainStep,
): number {
  const cx = (Math.floor(x / step) + 0.5) * step;
  const cz = (Math.floor(z / step) + 0.5) * step;
  return Math.round(heightAt(cx, cz) / step) * step;
}

/** Prop/building top if it rises above the ground, else the stepped terrain column top. */
export function visualSurfaceAt(
  hf: { heightAt(x: number, z: number): number; surfaceAt(x: number, z: number, below?: number): number },
  x: number,
  z: number,
  below?: number,
): number {
  const s = hf.surfaceAt(x, z, below);
  return s > hf.heightAt(x, z) ? s : columnTop((px, pz) => hf.heightAt(px, pz), x, z);
}

/** Visual-vs-sim ground gap, faded out over VOX.footAirM above the sim ground. */
export function footOffset(visualGround: number, simGround: number, y: number): number {
  const air = Math.max(0, y - simGround);
  const k = Math.min(1, Math.max(0, 1 - air / VOX.footAirM));
  return (visualGround - simGround) * k;
}
