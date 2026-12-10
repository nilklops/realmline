// Crystal nodes in the world (Task 39): a voxel crystal cluster at every
// map crystal node (2.2 cm grains, cyan and violet shards on a stone
// footing) with glowing unlit tips and an additive halo like the staff orbs,
// readable from 30+ m. The cluster shrinks as the node's reserve runs down
// (nodes{left}) and turns to grey stone when it is empty. Near a node a
// dashed ring of glowing cubes on the ground marks mining_range_m.
//
// Draws: per node in view, the body LOD + the glow LOD + the halo (3; an
// empty node 1); the range ring is one instanced draw shown only near a node.
import * as THREE from 'three/webgpu';
import { haloTexture } from './actors';
import { VOX, VoxGrid, arraysGeometry, coarsen, meshVoxArrays } from './voxlook';

export interface NodeProp {
  id: string;
  x: number;
  /** ground height at the node point (the server's node Y) */
  y: number;
  z: number;
  /** the map's starting reserve */
  reserve: number;
}

/** Node props from the map's crystal list, on the ground (the server measures range from this point). */
export function nodePlacements(crystals: { id: string; x_m: number; z_m: number; reserve: number }[], heightAt: (x: number, z: number) => number): NodeProp[] {
  return crystals.map((c) => ({ id: c.id, x: c.x_m, y: heightAt(c.x_m, c.z_m), z: c.z_m, reserve: c.reserve }));
}

/** the node's reserve: the last nodes{left} value, else the map reserve */
export const nodeLeftOf = (n: NodeProp, left: Record<string, number>): number => left[n.id] ?? n.reserve;

/**
 * The node a miner at `pos` would use, as the server picks it (the nearest within `range`, 3D
 * from the node's ground point): 'live', 'dry' (reserve 0) or null (none in range).
 */
export function nodeHere(nodes: NodeProp[], left: Record<string, number>, pos: readonly number[], range: number): { node: NodeProp; state: 'live' | 'dry' } | null {
  let best: NodeProp | null = null;
  let bd = range * range;
  for (const n of nodes) {
    const d = (pos[0] - n.x) ** 2 + (pos[1] - n.y) ** 2 + (pos[2] - n.z) ** 2;
    if (d <= bd) {
      bd = d;
      best = n;
    }
  }
  return best ? { node: best, state: nodeLeftOf(best, left) > 0 ? 'live' : 'dry' } : null;
}

/**
 * The node a body is mining, as far as the client can tell (Task 39 addition): the server mines a player
 * that holds crouch on the ground (crouch keeps the body from walking) at a live node in range, so the
 * sample's crouch and ground flags (bits 0 and 1) plus nodeHere decide it, for the own body and remotes
 * alike. null: not mining (no flags, no node in range, or the node is dry).
 */
export function minerNode(flags: number, nodes: NodeProp[], left: Record<string, number>, pos: readonly number[], range: number): NodeProp | null {
  if ((flags & 3) !== 3) return null;
  const h = nodeHere(nodes, left, pos, range);
  return h?.state === 'live' ? h.node : null;
}

/** the cluster's size for a reserve: full at the start, shrinking to 60 % near empty; an empty node keeps a stump */
export function clusterScale(left: number, reserve: number): number {
  if (left <= 0) return 0.6;
  return 0.6 + 0.4 * Math.min(1, left / Math.max(1, reserve));
}

// ------------------------------------------------------------------ the cluster

/** cluster dimensions (m): footprint half-width and height of the grid */
export const CLUSTER = { half: 1.4, height: 3.0, below: 0.35 } as const;
const GRAIN = VOX.charGrain;

interface Shard {
  /** base point (m, cluster space, y up from the ground) */
  bx: number;
  bz: number;
  by: number;
  /** tilt from vertical and its heading (rad) */
  tilt: number;
  head: number;
  len: number;
  rad: number;
  violet: boolean;
}

// our own arrangement: a tall central spire, a ring of leaning shards, small ones at the foot
const SHARDS: Shard[] = [
  { bx: 0.0, bz: 0.0, by: -0.1, tilt: 0.05, head: 0.4, len: 3.08, rad: 0.378, violet: false },
  { bx: 0.392, bz: 0.168, by: -0.1, tilt: 0.38, head: 0.3, len: 2.03, rad: 0.28, violet: true },
  { bx: -0.364, bz: 0.252, by: -0.1, tilt: 0.42, head: 2.6, len: 2.17, rad: 0.294, violet: false },
  { bx: -0.07, bz: -0.42, by: -0.1, tilt: 0.45, head: 4.6, len: 1.82, rad: 0.266, violet: true },
  { bx: 0.308, bz: -0.336, by: -0.1, tilt: 0.6, head: 5.6, len: 1.33, rad: 0.21, violet: false },
  { bx: -0.532, bz: -0.168, by: -0.05, tilt: 0.75, head: 3.4, len: 1.12, rad: 0.182, violet: true },
  { bx: 0.63, bz: 0.448, by: -0.05, tilt: 0.85, head: 0.8, len: 0.868, rad: 0.154, violet: false },
  { bx: -0.168, bz: 0.672, by: -0.05, tilt: 0.8, head: 1.7, len: 0.924, rad: 0.154, violet: true },
];

// colour bands bottom -> top (sRGB); the last band is the glowing tip
const CYAN = [0x1f5f8a, 0x2a86b4, 0x3cb2d8, 0x62d6ef, 0x9aeefc];
const VIOLET = [0x3e2a78, 0x5a3c9e, 0x7a58c4, 0x9c7ee0, 0xc8b4ff];
const TIP_CYAN = 0xd8fdff;
const TIP_VIOLET = 0xeadcff;
const EDGE_DARK = 0.72;
const STONE = [0x7d776e, 0x6f6960, 0x8a837a, 0x645f57];
const SPENT = [0x7a7f86, 0x6c7178, 0x868b92, 0x5f646a];

const mul = (rgb: number, k: number): number => {
  const c = (s: number) => Math.min(255, Math.round(((rgb >> s) & 255) * k));
  return Math.max(1, (c(16) << 16) | (c(8) << 8) | c(0));
};

function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

export interface ClusterGrids {
  /** lit shards and the stone footing */
  body: VoxGrid;
  /** the glowing tips (unlit, drawn bright) */
  glow: VoxGrid;
  /** the same body in grey (an empty node), tips included as stone */
  spent: VoxGrid;
  /** corner of grain (0,0,0) relative to the node point (m) */
  origin: [number, number, number];
}

/**
 * The cluster as grain grids at `grain` m. Shards are hexagon-ish prisms (a rounded square in
 * grains) that taper to a point over their top 30 %; their faces are darker at the rim so the
 * facets read; the top 22 % of each shard is the glowing tip.
 */
export function crystalCluster(grain: number = GRAIN): ClusterGrids {
  const sx = Math.ceil((2 * CLUSTER.half) / grain), sy = Math.ceil((CLUSTER.height + CLUSTER.below) / grain);
  const body = new VoxGrid(sx, sy, sx), glow = new VoxGrid(sx, sy, sx), spent = new VoxGrid(sx, sy, sx);
  const origin: [number, number, number] = [-CLUSTER.half, -CLUSTER.below, -CLUSTER.half];
  const shards = SHARDS.map((s) => {
    const dx = Math.sin(s.tilt) * Math.cos(s.head), dy = Math.cos(s.tilt), dz = Math.sin(s.tilt) * Math.sin(s.head);
    const tx = s.bx + dx * s.len, ty = s.by + dy * s.len, tz = s.bz + dz * s.len, m = s.rad * 1.3;
    // the shard's bounding box: a cheap reject before the distance work
    const box = [Math.min(s.bx, tx) - m, Math.max(s.bx, tx) + m, Math.min(s.by, ty) - m, Math.max(s.by, ty) + m, Math.min(s.bz, tz) - m, Math.max(s.bz, tz) + m];
    return { ...s, dx, dy, dz, box };
  });
  for (let z = 0; z < sx; z++)
    for (let y = 0; y < sy; y++)
      for (let x = 0; x < sx; x++) {
        const px = origin[0] + (x + 0.5) * grain, py = origin[1] + (y + 0.5) * grain, pz = origin[2] + (z + 0.5) * grain;
        let hit = 0, tip = false, spentRgb = 0;
        for (const s of shards) {
          const b = s.box;
          if (px < b[0] || px > b[1] || py < b[2] || py > b[3] || pz < b[4] || pz > b[5]) continue;
          const rx = px - s.bx, ry = py - s.by, rz = pz - s.bz;
          const along = rx * s.dx + ry * s.dy + rz * s.dz;
          if (along < 0 || along > s.len) continue;
          const qx = rx - along * s.dx, qy = ry - along * s.dy, qz = rz - along * s.dz;
          // a rounded-square cross-section in the plane across the shard axis
          const r = Math.hypot(qx, qy, qz);
          const ax = Math.abs(qx) + Math.abs(qz) * 0.6;
          const prof = Math.max(r, ax * 0.82);
          const taper = Math.min(1, (s.len - along) / (0.3 * s.len));
          const rad = s.rad * taper;
          if (prof > rad) continue;
          const u = along / s.len;
          const ramp = s.violet ? VIOLET : CYAN;
          const rim = prof > rad - 1.6 * grain;
          if (u > 0.78) {
            tip = true;
            hit = s.violet ? TIP_VIOLET : TIP_CYAN;
          } else {
            const band = ramp[Math.min(ramp.length - 1, Math.floor((u / 0.78) * ramp.length))];
            hit = rim ? mul(band, EDGE_DARK) : band;
            tip = false;
          }
          spentRgb = SPENT[Math.floor(hash(x >> 2, y >> 2, z >> 2) * SPENT.length)];
          break;
        }
        if (!hit) {
          // the stone footing: a low lumpy mound under the shards, reaching below the ground for slopes
          const d = Math.hypot(px, pz);
          const top = 0.2 - d * 0.2 + (hash(x >> 2, 7, z >> 2) - 0.5) * 0.08;
          if (d < 1.1 && py < top) {
            const st = STONE[Math.floor(hash(x >> 1, y >> 1, z >> 1) * STONE.length)];
            body.set(x, y, z, st);
            spent.set(x, y, z, st);
          }
          continue;
        }
        if (tip) glow.set(x, y, z, hit);
        else body.set(x, y, z, hit);
        spent.set(x, y, z, spentRgb);
      }
  return { body, glow, spent, origin };
}

// ------------------------------------------------------------------ three.js

const RING = { segments: 72, len: 0.32, width: 0.1, height: 0.05, lift: 0.1, showWithinM: 9 } as const;
const HALO = { size: 3.8, y: 2.1, opacity: 0.55, pulse: 0.15, periodS: 2.4, colour: '#8fe6ff' } as const;

interface Lods {
  fine: THREE.BufferGeometry;
  coarse: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
}

function lods(g: VoxGrid, origin: [number, number, number], jitter: number): Lods {
  const c = coarsen(g);
  return {
    fine: arraysGeometry(meshVoxArrays(g, GRAIN, { origin, jitter, columns: true })),
    coarse: arraysGeometry(meshVoxArrays(c, GRAIN * 2, { origin, jitter, columns: true })),
    far: arraysGeometry(meshVoxArrays(coarsen(c), GRAIN * 4, { origin, jitter, columns: true })),
  };
}

function lodOf(l: Lods, mat: THREE.Material, name: string): THREE.LOD {
  const lod = new THREE.LOD();
  lod.name = name;
  lod.addLevel(new THREE.Mesh(l.fine, mat), 0);
  lod.addLevel(new THREE.Mesh(l.coarse, mat), VOX.charCoarseM);
  lod.addLevel(new THREE.Mesh(l.far, mat), VOX.propCoarseM);
  return lod;
}

const setLodGeo = (lod: THREE.LOD, l: Lods) => {
  const g = [l.fine, l.coarse, l.far];
  lod.levels.forEach((lv, i) => ((lv.object as THREE.Mesh).geometry = g[i]));
};

interface NodeView {
  n: NodeProp;
  group: THREE.Group;
  body: THREE.LOD;
  glow: THREE.LOD;
  halo: THREE.Sprite;
  left: number;
  spent: boolean;
  phase: number;
}

/** The crystal node props, their depletion and the mining range ring. */
export class CrystalNodes {
  readonly group = new THREE.Group();
  readonly ring: THREE.InstancedMesh;
  readonly views: NodeView[] = [];
  private readonly geo: { body: Lods; glow: Lods; spent: Lods | null };
  private readonly grids: ClusterGrids;
  private readonly mats: THREE.Material[] = [];
  private ringAt: NodeView | null = null;

  constructor(nodes: NodeProp[], private readonly heightAt: (x: number, z: number) => number, private readonly range: number) {
    this.group.name = 'crystal-nodes';
    this.grids = crystalCluster();
    this.geo = { body: lods(this.grids.body, this.grids.origin, 0.05), glow: lods(this.grids.glow, this.grids.origin, 0.03), spent: null };
    const bodyMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    const glowMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    glowMat.color.setScalar(1.6); // brighter than lit grains: the tips glow
    const haloMat = new THREE.SpriteMaterial({ map: haloTexture(), color: HALO.colour, transparent: true, opacity: HALO.opacity, blending: THREE.AdditiveBlending, depthWrite: false });
    this.mats.push(bodyMat, glowMat, haloMat);
    for (const n of nodes) {
      const group = new THREE.Group();
      group.name = `crystal-${n.id}`;
      group.position.set(n.x, n.y, n.z);
      // each node turned its own way, so the clusters do not look stamped
      const inner = new THREE.Group();
      inner.rotation.y = hash(n.x * 10, n.z * 10, 3) * Math.PI * 2;
      const body = lodOf(this.geo.body, bodyMat, 'body');
      const glow = lodOf(this.geo.glow, glowMat, 'glow');
      inner.add(body, glow);
      const halo = new THREE.Sprite(haloMat.clone());
      this.mats.push(halo.material);
      halo.position.set(0, HALO.y, 0);
      halo.scale.setScalar(HALO.size);
      group.add(inner, halo);
      this.group.add(group);
      this.views.push({ n, group, body, glow, halo, left: n.reserve, spent: false, phase: hash(n.x, n.z, 11) * Math.PI * 2 });
    }
    // the range ring: short glowing cubes laid around mining_range_m, following the ground
    const ringMat = new THREE.MeshBasicMaterial({ color: '#7fe9ff', transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.mats.push(ringMat);
    this.ring = new THREE.InstancedMesh(new THREE.BoxGeometry(RING.len, RING.height, RING.width), ringMat, RING.segments);
    this.ring.name = 'crystal-range-ring';
    this.ring.visible = false;
    this.ring.frustumCulled = false;
    this.group.add(this.ring);
  }

  /** applies node reserves (nodes{left}; missing = map reserve): size and the empty look */
  setLeft(left: Record<string, number>): void {
    for (const v of this.views) {
      const l = nodeLeftOf(v.n, left);
      if (l === v.left && v.group.userData.applied) continue;
      v.group.userData.applied = true;
      v.left = l;
      v.group.scale.setScalar(clusterScale(l, v.n.reserve));
      const spent = l <= 0;
      if (spent === v.spent) continue;
      v.spent = spent;
      if (spent && !this.geo.spent) this.geo.spent = lods(this.grids.spent, this.grids.origin, 0.08);
      setLodGeo(v.body, spent ? this.geo.spent! : this.geo.body);
      v.glow.visible = v.halo.visible = !spent;
    }
  }

  /** per frame: the halo pulse and the range ring around the node nearest `self` (within showWithinM of its edge) */
  update(timeS: number, self: readonly number[]): void {
    let near: NodeView | null = null;
    let bd = Infinity;
    for (const v of this.views) {
      const m = v.halo.material as THREE.SpriteMaterial;
      m.opacity = HALO.opacity + HALO.pulse * Math.sin((timeS * Math.PI * 2) / HALO.periodS + v.phase);
      const d = Math.hypot(self[0] - v.n.x, self[2] - v.n.z);
      if (d < bd) {
        bd = d;
        near = v;
      }
    }
    const show = near !== null && bd <= this.range + RING.showWithinM;
    this.ring.visible = show;
    if (!show || !near) return;
    if (near !== this.ringAt) this.layRing(near);
    const inside = bd <= this.range;
    const mat = this.ring.material as THREE.MeshBasicMaterial;
    // brighter once inside; a slow breathing so the ring reads as live
    mat.opacity = (inside ? 0.85 : 0.45) * (0.85 + 0.15 * Math.sin(timeS * 3)) * (near.spent ? 0.4 : 1);
    mat.color.set(near.spent ? '#9aa1a8' : '#7fe9ff');
  }

  private layRing(v: NodeView): void {
    this.ringAt = v;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const r = this.range;
    for (let i = 0; i < RING.segments; i++) {
      const a = (i / RING.segments) * Math.PI * 2;
      const x = v.n.x + Math.cos(a) * r, z = v.n.z + Math.sin(a) * r;
      p.set(x, this.heightAt(x, z) + RING.lift, z);
      q.setFromAxisAngle(up, -a + Math.PI / 2); // the cube's length along the circle
      m.compose(p, q, s);
      this.ring.setMatrixAt(i, m);
    }
    this.ring.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    const geos = new Set<THREE.BufferGeometry>();
    for (const l of [this.geo.body, this.geo.glow, this.geo.spent]) if (l) geos.add(l.fine).add(l.coarse).add(l.far);
    for (const g of geos) g.dispose();
    this.ring.geometry.dispose();
    this.ring.dispose();
    for (const m of this.mats) m.dispose();
    this.group.removeFromParent();
  }
}
