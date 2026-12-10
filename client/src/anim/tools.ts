// Open world P2 (A4): the gathering tools besides the pickaxe — a felling axe (wood), a sickle (herbs), a fishing
// rod (fish) and a ladle (spring minerals) — voxel items at the character grain (2.2 cm) in the pickaxe's convention
// (pickaxe.ts): weaponR bone space, the main hand grips at the origin, the haft runs up +Y, the working end faces
// −Z (PICK_AXES). A gather clip whose pose sets `tool` holds one (solve.ts swaps in its slot and hull) while the
// weapon is stowed; SkinRig hangs its rigid mesh on the right hand like the pick.
import type * as THREE from 'three/webgpu';
import { VoxGrid } from '../voxcore';
import { arraysGeometry, meshVoxArrays } from '../voxlook';
import { G, type V3 } from './bones';

export type ToolId = 'axe' | 'sickle' | 'rod' | 'ladle';
export const TOOL_IDS: readonly ToolId[] = ['axe', 'sickle', 'rod', 'ladle'];

/** grain rows (y) and depth (z) each grid spans: [y0, y1, z0, z1, x0, x1] in grains, the grip at 0 */
const SPAN: Record<ToolId, [number, number, number, number, number, number]> = {
  axe: [-14, 32, -10, 4, -2, 1],
  sickle: [-3, 17, -13, 1, -1, 0],
  rod: [-8, 90, -2, 1, -1, 0],
  ladle: [-10, 33, -6, 1, -2, 2],
};

/** where the off hand holds the haft (m down from the main hand): the axe is two-handed (the rod: one hand) */
export const TOOL_OFF_AT: Partial<Record<ToolId, number>> = { axe: 0.22 };

const WOOD = [0x8a5a2e, 0x7b4f28, 0x936338];
const DARKWOOD = [0x5e3b1e, 0x6a4424];
const WRAP = 0x4a3020;
const IRON = [0x8d969e, 0x9aa3ab, 0x838c94];
const EDGE = 0xd2d9de;
const BAMBOO = [0xc8b46a, 0xb9a45c, 0xd2c078];
const NODE = 0x8e7a3c;
const BRASS = [0xb8923a, 0xc9a24a, 0xa8822e];

const hash = (a: number, b: number, c: number) => {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
};
const pick = (a: number[], x: number, y: number, z: number) => a[Math.floor(hash(x, y, z) * a.length)];

/** the tool as a grain grid and the bone-space corner of grain (0, 0, 0) */
export function toolGrid(id: ToolId): { grid: VoxGrid; origin: V3 } {
  const [y0, y1, z0, z1, x0, x1] = SPAN[id];
  const g = new VoxGrid(x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1);
  const set = (x: number, y: number, z: number, c: number) => {
    if (x < x0 || x > x1 || y < y0 || y > y1 || z < z0 || z > z1) return;
    g.set(x - x0, y - y0, z - z0, c);
  };
  if (id === 'axe') {
    // a long 2×2 haft, a wrap at each hand; a wedge head: the bit forward (−Z), the poll behind
    for (let y = -14; y <= 31; y++) for (const x of [-1, 0]) for (const z of [-1, 0]) {
      const wrap = Math.abs(y) <= 2 || Math.abs(y + 11) <= 2;
      set(x, y, z, wrap ? WRAP : pick(WOOD, x, y >> 1, z));
    }
    for (let k = -9; k <= 3; k++) {
      const a = Math.abs(k), fwd = k < 0;
      // the bit flares toward its edge; the eye is the haft's height plus a grain
      const half = fwd ? 2 + Math.max(0, a - 3) * 0.75 : 2;
      for (let y = Math.round(27 - half); y <= Math.round(27 + half); y++)
        for (const x of fwd && a > 3 ? [-1, 0] : [-2, -1, 0, 1]) set(x, y, k, fwd && a >= 8 ? EDGE : pick(IRON, x, y, k));
    }
  } else if (id === 'sickle') {
    // a short handle, a brass ferrule, a crescent blade curving forward and down
    for (let y = -3; y <= 7; y++) for (const z of [-1, 0]) set(0, y, z, y >= 6 ? BRASS[0] : pick(DARKWOOD, 0, y, z));
    for (let a = 0; a <= 180; a += 6) {
      const r = (a * Math.PI) / 180;
      const y = Math.round(10 + 6 * Math.sin(r)), z = Math.round(-6 + 6 * Math.cos(r));
      set(0, y, z, a > 120 ? EDGE : pick(IRON, 0, y, z));
      set(-1, y, z, pick(IRON, 1, y, z));
      if (a < 150) set(0, y - 1, z, pick(IRON, 0, y - 1, z));
    }
  } else if (id === 'rod') {
    // a bamboo rod with nodes, a cork grip and a little reel under the hands; the tip thin and dark
    for (let y = -8; y <= 90; y++) {
      const c = y <= 3 ? (Math.abs(y) <= 1 ? WRAP : 0xb89a6a) : y > 82 ? 0x3e3020 : y % 14 === 0 ? NODE : pick(BAMBOO, 0, y, 0);
      set(0, y, 0, c);
      if (y < 40) set(0, y, -1, c);
    }
    for (let y = -6; y <= -4; y++) for (const z of [-2, 1]) set(0, y, z, 0x6a6e72);
    set(-1, -5, 1, 0x6a6e72);
  } else {
    // a long wooden handle, a brass cup at its end opening forward (−Z)
    for (let y = -10; y <= 27; y++) set(0, y, 0, pick(WOOD, 0, y, 0));
    for (let y = 27; y <= 33; y++)
      for (let x = -2; x <= 2; x++)
        for (let z = -6; z <= 1; z++) {
          const wall = y === 27 || z === 1 || Math.abs(x) === 2 || y === 33;
          if (!wall || (Math.abs(x) === 2 && (y === 27 || y === 33))) continue;
          set(x, y, z, pick(BRASS, x, y, z));
        }
  }
  return { grid: g, origin: [x0 * G, y0 * G, z0 * G] };
}

const shapes = new Map<ToolId, { hull: V3[]; tip: V3 }>();
/** the extreme grain centres (the hull solve.ts keeps out of the body and the ground) and the working tip */
export function toolShape(id: ToolId): { hull: V3[]; tip: V3 } {
  const have = shapes.get(id);
  if (have) return have;
  const { grid: g, origin } = toolGrid(id);
  const dirs: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0, 1, 1], [0, 1, -1], [0, -1, 1], [0, -1, -1]];
  const best: { p: V3; d: number }[] = dirs.map(() => ({ p: [0, 0, 0], d: -Infinity }));
  let tip: V3 = [0, -Infinity, 0];
  for (let k = 0; k < g.sz; k++)
    for (let j = 0; j < g.sy; j++)
      for (let i = 0; i < g.sx; i++) {
        if (!g.get(i, j, k)) continue;
        const p: V3 = [origin[0] + (i + 0.5) * G, origin[1] + (j + 0.5) * G, origin[2] + (k + 0.5) * G];
        dirs.forEach((d, n) => {
          const v = p[0] * d[0] + p[1] * d[1] + p[2] * d[2];
          if (v > best[n].d) best[n] = { p, d: v };
        });
        if (p[1] > tip[1]) tip = p;
      }
  const s = { hull: best.map((b) => b.p), tip };
  shapes.set(id, s);
  return s;
}

const geos = new Map<ToolId, THREE.BufferGeometry>();
/** the tool's mesh (shared by every rig): flat normals for the body's lit material */
export function toolGeometry(id: ToolId): THREE.BufferGeometry {
  const have = geos.get(id);
  if (have) return have;
  const { grid, origin } = toolGrid(id);
  const geo = arraysGeometry(meshVoxArrays(grid, G, { origin, jitter: 0.05 }));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  geos.set(id, geo);
  return geo;
}
