// Skinned voxel bodies (spec 6.3): one geometry per style, team, dummy and fine/coarse, built from
// the same painted canvases as voxchars.ts. Every grain rides exactly one bone with weight 1, so a
// grain never bends or stretches; it moves rigidly with its bone. Each bone's grains are meshed on
// their own (faces inside one bone are culled), so the faces at a seam between two bones stay in the
// mesh and fill the gap when a joint bends. Geometries are cached and shared by every rig.
import * as THREE from 'three/webgpu';
import { type Canvas, CHAR_PAINT_GRAIN, type Paint, charModel, paint, STYLES, toRig } from '../voxchars';
import { VOX, VoxGrid, coarsen, mergeArrays, meshVoxArrays, type MeshArrays } from '../voxcore';
import { type IdleScheduler, type SummonPrewarm, browserIdle, prewarmIdle } from '../voxsummons';
import { type CanvasPart, boneOf, dummyBoneOf, majorityBone } from './assign';
import { Bone, type BoneDef, DUMMY_BONES, DUMMY_BONE_NAMES, type Grip, INFANTRY_BONES, type V3, gripOf } from './bones';

const G = CHAR_PAINT_GRAIN;

export interface SkinModel {
  /** position, color, normal, skinIndex (Uint16×4 = bone,0,0,0), skinWeight (Float32×4 = 1,0,0,0) */
  geometry: THREE.BufferGeometry;
  /** INFANTRY_BONES or DUMMY_BONES; skinIndex is a position in this list */
  bones: readonly BoneDef[];
  /** null for the dummy */
  grip: Grip | null;
  /** top of head/hat (m), = charModel(...).height */
  height: number;
  /** the model's grains (coarse grains for a coarse model) per bone name */
  grainsPerBone: Readonly<Record<string, number>>;
  /** painted grains that fell back to the row rules (must be 0) */
  unmarked: number;
  triangles: number;
  /** the glowing staff head (casters): unlit grains and the halo point, in weaponR bone space */
  glow?: { geo: THREE.BufferGeometry; at: V3; colour: string };
  /** flame base, in head bone space */
  burnAt: V3;
}

export interface RigSkeleton {
  root: THREE.Bone;
  bones: Readonly<Record<string, THREE.Bone>>;
  skeleton: THREE.Skeleton;
}

/** one painted canvas: which part it is (for the bone rules) and its meshing seed */
interface Part { part: CanvasPart; cv: Canvas; seed: number }

const parts = (p: Paint): Part[] => {
  const out: Part[] = [{ part: 'torso', cv: p.torso, seed: 1 }, { part: 'arm', cv: p.arm, seed: 2 }, { part: 'off', cv: p.off, seed: 3 }];
  if (p.staff) out.push({ part: 'staff', cv: p.staff.cv, seed: 4 });
  return out;
};

/**
 * Each fine grain's bone index (-1 = empty), in the canvas grid's cell layout (the layout of
 * Canvas.set: x1 − x, y − y0, z1 − z), and how many painted grains fell back to the row rules.
 */
function boneCells({ part, cv }: Part, dummy: boolean): { cells: Int16Array; unmarked: number } {
  const g = cv.g, cells = new Int16Array(g.data.length).fill(-1);
  let unmarked = 0;
  for (let gz = 0; gz < g.sz; gz++)
    for (let gy = 0; gy < g.sy; gy++)
      for (let gx = 0; gx < g.sx; gx++) {
        const i = gx + g.sx * (gy + g.sy * gz);
        if (!g.data[i]) continue;
        const x = cv.x1 - gx, y = gy + cv.y0, z = cv.z1 - gz, mark = cv.markAt(x, y, z);
        const a = dummy ? dummyBoneOf(part, x, y, mark) : boneOf(part, x, y, z, mark);
        cells[i] = dummy ? DUMMY_BONE_NAMES.indexOf(a.bone as (typeof DUMMY_BONE_NAMES)[number]) : Bone[a.bone as keyof typeof Bone];
        if (!a.marked) unmarked++;
      }
  return { cells, unmarked };
}

/** the coarse (2×2×2) cells' bones: the majority of each block's fine grains, same blocks as coarsen */
function coarseCells(g: VoxGrid, fine: Int16Array, out: VoxGrid): Int16Array {
  const cells = new Int16Array(out.data.length).fill(-1), block: number[] = [];
  for (let z = 0; z < out.sz; z++)
    for (let y = 0; y < out.sy; y++)
      for (let x = 0; x < out.sx; x++) {
        block.length = 0;
        for (let d = 0; d < 8; d++) {
          const fx = x * 2 + (d & 1), fy = y * 2 + ((d >> 1) & 1), fz = z * 2 + (d >> 2);
          if (fx >= g.sx || fy >= g.sy || fz >= g.sz) continue;
          const b = fine[fx + g.sx * (fy + g.sy * fz)];
          if (b >= 0) block.push(b);
        }
        if (block.length) cells[x + out.sx * (y + out.sy * z)] = majorityBone(block);
      }
  return cells;
}

/** `grid` split into one grid per bone (same size and layout), keyed by bone index */
function splitByBone(grid: VoxGrid, cells: Int16Array): Map<number, VoxGrid> {
  const out = new Map<number, VoxGrid>();
  for (let i = 0; i < grid.data.length; i++) {
    const b = cells[i];
    if (b < 0 || !grid.data[i]) continue;
    let g = out.get(b);
    if (!g) out.set(b, (g = new VoxGrid(grid.sx, grid.sy, grid.sz)));
    g.data[i] = grid.data[i];
  }
  return out;
}

const cache = new Map<string, SkinModel>();
const cachedGeometries = new WeakSet<THREE.BufferGeometry>();
const skinKey = (style: string | undefined, team: number, dummy: boolean, coarse: boolean) => `${style}:${team}:${dummy}:${coarse}`;

function build(style: string | undefined, team: number, dummy: boolean, coarse: boolean): SkinModel {
  if (VOX.charGrain !== CHAR_PAINT_GRAIN) throw new Error('skin: VOX.charGrain must equal CHAR_PAINT_GRAIN');
  const p = paint(style, team, dummy);
  const defs = dummy ? DUMMY_BONES : INFANTRY_BONES;
  const grain = coarse ? 2 * G : G;
  const meshes: MeshArrays[] = [], boneOfVertex: number[] = [];
  const counts = new Array<number>(defs.length).fill(0);
  let unmarked = 0;
  for (const pt of parts(p)) {
    const { cv, seed } = pt;
    const fine = boneCells(pt, dummy);
    unmarked += fine.unmarked;
    const grid = coarse ? coarsen(cv.g) : cv.g;
    const cells = coarse ? coarseCells(cv.g, fine.cells, grid) : fine.cells;
    const origin: V3 = [-(cv.x1 + 0.5) * G, cv.y0 * G, -(cv.z1 + 1) * G];
    for (const [b, g] of splitByBone(grid, cells)) {
      for (const c of g.data) if (c) counts[b]++;
      const a = meshVoxArrays(g, grain, { origin, seed, jitter: 0.05, columns: true, rows: true });
      meshes.push(a);
      for (let v = a.position.length / 3; v > 0; v--) boneOfVertex.push(b);
    }
  }
  const m = mergeArrays(meshes);
  const nv = m.position.length / 3;
  const si = new Uint16Array(nv * 4), sw = new Float32Array(nv * 4);
  for (let v = 0; v < nv; v++) {
    si[v * 4] = boneOfVertex[v];
    sw[v * 4] = 1;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(m.color, 3));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  geometry.setIndex(new THREE.BufferAttribute(m.index, 1));
  geometry.computeVertexNormals(); // faces share no vertices, so the normals stay flat
  geometry.computeBoundingSphere();
  cachedGeometries.add(geometry);

  // the top grain of the torso sets the height
  const height = charModel(style, team, dummy, false).height;
  const headRest = defs.find((d) => d.name === 'head')!.at;
  const grainsPerBone: Record<string, number> = {};
  counts.forEach((n, b) => n && (grainsPerBone[defs[b].name] = n));
  const model: SkinModel = {
    geometry,
    bones: defs,
    grip: dummy ? null : gripOf(style),
    height,
    grainsPerBone,
    unmarked,
    triangles: m.index.length / 3,
    burnAt: [0, height - headRest[1] + 0.04, 0],
  };
  const glow = p.staff?.glow;
  if (glow) {
    const weaponRRest = INFANTRY_BONES[Bone.weaponR].at;
    const at = toRig(glow.at);
    const geo = glow.cv.mesh(weaponRRest, coarse, 5, false);
    cachedGeometries.add(geo);
    model.glow = { geo, at: [at[0] - weaponRRest[0], at[1] - weaponRRest[1], at[2] - weaponRRest[2]], colour: glow.colour };
  }
  return model;
}

/**
 * The skinned model of one style and team (dummy: the training target), fine or coarse. Cached and shared.
 */
export function skinModel(style: string | undefined, team: number, dummy: boolean, coarse: boolean): SkinModel {
  const key = skinKey(style, team, dummy, coarse);
  let m = cache.get(key);
  if (!m) cache.set(key, (m = build(style, team, dummy, coarse)));
  return m;
}

/** Whether skinModel(style, team, dummy, coarse) is already built. */
export function skinModelCached(style: string | undefined, team: number, dummy: boolean, coarse: boolean): boolean {
  return cache.has(skinKey(style, team, dummy, coarse));
}

/** a geometry of a cached skin model (body or glow): shared, never disposed by a rig */
export function isCachedSkinGeometry(g: THREE.BufferGeometry): boolean {
  return cachedGeometries.has(g);
}

/** every skin grain (not the glow) as its bone index and model-space centre; not cached (tests) */
export function boneGrains(style: string | undefined, team: number, dummy: boolean): { bone: number; p: V3 }[] {
  const out: { bone: number; p: V3 }[] = [];
  for (const pt of parts(paint(style, team, dummy))) {
    const { cv } = pt, g = cv.g, { cells } = boneCells(pt, dummy);
    for (let gz = 0; gz < g.sz; gz++)
      for (let gy = 0; gy < g.sy; gy++)
        for (let gx = 0; gx < g.sx; gx++) {
          const b = cells[gx + g.sx * (gy + g.sy * gz)];
          if (b >= 0) out.push({ bone: b, p: toRig([cv.x1 - gx, gy + cv.y0 + 0.5, cv.z1 - gz + 0.5]) });
        }
  }
  return out;
}

/** A bone hierarchy at rest (local position = at − parent.at) and its skeleton (inverses = rest pose). */
export function makeSkeleton(defs: readonly BoneDef[]): RigSkeleton {
  const bones: Record<string, THREE.Bone> = {};
  const at = new Map(defs.map((d) => [d.name, d.at]));
  for (const d of defs) {
    const b = new THREE.Bone();
    b.name = d.name;
    const pa = d.parent ? at.get(d.parent)! : ([0, 0, 0] as V3);
    b.position.set(d.at[0] - pa[0], d.at[1] - pa[1], d.at[2] - pa[2]);
    if (d.parent) bones[d.parent].add(b);
    bones[d.name] = b;
  }
  const root = bones[defs[0].name];
  root.updateMatrixWorld(true);
  return { root, bones, skeleton: new THREE.Skeleton(defs.map((d) => bones[d.name])) };
}

/** the models prewarmSkinModels builds, fine before coarse */
const PREWARM: [string | undefined, number, boolean, boolean][] = [];
for (const coarse of [false, true])
  for (const team of [0, 1]) {
    for (const s of STYLES) PREWARM.push([s, team, false, coarse]);
    PREWARM.push([undefined, team, true, coarse]);
  }

/**
 * Builds every style's and the dummy's skinned model (× team 0/1, fine then coarse) ahead of its
 * first appearance, one model per idle callback, the way prewarmSummonModels does.
 */
export function prewarmSkinModels(idle: IdleScheduler = browserIdle, onDone?: () => void): SummonPrewarm {
  return prewarmIdle(PREWARM, (k) => skinModelCached(...k), (k) => void skinModel(...k), idle, onDone);
}
