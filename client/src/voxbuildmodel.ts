// Buildings as 4.4 cm voxel models (design §5.5), free of three.js: this runs in the
// voxbuildings worker (voxbuildings.worker.ts) as well as on the main thread (tests).
// A model's grid covers the collision box exactly
// (x/z centred on the box, y from the box bottom); roofs, merlons and the guard tower's corner
// turrets rise above it. Stone is laid in courses of offset blocks; a site under construction is
// the stone built up to its progress inside a timber scaffold (corner poles, ledgers, braces)
// that shows the full height. Team colour: roofs, a band near the top, the flag. The cage's neutral
// pillars (Task 8) are ice columns with ember veins that crack as they lose HP.
import { TEAM_COLOUR } from './hud/war';
import { CAGE } from './crafting';
import { TUNING } from './master';
import { type MeshArrays, VOX, VoxGrid, coarsen, meshVoxArrays, mergeArrays } from './voxcore';

/** base stone (or timber) colour per kind */
export const TYPE_COLOUR: Record<string, number> = {
  territory_tower: 0xb9ad94,
  frontier_tower: 0xa89c80,
  guard_tower: 0x8d8a84,
  wall: 0x9a9286,
  scaffold: 0xa0714a,
  siege_foundry: 0x958a78,
  spirit_gate: 0x34303e,
};
const DEFAULT_STONE = 0x9a9286;

const WOOD = [0x9a6e44, 0x8a5e38, 0xa77a4c, 0x7c5432];
const BEAM = 0x5e4028;
const POLE = 0x6e4a2e;
const SLIT = 0x2b2723;
const DOOR = 0x4a3322;
const FLAG_POLE = 0xe9e2cf;

const COURSE = 8; // grains per stone course (35 cm)
const STONE_LEN = 14; // grains per block along a face (62 cm)
const FLAG_POLE_M = 2.4;

const TOWERS = new Set(['territory_tower', 'frontier_tower', 'guard_tower']);
/** the kinds with a shape of their own (not a block filling the box) */
const SHAPED = new Set(['siege_foundry', 'spirit_gate']);
/** the colours of the timber scaffold round a site */
export const SCAFFOLD_RGB: ReadonlySet<number> = new Set([POLE, BEAM, ...WOOD]);

function hash(a: number, b: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** colour scaled by k per channel, never 0 (0 is an empty grain) */
function shade(rgb: number, k: number): number {
  const c = (s: number) => Math.max(1, Math.min(255, Math.round(((rgb >> s) & 255) * k)));
  return (c(16) << 16) | (c(8) << 8) | c(0);
}

export const teamRgb = (team: number): number => parseInt((TEAM_COLOUR[team] ?? '#cccccc').slice(1), 16);

/** height of the roof above the box (territory and frontier towers), as the flat-shaded model had it */
export function roofHeightM(type: string, size: readonly number[]): number {
  return type === 'territory_tower' || type === 'frontier_tower' ? Math.max(size[0], size[2]) * 0.45 : 0;
}

/** height above the box bottom the flag is hung from (the flat-shaded model's `top − minY`) */
export function flagTopM(type: string, size: readonly number[], done: boolean): number {
  if (!done) return size[1];
  const roof = roofHeightM(type, size);
  return size[1] + (roof > 0 ? roof : 0.4);
}

// ------------------------------------------------------------------ the summoning sites

/** colours of the summoning sites */
const GROOVE = 0x2f2a24, IRON_B = 0x3a3634, CHAIN = 0x6c6c74, CHAIN_D = 0x47474e;
const COAL = 0x4a1a0c, EMBER = 0xff6a1a, FLAME = [0xfff2a0, 0xffc040, 0xff8a24, 0xe8461a];
const HORN = 0xd9d0bb, HORN_D = 0x8a8272, RUNE = 0x7fd8ff;
/** the spirit gate's glowing membrane (most of its grains), and its lighter and deeper swirls */
export const GATE_MEMBRANE = 0xbfeaff;
const MEMBRANE_L = 0xf0fbff, MEMBRANE_D = 0x86cdf0;

/** the siege foundry's layout (m): a low wide platform, a raised altar inset on it, four thick pillars */
const FOUNDRY = { lower: 0.5, altarInsetX: 0.95, altarInsetZ: 0.35, altarTop: 1.1, pillar: 0.8, brazier: 1.7 };
/** the spirit gate's layout (m): a dais, two pillars at the x ends (inset from the edge), the horned heads */
const GATE = { pillar: 1.0, inset: 0.18, dais: 0.35, horns: 1.3 };

/** Where on a completed building the flag stands (m from the box's bottom centre, x and z). */
export function flagSpotM(type: string, size: readonly number[]): [number, number] {
  const g = VOX.propGrain;
  const nx = Math.max(1, Math.round(size[0] / g)), nz = Math.max(1, Math.round(size[2] / g));
  if (type === 'siege_foundry') {
    // on the back left pillar
    const mx = Math.round(FOUNDRY.altarInsetX / g), mz = Math.round(FOUNDRY.altarInsetZ / g), pw = Math.round(FOUNDRY.pillar / g);
    return [(mx + pw / 2 - nx / 2) * g, (mz + pw / 2 - nz / 2) * g];
  }
  if (type === 'spirit_gate') {
    // on the +x pillar's head, between its horns
    const ins = Math.round(GATE.inset / g), pw = Math.round(GATE.pillar / g);
    return [(nx - ins - pw / 2 - nx / 2) * g, 0];
  }
  return [0, 0];
}

/** stone laid in courses of offset blocks from a palette of four */
function masonry(pal: number[], x: number, y: number, z: number): number {
  const course = Math.floor(y / COURSE);
  const block = Math.floor((x + z + (course & 1) * 7) / STONE_LEN);
  return pal[Math.floor(hash(course, block) * pal.length)];
}

/**
 * The completed shape of a summoning site (siege_foundry, spirit_gate): grains up to y < ny fill
 * the box's space; the brazier or the horned pillar heads rise above it (the grid is taller).
 */
function shapedVox(type: string, team: number, nx: number, ny: number, nz: number): VoxGrid {
  const g = VOX.propGrain;
  const tc = teamRgb(team), tcD = shade(tc, 0.8);
  const base = TYPE_COLOUR[type] ?? DEFAULT_STONE;
  const pal = [base, shade(base, 0.92), shade(base, 1.07), shade(base, 0.85)];
  const dark = pal.map((c) => shade(c, 0.78));
  const sinkN = Math.round(Number(TUNING.building_sink_m ?? 0.5) / g);
  const cx = nx / 2, cz = nz / 2;
  const n = (m: number) => Math.round(m / g);

  if (type === 'siege_foundry') {
    const v = new VoxGrid(nx, ny + n(FOUNDRY.brazier), nz);
    const lowTop = sinkN + n(FOUNDRY.lower), altarTop = sinkN + n(FOUNDRY.altarTop);
    const mx = n(FOUNDRY.altarInsetX), mz = n(FOUNDRY.altarInsetZ), pw = n(FOUNDRY.pillar);
    // the low wide platform, with two wheel grooves running front to back beside the altar
    const grooves = [Math.round(mx * 0.3), nx - 1 - Math.round(mx * 0.3) - 4];
    for (let z = 0; z < nz; z++)
      for (let x = 0; x < nx; x++)
        for (let y = 0; y < lowTop; y++) {
          const inGroove = z > 3 && z < nz - 4 && grooves.some((gx) => x >= gx && x < gx + 5) && y >= lowTop - 3;
          if (inGroove && y >= lowTop - 2) continue;
          v.set(x, y, z, inGroove ? GROOVE : y < sinkN ? dark[3] : masonry(pal, x, y, z));
        }
    // the altar on it, three steps up in front
    for (let z = mz; z < nz - mz; z++)
      for (let x = mx; x < nx - mx; x++)
        for (let y = lowTop; y < altarTop; y++) v.set(x, y, z, y === altarTop - 1 && (x === mx || x === nx - mx - 1 || z === mz || z === nz - mz - 1) ? dark[0] : masonry(pal, x, y, z));
    const stepW = n(1.4), steps = 3, rise = Math.ceil((altarTop - lowTop) / steps);
    for (let s = 0; s < steps; s++)
      for (let z = nz - mz; z < nz - mz + (steps - s) * 4 && z < nz; z++)
        for (let x = Math.round(cx - stepW / 2); x < Math.round(cx + stepW / 2); x++)
          for (let y = lowTop; y < Math.min(altarTop, lowTop + (s + 1) * rise); y++) v.set(x, y, z, masonry(dark, x, y, z));
    // four thick pillars with a wider base and capital, a team band near the top
    const corners = [[mx, mz], [nx - mx - pw, mz], [mx, nz - mz - pw], [nx - mx - pw, nz - mz - pw]];
    for (const [x0, z0] of corners)
      for (let y = altarTop; y < ny; y++) {
        const wide = y < altarTop + 4 || y >= ny - 5 ? 2 : 0;
        for (let z = z0 - wide; z < z0 + pw + wide; z++)
          for (let x = x0 - wide; x < x0 + pw + wide; x++) {
            const band = y >= ny - 16 && y < ny - 11;
            v.set(x, y, z, band ? tc : wide ? dark[1] : masonry(pal, x + 3, y, z + 5));
          }
      }
    // beams round the pillar tops and crossed through the middle to carry the brazier
    const bt = 8;
    for (let y = ny - bt; y < ny; y++) {
      for (let x = mx; x < nx - mx; x++)
        for (const z0 of [mz + pw / 2 - bt / 2, nz - mz - pw / 2 - bt / 2, cz - bt / 2]) for (let z = Math.round(z0); z < Math.round(z0) + bt; z++) v.set(x, y, z, dark[(x >> 3) & 3]);
      for (let z = mz; z < nz - mz; z++)
        for (const x0 of [mx + pw / 2 - bt / 2, nx - mx - pw / 2 - bt / 2, cx - bt / 2]) for (let x = Math.round(x0); x < Math.round(x0) + bt; x++) v.set(x, y, z, dark[(z >> 3) & 3]);
    }
    // team banners hanging from the front beam between the pillars
    for (const bx of [cx - n(1.0), cx + n(1.0)])
      for (let y = ny - n(2.2); y < ny - bt; y++)
        for (let x = Math.round(bx - n(0.35)); x < Math.round(bx + n(0.35)); x++) {
          const edge = x === Math.round(bx - n(0.35)) || x === Math.round(bx + n(0.35)) - 1 || y < ny - n(2.2) + 2;
          const z = nz - mz - pw / 2 + bt / 2;
          v.set(x, y, Math.round(z), edge ? 0xe2b04a : tc);
        }
    // the brazier: a great iron bowl on the crossing, coals and flames, chained to the pillar tops
    const bowlH = n(0.75), top = v.sy;
    for (let y = ny; y < ny + bowlH; y++) {
      const r = n(0.45) + (y - ny) * 0.9, wall = y === ny + bowlH - 1 ? 4 : 3;
      for (let z = 0; z < nz; z++)
        for (let x = 0; x < nx; x++) {
          const d = Math.hypot(x + 0.5 - cx, z + 0.5 - cz);
          if (d > r) continue;
          if (d > r - wall || y < ny + 3) v.set(x, y, z, y === ny + bowlH - 1 ? CHAIN : IRON_B);
          else if (y < ny + bowlH - 3) v.set(x, y, z, hash(x * 3 + y, z) < 0.3 ? EMBER : COAL);
        }
    }
    const fy0 = ny + bowlH - 3, fh = top - fy0;
    for (let y = fy0; y < top; y++) {
      const f = (y - fy0) / fh;
      const R = (n(0.45) + bowlH * 0.9 - 4) * Math.pow(1 - f, 0.8);
      for (let z = 0; z < nz; z++)
        for (let x = 0; x < nx; x++) {
          const d = Math.hypot(x + 0.5 - cx, z + 0.5 - cz);
          const a = Math.atan2(z + 0.5 - cz, x + 0.5 - cx);
          const jag = (hash(Math.floor((a + Math.PI) * 4), Math.floor(y / 4)) - 0.5) * 6 * (0.3 + f);
          if (d > R + jag) continue;
          const k = d / Math.max(1, R);
          v.set(x, y, z, FLAME[Math.min(3, Math.floor(k * 2.2 + f * 1.6))]);
        }
    }
    // chains from the bowl's rim down to the pillar tops
    const rimR = n(0.45) + bowlH * 0.9 - 1;
    for (const [x0, z0] of corners) {
      const px = x0 + pw / 2, pz = z0 + pw / 2;
      const a = Math.atan2(pz - cz, px - cx);
      const sx = cx + Math.cos(a) * rimR, sz = cz + Math.sin(a) * rimR;
      const steps2 = 60;
      for (let i = 0; i <= steps2; i++) {
        const t = i / steps2;
        const x = Math.round(sx + (px - sx) * t), z = Math.round(sz + (pz - sz) * t);
        const y = Math.round(ny + bowlH - 2 + (ny - 1 - (ny + bowlH - 2)) * t - Math.sin(Math.PI * t) * 6);
        const c = Math.floor(i / 3) % 2 ? CHAIN_D : CHAIN;
        v.box(x, y, z, x + 1, y + 1, z + 1, c);
      }
    }
    return v;
  }

  // spirit_gate
  const hornN = n(GATE.horns);
  const v = new VoxGrid(nx, ny + hornN, nz);
  const ins = n(GATE.inset), pw = n(GATE.pillar), daisTop = sinkN + n(GATE.dais);
  // a dark dais in two steps
  for (let z = 0; z < nz; z++)
    for (let x = 0; x < nx; x++) {
      const upper = x >= 8 && x < nx - 8 && z >= 8 && z < nz - 8;
      for (let y = 0; y < (upper ? daisTop : daisTop - 4); y++) v.set(x, y, z, masonry(dark, x, y, z));
    }
  // two black pillars at the ends, glowing runes cut into them, a team band and banners, a capstone
  const pz0 = Math.round(cz - pw / 2);
  const pillars = [ins, nx - ins - pw];
  for (const x0 of pillars)
    for (let y = daisTop; y < ny; y++) {
      const taper = y > daisTop + (ny - daisTop) * 0.55 ? 1 : 0;
      const cap = y >= ny - 6 ? 2 : 0;
      for (let z = pz0 + taper - cap; z < pz0 + pw - taper + cap; z++)
        for (let x = x0 + taper - cap; x < x0 + pw - taper + cap; x++) {
          const surf = x === x0 + taper - cap || x === x0 + pw - taper + cap - 1 || z === pz0 + taper - cap || z === pz0 + pw - taper + cap - 1;
          let c = masonry(pal, x, y, z);
          if (y >= ny - 14 && y < ny - 10) c = tc;
          else if (surf && !cap) {
            // runes: short cuts in a column down each face
            const u = (x === x0 + taper || x === x0 + pw - taper - 1 ? z - pz0 : x - x0) - Math.floor(pw / 2);
            const row = Math.floor((y - daisTop) / 7);
            if (Math.abs(u) <= 2 && (y - daisTop) % 7 < 5 && hash(row, u + 9) < 0.55 && y < ny - 18) c = RUNE;
          }
          v.set(x, y, z, cap ? dark[2] : c);
        }
      // banners in the team colour down the front and back faces
      if (y >= ny - n(2.6) && y < ny - 14)
        for (const z of [pz0 - 1, pz0 + pw])
          for (let x = x0 + 5; x < x0 + pw - 5; x++) v.set(x, y, z, x === x0 + 5 || x === x0 + pw - 6 || y === ny - n(2.6) ? 0xe2b04a : y < ny - n(2.6) + 4 ? tcD : tc);
    }
  // the membrane of pale light between them, under an arch, swirling
  const mx0 = ins + pw, mx1 = nx - ins - pw - 1, half = (mx1 - mx0 + 1) / 2;
  for (let x = mx0; x <= mx1; x++) {
    const dx = (x + 0.5 - cx) / half;
    const archTop = ny - 8 - Math.round(dx * dx * n(0.8));
    for (let y = daisTop; y < archTop; y++)
      for (let z = Math.round(cz) - 1; z <= Math.round(cz); z++) {
        const r = Math.hypot(x + 0.5 - cx, (y - (daisTop + archTop) / 2) * 0.9);
        const a = Math.atan2(y - (daisTop + archTop) / 2, x + 0.5 - cx);
        const sw = Math.sin(r * 0.32 - a * 2);
        v.set(x, y, z, sw > 0.8 ? MEMBRANE_L : sw < -0.86 ? MEMBRANE_D : GATE_MEMBRANE);
      }
  }
  // horns on the pillar heads, front and back, curling outward and up
  for (const x0 of pillars) {
    const out = x0 < cx ? -1 : 1, hx = x0 + pw / 2;
    for (const dz of [-1, 1]) {
      const steps = 70;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = hx + out * (2 + t * t * n(0.45)), z = cz + dz * (pw / 2 - 3 - t * 3), y = ny - 2 + t * (hornN - 2);
        const r = 4.2 * (1 - t) + 0.8;
        const c = t > 0.8 ? HORN_D : Math.floor(t * 10) % 3 === 0 ? HORN_D : HORN;
        for (let zz = Math.floor(z - r); zz <= Math.ceil(z + r); zz++)
          for (let xx = Math.floor(x - r); xx <= Math.ceil(x + r); xx++)
            if (Math.hypot(xx + 0.5 - x, zz + 0.5 - z) <= r) for (let yy = Math.floor(y); yy <= Math.floor(y) + 1; yy++) v.set(xx, yy, zz, c);
      }
    }
  }
  return v;
}

// ------------------------------------------------------------------ the cage's pillars

/** the cage pillar's ice (body and pale facets), its ember veins, and the dark of its cracks */
const PILLAR_ICE = 0x9fe3ff, PILLAR_PALE = 0xe8f8ff, PILLAR_EMBER = 0xff7a3c, PILLAR_EMBER_GLOW = 0xffb27a;
export const PILLAR_CRACK = 0x2a5470;

/** a pillar's crack stage by HP: 0 whole above 2/3, 1 cracked, 2 broken through below 1/3 */
export const crackStage = (hp: number, maxHp: number): number => (maxHp <= 0 || hp > (maxHp * 2) / 3 ? 0 : hp > maxHp / 3 ? 1 : 2);

/**
 * A cage pillar filling its box: a square column of ice with bevelled edges and a jagged top, pale
 * facets, two glowing ember veins winding up each face; no team colour. `crack` 1 adds dark cracks,
 * 2 more and longer ones and chips knocked off the edges.
 */
function pillarVox(nx: number, ny: number, nz: number, crack: number): VoxGrid {
  const g = VOX.propGrain;
  const v = new VoxGrid(nx, ny, nz);
  const sinkN = Math.round(Number(TUNING.building_sink_m ?? 0.5) / g), topN = Math.round(0.3 / g);
  /** u along a face and that face's index, for a surface grain */
  const face = (x: number, z: number): [number, number] => (x === 0 ? [z, 0] : x === nx - 1 ? [z, 1] : z === 0 ? [x, 2] : [x, 3]);
  const vein = (f: number, u: number, y: number, L: number): number => {
    for (let k = 0; k < 2; k++) {
      const u0 = Math.round(L * (0.28 + 0.44 * k + (hash(f, k + 7) - 0.5) * 0.16)), ph = hash(f, k) * 6.28;
      const c = u0 + 3 * Math.sin(y * 0.11 + ph) + 2 * Math.sin(y * 0.29 + ph * 1.7);
      const d = Math.abs(u - c);
      if (d < 0.9) return PILLAR_EMBER;
      if (d < 1.5) return PILLAR_EMBER_GLOW;
    }
    return 0;
  };
  /** the crack lines of a face at this stage: stage 2 keeps stage 1's and adds longer ones */
  const cracked = (f: number, u: number, y: number, L: number): boolean => {
    const n = crack === 0 ? 0 : crack === 1 ? 3 : 6;
    for (let k = 0; k < n; k++) {
      const y0 = sinkN + Math.round(hash(f * 8 + k, 31) * (ny - sinkN) * 0.6), len = Math.round((ny - sinkN) * (k < 3 ? 0.3 : 0.45));
      if (y < y0 || y > y0 + len) continue;
      const slope = (hash(f * 8 + k, 37) - 0.5) * 1.2, zig = Math.round(Math.sin((y - y0) * 0.7 + k) * 1.2);
      if (Math.abs(u - (hash(f * 8 + k, 41) * L + (y - y0) * slope + zig)) < 1.1) return true;
    }
    return false;
  };
  for (let z = 0; z < nz; z++)
    for (let x = 0; x < nx; x++) {
      const ex = Math.min(x, nx - 1 - x), ez = Math.min(z, nz - 1 - z);
      if (ex + ez < 2) continue; // the bevelled vertical edges
      // the jagged top: chunks of 4×4 columns end up to topN below the box top (some reach it)
      const top = ny - Math.floor(hash(Math.floor(x / 4) + 11, Math.floor(z / 4) + 5) * topN);
      for (let y = 0; y < top; y++) {
        // broken through: chips knocked off the edges
        if (crack >= 2 && ex + ez < 6 && y > sinkN && hash(Math.floor(y / 6) * 7 + Math.floor(x / 5), Math.floor(z / 5) + 91) < 0.45) continue;
        let c = y < sinkN ? shade(PILLAR_ICE, 0.7) : PILLAR_ICE;
        if (y >= top - 2) c = PILLAR_PALE;
        else if (y >= sinkN && (x === 0 || z === 0 || x === nx - 1 || z === nz - 1)) {
          const [u, f] = face(x, z), L = f < 2 ? nz : nx;
          const band = hash(Math.floor(u / 5) + f * 17, 3);
          c = band < 0.3 ? PILLAR_PALE : hash(Math.floor(u / 5) + f * 17, Math.floor(y / 10)) < 0.5 ? shade(PILLAR_ICE, 0.93) : PILLAR_ICE;
          c = vein(f, u, y, L) || c;
          if (cracked(f, u, y, L)) c = PILLAR_CRACK;
        }
        v.set(x, y, z, c);
      }
    }
  return v;
}

/**
 * The model of a building whose collision box is `size` (metres, world axes) at `progress`
 * (0..1; 1 = completed). Grain VOX.propGrain; grain (0,0,0) is the box's min corner. `crack`: a cage
 * pillar's crack stage (crackStage); other kinds ignore it.
 */
export function buildingVox(type: string, team: number, size: readonly [number, number, number] | readonly number[], progress: number, crack = 0): VoxGrid {
  const g = VOX.propGrain;
  const nx = Math.max(1, Math.round(size[0] / g)), ny = Math.max(1, Math.round(size[1] / g)), nz = Math.max(1, Math.round(size[2] / g));
  // the cage's pillars are never sites: they stand complete from the moment they are spawned
  if (type === CAGE.pillar_type) return pillarVox(nx, ny, nz, crack);
  const done = progress >= 1;
  if (SHAPED.has(type)) {
    const full = shapedVox(type, team, nx, ny, nz);
    if (done) return full;
    // a site: the shape built up to its progress (no team colour yet), inside the scaffold
    const builtN = Math.min(ny, Math.max(2, Math.floor(progress * ny)));
    const tc = teamRgb(team), tcD = shade(tc, 0.8), plain = shade(TYPE_COLOUR[type], 0.85);
    const v = new VoxGrid(nx, ny, nz);
    for (let z = 0; z < nz; z++)
      for (let y = 0; y < builtN; y++)
        for (let x = 0; x < nx; x++) {
          const c = full.get(x, y, z);
          if (c) v.set(x, y, z, c === tc || c === tcD ? plain : c);
        }
    paintScaffold(v, nx, ny, nz, builtN);
    return v;
  }
  const tc = teamRgb(team);
  const tower = TOWERS.has(type);
  const wood = type === 'scaffold';
  const base = TYPE_COLOUR[type] ?? DEFAULT_STONE;
  const pal = [base, shade(base, 0.92), shade(base, 1.07), shade(base, 0.85)];
  const plinth = shade(base, 0.74), quoin = shade(base, 1.14);

  const roofN = done ? Math.round(roofHeightM(type, size) / g) : 0;
  const merlonN = Math.round(0.6 / g), turretN = Math.round(1.4 / g);
  const extra = !done ? 0 : roofN > 0 ? roofN : type === 'guard_tower' ? turretN : type === 'wall' ? merlonN : 0;
  const v = new VoxGrid(nx, ny + extra, nz);

  const sinkN = Math.round(Number(TUNING.building_sink_m ?? 0.5) / g);
  const builtN = done ? ny : Math.min(ny, Math.max(2, Math.floor(progress * ny)));
  const bandH = Math.max(2, Math.round(Math.min(0.8, size[1] * 0.12) / g));
  const bandY0 = ny - Math.round(Math.min(1.2, size[1] * 0.2) / g) - Math.floor(bandH / 2);
  const Q = Math.round(0.4 / g);
  const alongX = nx >= nz;

  /** u: position along the face a surface grain is on; L: that face's length */
  const faceU = (x: number, z: number): [number, number] => (x === 0 || x === nx - 1 ? [z, nz] : [x, nx]);
  const onSurface = (x: number, z: number) => x === 0 || z === 0 || x === nx - 1 || z === nz - 1;

  const stone = (x: number, y: number, z: number): number => {
    const course = Math.floor(y / COURSE);
    const block = Math.floor((x + z + (course & 1) * 7) / STONE_LEN);
    let c = pal[Math.floor(hash(course, block) * pal.length)];
    if (y < sinkN + 14) c = shade(c, 0.8); // plinth: the foot of the wall a little darker
    if (y < sinkN) c = plinth;
    if (tower && (x < Q || x >= nx - Q) && (z < Q || z >= nz - Q) && ((course & 1) === 0) === (x < Q === z < Q)) c = quoin;
    if (!onSurface(x, z)) return c;
    const [u, L] = faceU(x, z);
    if (tower) {
      // arrow slits, two rows
      const n = Math.max(1, Math.floor((L * g) / 2.2));
      for (let k = 0; k < n; k++) {
        const s = Math.round(((k + 0.5) * L) / n) - 1;
        if (u >= s && u < s + 2)
          for (const f of [0.42, 0.66]) {
            const y0 = Math.round(f * ny);
            if (y >= y0 && y < y0 + 20) return SLIT;
          }
      }
      // a door on the +z face
      const dw = Math.round(0.6 / g);
      if (z === nz - 1 && Math.abs(x - nx / 2) < dw && y >= sinkN && y < sinkN + Math.round(2 / g)) return (x + y) % 9 === 0 ? BEAM : DOOR;
      if (done && y >= bandY0 && y < bandY0 + bandH) return tc;
    }
    if (type === 'wall' && done && y >= ny - Math.round(0.75 / g) && y < ny - Math.round(0.75 / g) + 4) return tc;
    return c;
  };

  const timber = (x: number, y: number, z: number): number => {
    const ny0 = ny;
    if ((x < 4 || x >= nx - 4) && (z < 4 || z >= nz - 4)) return BEAM; // corner posts
    if (done && y >= ny0 - 3) return WOOD[Math.floor(hash(Math.floor((alongX ? z : x) / 5), 3) * 4)]; // deck planks
    if (!onSurface(x, z)) return WOOD[1];
    const [u, L] = faceU(x, z);
    if (done && y >= ny0 - 3 - Math.round(0.45 / g) && y < ny0 - 3) return tc; // team apron under the deck rim
    if (Math.abs(y - (u * ny0) / L) < 2.2 || Math.abs(y - ((L - u) * ny0) / L) < 2.2) return BEAM; // X braces
    return WOOD[Math.floor(hash(Math.floor((x + z) / 5), 11) * 4)]; // upright boards
  };
  const body = wood ? timber : stone;

  for (let z = 0; z < nz; z++)
    for (let x = 0; x < nx; x++)
      for (let y = 0; y < ny; y++) {
        let fill = y < builtN;
        if (!fill && !done && y < builtN + COURSE) {
          // the next course is partly laid
          const course = Math.floor(y / COURSE);
          fill = hash(course * 31 + Math.floor((x + z) / STONE_LEN), 5) < 0.35;
        }
        if (fill) v.set(x, y, z, body(x, y, z));
      }

  if (done) {
    if (type === 'territory_tower' || type === 'frontier_tower') {
      const pyramid = type === 'territory_tower';
      for (let k = 0; k < roofN; k++) {
        // shingle courses four grains tall: a side quad per course, not per grain (and half that far off)
        const ks = k - (k % 4);
        const ix = pyramid || !alongX ? Math.floor((ks * (nx / 2)) / roofN) : 0;
        const iz = pyramid || alongX ? Math.floor((ks * (nz / 2)) / roofN) : 0;
        const c = Math.floor(k / 4) % 2 === 0 ? tc : shade(tc, 0.84);
        for (let z = iz; z < nz - iz; z++)
          for (let x = ix; x < nx - ix; x++) {
            const gable = !pyramid && (alongX ? x === 0 || x === nx - 1 : z === 0 || z === nz - 1);
            v.set(x, ny + k, z, gable ? stone(x, ny + k, z) : c);
          }
      }
    }
    if (type === 'guard_tower' || type === 'wall') {
      // merlons: round the rim (guard tower) or along the long sides (wall)
      const t = Math.round(0.3 / g), mw = Math.round(0.5 / g), gap = Math.round(0.4 / g);
      for (let z = 0; z < nz; z++)
        for (let x = 0; x < nx; x++) {
          const edgeX = x < t || x >= nx - t, edgeZ = z < t || z >= nz - t;
          const rim = type === 'wall' ? (alongX ? edgeZ : edgeX) : edgeX || edgeZ;
          if (!rim) continue;
          const u = type === 'wall' ? (alongX ? x : z) : edgeZ ? x : z;
          if (u % (mw + gap) >= mw) continue;
          for (let y = ny; y < ny + merlonN; y++) v.set(x, y, z, stone(x, y, z));
        }
    }
    if (type === 'guard_tower') {
      // four corner watch turrets with team-coloured caps
      const tw = Math.min(Math.round(1.1 / g), Math.floor(Math.min(nx, nz) / 2) - 1);
      for (const [x0, z0] of [[0, 0], [nx - tw, 0], [0, nz - tw], [nx - tw, nz - tw]])
        for (let z = z0; z < z0 + tw; z++)
          for (let x = x0; x < x0 + tw; x++)
            for (let y = ny; y < ny + turretN; y++) v.set(x, y, z, y >= ny + turretN - 4 ? tc : stone(x, y, z));
    }
  } else paintScaffold(v, nx, ny, nz, builtN);
  return v;
}

/**
 * A timber scaffold round a site whose stone is built up to builtN grains: corner poles to the full
 * height ny, ledgers every 1.5 m, braces above the built part.
 */
function paintScaffold(v: VoxGrid, nx: number, ny: number, nz: number, builtN: number): void {
  const g = VOX.propGrain;
  // timber scaffold round the site: corner poles to full height, ledgers every 1.5 m, braces above the built part
  const P = 3, lv = Math.round(1.5 / g);
  for (const [x0, z0] of [[0, 0], [nx - P, 0], [0, nz - P], [nx - P, nz - P]])
    for (let z = z0; z < z0 + P; z++) for (let x = x0; x < x0 + P; x++) for (let y = 0; y < ny; y++) v.set(x, y, z, POLE);
  const levels: number[] = [];
  for (let y = lv; y < ny - 2; y += lv) levels.push(y);
  levels.push(ny - 2);
  const ring = (x: number, z: number) => x < 2 || z < 2 || x >= nx - 2 || z >= nz - 2;
  for (const y0 of levels)
    for (let z = 0; z < nz; z++)
      for (let x = 0; x < nx; x++) if (ring(x, z)) for (let y = y0; y < y0 + 2; y++) v.set(x, y, z, WOOD[(y0 / lv) & 3]);
  for (let i = 0; i + 1 < levels.length; i++) {
    const a = levels[i] + 2, b = levels[i + 1];
    if (a < builtN || b <= a) continue;
    for (const [L, put] of [
      [nx, (u: number, y: number, d: number) => { v.set(u, y, d, BEAM); v.set(u, y, nz - 1 - d, BEAM); }],
      [nz, (u: number, y: number, d: number) => { v.set(d, y, u, BEAM); v.set(nx - 1 - d, y, u, BEAM); }],
    ] as [number, (u: number, y: number, d: number) => void][])
      for (let u = 0; u < L; u++) {
        const f = i % 2 === 0 ? u / (L - 1) : 1 - u / (L - 1);
        const y = Math.round(a + f * (b - a - 2));
        for (let d = 0; d < 2; d++) for (let k = 0; k < 2; k++) put(u, y + k, d);
      }
  }
}

/** The team flag on its pole: A a triangular pennant, B a swallowtail. Grain (0,0,0) is the pole's foot corner. */
export function flagVox(team: number, poleM: number): VoxGrid {
  const g = VOX.propGrain;
  const pn = Math.max(1, Math.round(poleM / g));
  const len = Math.round(1.6 / g), hgt = Math.round(0.9 / g);
  const v = new VoxGrid(2 + len, pn, 2);
  v.box(0, 0, 0, 1, pn - 1, 1, FLAG_POLE);
  const tc = teamRgb(team);
  const top = pn - 1 - Math.round(0.05 / g);
  for (let i = 0; i < len; i++) {
    const u = (i + 0.5) * g; // metres from the pole
    for (let j = 0; j < hgt; j++) {
      const dv = Math.abs((j + 0.5) * g - 0.45); // from the cloth's mid line
      const inCloth = team === 0 ? dv <= 0.45 * (1 - u / 1.6) : !(u > 1.15 && dv < u - 1.15);
      if (inCloth) v.set(2 + i, top - j, 1, i < 2 || j === 0 ? shade(tc, 0.85) : tc);
    }
  }
  return v;
}

/** progress step the model is built at: 10% steps, 1 only when completed */
export const progressStep = (p: number): number => (p >= 1 ? 1 : Math.max(0, Math.min(0.9, Math.floor(p * 10 + 1e-9) / 10)));

/**
 * Model heights are rounded up to this (m), so sites and buildings on slightly different ground
 * share a model. The model's top is put at the box's top; the extra goes into the ground.
 */
export const MODEL_HEIGHT_STEP_M = 0.25;

/** grains of the model of a box `size` (m): x/z rounded, the height rounded up to MODEL_HEIGHT_STEP_M */
export function modelGrains(size: readonly number[]): [number, number, number] {
  const g = VOX.propGrain;
  const h = Math.ceil(size[1] / MODEL_HEIGHT_STEP_M - 1e-6) * MODEL_HEIGHT_STEP_M;
  return [Math.max(1, Math.round(size[0] / g)), Math.max(1, Math.ceil(h / g - 1e-6)), Math.max(1, Math.round(size[2] / g))];
}

/** What a building model is made from (plain data: it is posted to the worker). */
export interface ModelRequest {
  type: string;
  team: number;
  /** size in grains (modelGrains) */
  n: [number, number, number];
  /** progressStep */
  step: number;
  flag: boolean;
  /** a cage pillar's crack stage (crackStage); absent: 0 */
  crack?: number;
}

/** A model's meshes: fine (VOX.propGrain) and far (2x2x2 coarsened, VOX.propGrainFar); local to the box's bottom centre. */
export interface ModelArrays {
  fine: MeshArrays;
  far: MeshArrays;
}

const EMPTY = (): MeshArrays => ({ position: new Float32Array(0), color: new Float32Array(0), index: new Uint32Array(0) });

function meshParts(parts: { grid: VoxGrid; origin: [number, number, number] }[], grain: number, seed: number): MeshArrays {
  const out = parts
    .map((p, i) => meshVoxArrays(p.grid, grain, { origin: p.origin, seed: seed + i, columns: true, rows: true, noBottom: true }))
    .filter((x) => x.index.length > 0);
  return out.length === 0 ? EMPTY() : mergeArrays(out);
}

/** Builds a model's fine and far meshes (the slow part: tens to hundreds of ms). */
export function buildModelArrays(req: ModelRequest): ModelArrays {
  const g = VOX.propGrain;
  const { n, team, type, step, flag } = req;
  const size = n.map((k) => k * g);
  const grid = buildingVox(type, team, size, step, req.crack ?? 0);
  const origin: [number, number, number] = [(-n[0] * g) / 2, 0, (-n[2] * g) / 2];
  const seed = Math.floor(hash(n[0] * 7 + n[2], n[1] + team * 131) * 1e6);
  const parts = [{ grid, origin }];
  if (flag) {
    const top = flagTopM(type, size, step >= 1);
    const [fx, fz] = step >= 1 ? flagSpotM(type, size) : [0, 0];
    parts.push({ grid: flagVox(team, top + FLAG_POLE_M - size[1]), origin: [fx - g, size[1], fz - g] });
  }
  const fine = meshParts(parts, g, seed);
  const far = meshParts(parts.map((p) => ({ grid: coarsen(p.grid), origin: p.origin })), VOX.propGrainFar, seed);
  return { fine, far };
}

/** the buffers of a model's arrays (to transfer them, not copy) */
export function modelBuffers(a: ModelArrays): ArrayBuffer[] {
  return [a.fine, a.far].flatMap((m) => [m.position.buffer, m.color.buffer, m.index.buffer] as ArrayBuffer[]);
}

/** Messages to the model worker, and its replies. */
export type ModelJobMsg = { t: 'build'; id: number; req: ModelRequest } | { t: 'cancel'; id: number };
export type ModelReplyMsg = { id: number; res: ModelArrays } | { id: number; error: string };

/**
 * The worker's job loop: builds are queued and run one per task, so a cancel posted after a
 * build (a newer step was asked for, or the building went away) skips it if it has not started.
 * `schedule` runs a callback as a later task (setTimeout in the worker).
 */
export function modelJobRunner(post: (msg: ModelReplyMsg, transfer: ArrayBuffer[]) => void, schedule: (f: () => void) => void): (msg: ModelJobMsg) => void {
  const jobs = new Map<number, ModelRequest>();
  let scheduled = false;
  const pump = () => {
    scheduled = false;
    const next = jobs.entries().next();
    if (next.done) return;
    const [id, req] = next.value;
    jobs.delete(id);
    try {
      const res = buildModelArrays(req);
      post({ id, res }, modelBuffers(res));
    } catch (e) {
      post({ id, error: String((e as Error)?.stack ?? e) }, []);
    }
    if (jobs.size > 0) {
      scheduled = true;
      schedule(pump);
    }
  };
  return (msg) => {
    if (msg.t === 'cancel') {
      jobs.delete(msg.id);
      return;
    }
    jobs.set(msg.id, msg.req);
    if (!scheduled) {
      scheduled = true;
      schedule(pump);
    }
  };
}
