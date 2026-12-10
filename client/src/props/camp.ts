// (world loop round 4) the war camps' lines: a ridge tent and a cookfire, drawn in the town's voxel style (12.5 cm
// grains) from the prop's box like the other town kinds (props.ts townModel: kinds 'tent', 'cookfire').
//   tent      an A-frame of off-white canvas over a ridge pole, the door flap on the face side, a band of the
//             camp's colour along the eaves (look: sorei azure, hoshimi violet, else crimson), poles and pegs
//   cookfire  a ring of stones, crossed logs and embers, a tripod over it with an iron pot
// Colours are literals: no top-level reads of props.ts bindings (the props.ts ↔ camp.ts import cycle).
import type { Heightfield, Prop } from '../terrain';
import { type Face, type TownModel, frame, front, hash } from './props';

const CANVAS = [0xe8e0c8, 0xddd3b8, 0xd3c8aa];
const CANVAS_SHADE = 0xb9ae92;
const FLAP_IN = 0x4a3f31;
const POLE = 0x4e3523;
const ROPE = 0xcbb98f;
const BAND: Record<string, number> = { sorei: 0x3d6fae, hoshimi: 0x5a4a8a };
const CRIMSON = 0xa8392a;
const STONES = [0x8f897e, 0x7c776d, 0xa29b8f];
const LOG = [0x5a4130, 0x6b4c35];
const EMBERS = [0xff7a1f, 0xffb43a, 0xff5214];
const FLAME = [0xffd36a, 0xffa22e];
const IRON = 0x3f3d3c;

/** a ridge tent: the ridge runs front to back (the door on the face side) */
export function tent(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const m = frame(p, hf, 6, 3);
  const f = front(m, face);
  const { y0, y1 } = m;
  const L = f.L, T = f.T, H = y1 - y0;
  const c = (L - 1) / 2;
  const band = BAND[p.look ?? ''] ?? CRIMSON;
  // the roof line over u: from the ground at the sides to the ridge
  const roofAt = (u: number) => y0 + Math.round((H - 2) * (1 - Math.abs(u - c) / (c + 0.5)));
  for (let u = 0; u < L; u++) {
    const yr = roofAt(u);
    for (let v = 0; v < T; v++) {
      const end = v === 0 || v === T - 1;
      for (let y = y0; y <= yr; y++) {
        const skin = y >= yr - 1 || Math.abs(u - c) >= c - 0.5;
        if (!end && !skin) continue;
        let col = CANVAS[Math.floor(hash(idx * 31 + u * 7 + v, y) * 3)];
        if (!end && (y === y0 + 2 || y === y0 + 3)) col = band; // the band along the eaves
        if (!end && (v - 1) % 8 === 7) col = CANVAS_SHADE; // the seams
        if (end && v === 0 && Math.abs(u - c) < 3.5 && y < y0 + Math.round(H * 0.6)) col = Math.abs(u - c) < 1 ? FLAP_IN : CANVAS_SHADE;
        f.set(u, y, v, col);
      }
    }
  }
  // the ridge: a pole along it standing out at both ends, the uprights, the pennant on the front pole
  const cu = Math.round(c);
  for (let v = -1; v <= T; v++) f.set(cu, y1 - 1, v, POLE);
  for (const v of [-1, T]) for (let y = y0; y < y1 + 2; y++) f.set(cu, y, v, POLE);
  for (let k = 0; k < 4; k++) for (let y = y1 - k; y < y1 + 1; y++) f.set(cu + 1 + k, y + 1, -1, band);
  // guy ropes to pegs before and behind
  for (const [v0, dv] of [[-1, -1], [T, 1]] as const)
    for (let k = 1; k <= 4; k++) f.set(cu, y1 - 1 - Math.round(k * (H - 2) / 4), v0 + dv * k, k === 4 ? POLE : ROPE);
  return m;
}

/** a cookfire: stones, logs, embers and low flames; a tripod with an iron pot over it */
export function cookfire(p: Prop, hf: Heightfield, idx: number): TownModel {
  const m = frame(p, hf, 1, 2);
  const { grid, x0, x1, z0, z1, y0, y1 } = m;
  const cx = (x0 + x1 - 1) / 2, cz = (z0 + z1 - 1) / 2;
  const R = Math.min(x1 - x0, z1 - z0) / 2 - 0.5;
  for (let z = z0; z < z1; z++)
    for (let x = x0; x < x1; x++) {
      const d = Math.hypot(x - cx, z - cz);
      if (d > R) continue;
      if (d > R - 1.6) {
        // the stone ring, two courses, some stones higher
        const top = y0 + (hash(x * 3 + idx, z) < 0.35 ? 2 : 1);
        for (let y = y0 - 1; y <= top; y++) grid.set(x, y, z, STONES[Math.floor(hash(x + idx, z * 7 + y) * 3)]);
      } else {
        grid.set(x, y0 - 1, z, 0x2b2420);
        if (d < R - 2.2) grid.set(x, y0, z, EMBERS[Math.floor(hash(x, z + idx) * 3)]);
      }
    }
  // crossed logs over the embers
  for (let k = -3; k <= 3; k++) {
    grid.set(Math.round(cx + k), y0 + 1, Math.round(cz), LOG[k & 1]);
    grid.set(Math.round(cx), y0 + 1, Math.round(cz + k), LOG[(k + 1) & 1]);
  }
  // flames: a few tongues
  for (let k = 0; k < 7; k++) {
    const x = Math.round(cx + (hash(k, idx) - 0.5) * 4), z = Math.round(cz + (hash(idx, k) - 0.5) * 4);
    const h = 1 + Math.floor(hash(k * 5, idx + 3) * 3);
    for (let y = y0 + 2; y < y0 + 2 + h; y++) grid.set(x, y, z, y === y0 + 2 ? EMBERS[0] : FLAME[k & 1]);
  }
  // the tripod: three poles from the ring to the apex, the pot on a chain
  const apex: [number, number, number] = [cx, y1 - 1, cz];
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.4;
    const bx = cx + Math.cos(a) * (R - 0.5), bz = cz + Math.sin(a) * (R - 0.5);
    const n = y1 - y0;
    for (let t = 0; t <= n; t++) {
      const s = t / n;
      grid.set(Math.round(bx + (apex[0] - bx) * s), y0 + t, Math.round(bz + (apex[2] - bz) * s), POLE);
    }
  }
  const px = Math.round(cx), pz = Math.round(cz);
  for (let y = y0 + 7; y < y1 - 1; y++) grid.set(px, y, pz, IRON);
  for (let y = y0 + 4; y < y0 + 7; y++)
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (y > y0 + 4 || (dx === 0 && dz === 0)) grid.set(px + dx, y, pz + dz, IRON);
  return m;
}
