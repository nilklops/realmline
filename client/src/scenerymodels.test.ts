import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { coarsen, meshVoxArrays, type VoxGrid } from './voxcore';
import { ARCH_SPAN_G, DECOR_KINDS, LANDSCAPE_KINDS, NAME_BOARDS, OUTSKIRTS_KINDS, SCENERY_KINDS, SCENERY_VARIANTS, WALK_KINDS, bodyFootprint, sceneryModel, type SceneryKind, type SceneryLook, type SceneryModel } from './scenerymodels';

/** M11: the generator's table of body-height footprints (SCENERY_FEET=write rewrites it) */
const FEET_JSON = new URL('../../tools/mapgen/scenery_feet.json', import.meta.url);
function feetTable(): Record<string, number[][]> {
  const out: Record<string, number[][]> = {};
  for (const k of SCENERY_KINDS) {
    if (k === 'floatrock' || k === 'lighthouse' || DECOR_KINDS.has(k)) continue;
    out[k] = [];
    for (let v = 0; v < SCENERY_VARIANTS[k]; v++) {
      const f = bodyFootprint(k, v);
      out[k].push([f.x0, f.x1, f.z0, f.z1, f.height]);
    }
  }
  return out;
}

const LOOKS: SceneryLook[] = ['plain', 'snow', 'autumn', 'charred', 'desert', 'dusk'];
const OPTS = { columns: true, noBottom: true, rows: true, sideRuns: true };
const TREES = new Set<SceneryKind>(['pine', 'oak', 'birch', 'deadtree', 'cypress', 'olive', 'blossom', 'fruittree', 'bamboo', 'willow']);
/** big set pieces: same budget as trees */
const LARGE = new Set<SceneryKind>(['hut', 'stilthut', 'shrine', 'column', 'ruinwall', 'cinder', 'floatrock', 'hoodoo', 'basalt', 'icespire', 'windmill', 'waterwheel', 'arch', 'guardtower', 'crops', 'stall', 'woodpile', 'steamvent', 'shed',
  'watchtower', 'cavemouth', 'waterfall', 'pagoda', 'ruinkeep', 'orevein', 'castle']);
const budget = (k: SceneryKind) => (k === 'lighthouse' ? 20000 : TREES.has(k) || LARGE.has(k) ? 6000 : 3000);

const same = (a: Uint32Array, b: Uint32Array) => a.length === b.length && a.every((v, i) => v === b[i]);

function topFilled(m: SceneryModel): number {
  let top = -1;
  const scan = (g: VoxGrid) => {
    for (let z = 0; z < g.sz; z++) for (let y = top + 1; y < g.sy; y++) for (let x = 0; x < g.sx; x++) if (g.get(x, y, z)) top = Math.max(top, y);
  };
  scan(m.grid);
  if (m.glow) scan(m.glow);
  return m.origin[1] + (top + 1) * m.grain;
}

describe('scenery models', { timeout: 60_000 }, () => {
  it('every kind has 1..4 variants', () => {
    expect(SCENERY_KINDS.length).toBe(64);
    for (const k of SCENERY_KINDS) {
      expect(SCENERY_VARIANTS[k]).toBeGreaterThanOrEqual(1);
      expect(SCENERY_VARIANTS[k]).toBeLessThanOrEqual(4);
      if (k !== 'lighthouse') expect(SCENERY_VARIANTS[k]).toBeGreaterThanOrEqual(2);
    }
  });

  it('every kind x variant x look builds a sane, rooted, within-budget model', () => {
    for (const k of SCENERY_KINDS)
      for (let v = 0; v < SCENERY_VARIANTS[k]; v++)
        for (const look of LOOKS) {
          const tag = `${k}#${v} ${look}`;
          const m = sceneryModel(k, v, look);
          const g = m.grid;
          expect(g.data.some((c) => c !== 0), tag).toBe(true);
          if (m.glow) {
            expect([m.glow.sx, m.glow.sy, m.glow.sz], tag).toEqual([g.sx, g.sy, g.sz]);
            let n = 0;
            for (let i = 0; i < g.data.length; i++) {
              if (m.glow.data[i]) n++;
              if (m.glow.data[i] && g.data[i]) throw new Error(`${tag}: glow overlaps grid at ${i}`);
            }
            expect(n, tag).toBeGreaterThan(0);
          }
          expect(m.grain, tag).toBe(k === 'floatrock' || k === 'lighthouse' ? 0.25 : 0.125);
          if (k === 'floatrock') {
            expect(m.footprint, tag).toBe(0);
          } else if (DECOR_KINDS.has(k)) {
            // M11 decor: low (walked through: never hides a body) and only shallow roots
            expect(m.height, tag).toBeLessThanOrEqual(0.5);
            expect(m.origin[1], tag).toBeLessThanOrEqual(-0.25);
            expect(m.footprint, tag).toBeGreaterThan(0);
          } else {
            expect(m.origin[1], tag).toBeLessThanOrEqual(-0.5);
            expect(m.origin[1], tag).toBeGreaterThanOrEqual(-1.0);
            expect(m.footprint, tag).toBeGreaterThan(0);
          }
          expect(Math.abs(topFilled(m) - m.height), tag).toBeLessThanOrEqual(m.grain + 1e-9);
          const tris = meshVoxArrays(g, m.grain, OPTS).index.length / 3;
          expect(tris, tag).toBeLessThan(budget(k));
        }
  });

  it('lanterns, crystals, cinder cones, shrines, huts and the lighthouse glow', () => {
    for (const k of ['lantern', 'crystal', 'cinder', 'shrine', 'hut', 'stilthut', 'lighthouse'] as SceneryKind[])
      for (let v = 0; v < SCENERY_VARIANTS[k]; v++) expect(sceneryModel(k, v, 'dusk').glow, `${k}#${v}`).toBeDefined();
  });

  it('the floating rock hangs under its top surface', () => {
    for (let v = 0; v < SCENERY_VARIANTS.floatrock; v++) {
      const m = sceneryModel('floatrock', v, 'plain');
      expect(m.origin[1]).toBeLessThan(-5);
      expect(m.height - m.origin[1]).toBeGreaterThanOrEqual(8);
      expect(m.height - m.origin[1]).toBeLessThanOrEqual(16);
    }
  });

  it('heights fit their kinds', () => {
    const range: Partial<Record<SceneryKind, [number, number]>> = {
      pine: [7, 12], oak: [6, 9], birch: [7, 10.5], cypress: [6, 9.5], olive: [3, 4.2], blossom: [4, 6.2], bush: [1, 1.9],
      hoodoo: [4, 9], menhir: [2.5, 4.5], cairn: [1, 1.7], reeds: [1.5, 2.2], banner: [5, 6.2], lantern: [2, 2.5],
      hut: [4, 5], shrine: [3, 4], cinder: [2, 4], lighthouse: [16, 20],
    };
    for (const k of Object.keys(range) as SceneryKind[])
      for (let v = 0; v < SCENERY_VARIANTS[k]; v++) {
        const h = sceneryModel(k, v, 'plain').height;
        expect(h, `${k}#${v}`).toBeGreaterThanOrEqual(range[k]![0]);
        expect(h, `${k}#${v}`).toBeLessThanOrEqual(range[k]![1]);
      }
  });

  it('is deterministic', () => {
    for (const k of SCENERY_KINDS)
      for (let v = 0; v < SCENERY_VARIANTS[k]; v++)
        for (const look of ['plain', 'snow', 'charred'] as SceneryLook[]) {
          const a = sceneryModel(k, v, look), b = sceneryModel(k, v, look);
          expect(b.origin).toEqual(a.origin);
          expect([b.height, b.footprint, b.sway, b.grain]).toEqual([a.height, a.footprint, a.sway, a.grain]);
          expect(same(a.grid.data, b.grid.data), `${k}#${v} ${look}`).toBe(true);
          expect(!!b.glow).toBe(!!a.glow);
          if (a.glow && b.glow) expect(same(a.glow.data, b.glow.data)).toBe(true);
        }
  });

  it('the generator\'s footprint table is up to date (SCENERY_FEET=write)', () => {
    const want = feetTable();
    if (process.env.SCENERY_FEET === 'write') writeFileSync(FEET_JSON, JSON.stringify(want, null, 1) + '\n');
    expect(JSON.parse(readFileSync(FEET_JSON, 'utf8'))).toEqual(want);
  });

  it('P2b outskirts: kinds, sizes, the arch clear for riders and carriages, name boards, lamps glow', () => {
    expect(OUTSKIRTS_KINDS).toEqual(['crops', 'hedge', 'windmill', 'waterwheel', 'stall', 'rack', 'woodpile', 'steamvent', 'arch', 'namepost',
      'guardtower', 'shed', 'roadlamp', 'scarecrow', 'fruittree']);
    const range: Partial<Record<SceneryKind, [number, number]>> = {
      crops: [0.2, 0.8], hedge: [0.6, 1.3], windmill: [9, 14], waterwheel: [2.5, 4], stall: [2.5, 3.2], rack: [1.6, 2.2],
      woodpile: [1.2, 1.9], steamvent: [3, 5], arch: [7, 8], namepost: [2, 2.5], guardtower: [9, 11], shed: [2, 3.4],
      roadlamp: [2.2, 2.8], scarecrow: [1.8, 2.1], fruittree: [4, 5],
    };
    for (const k of OUTSKIRTS_KINDS)
      for (let v = 0; v < SCENERY_VARIANTS[k]; v++) {
        const h = sceneryModel(k, v, 'plain').height;
        expect(h, `${k}#${v}`).toBeGreaterThanOrEqual(range[k]![0]);
        expect(h, `${k}#${v}`).toBeLessThanOrEqual(range[k]![1]);
      }
    for (const k of WALK_KINDS) expect(OUTSKIRTS_KINDS).toContain(k);
    // the arch: nothing between its posts under 5 m (a rider is ~2.6 m, a carriage ~3.5 m), posts at ±ARCH_SPAN_G
    for (let v = 0; v < 4; v++) {
      const m = sceneryModel('arch', v, 'plain'), g = m.grid;
      const inner = (ARCH_SPAN_G[v] - 2) * m.grain;
      for (let z = 0; z < g.sz; z++)
        for (let y = 0; y < g.sy; y++)
          for (let x = 0; x < g.sx; x++) {
            if (!g.get(x, y, z)) continue;
            const wx = m.origin[0] + (x + 0.5) * m.grain, wy = m.origin[1] + y * m.grain;
            if (Math.abs(wx) < inner - 0.01 && wy < 5) throw new Error(`arch#${v}: a grain in the passage at x ${wx} y ${wy}`);
          }
      const f = bodyFootprint('arch', v);
      expect(f.x1 - f.x0, `arch#${v}`).toBeCloseTo((2 * ARCH_SPAN_G[v] + 4) * m.grain, 5);
    }
    expect(NAME_BOARDS.arch).toHaveLength(4);
    expect(NAME_BOARDS.namepost).toHaveLength(2);
    for (const k of ['roadlamp', 'shed'] as SceneryKind[]) expect(sceneryModel(k, 1, 'plain').glow, k).toBeDefined();
    expect(sceneryModel('crops', 3, 'dusk').glow).toBeDefined();
  });

  it('W landscape set pieces: kinds, sizes, the gate clear between its posts, the jetty and bridge decks, the falls glow', () => {
    expect(LANDSCAPE_KINDS).toEqual(['bamboo', 'willow', 'waystone', 'shrinegate', 'watchtower', 'dock', 'cavemouth', 'waterfall', 'stonebridge', 'signpost',
      'pagoda', 'ruinkeep', 'orevein', 'castle']);
    const range: Partial<Record<SceneryKind, [number, number]>> = {
      bamboo: [5, 8], willow: [7, 9.3], waystone: [1.2, 2], shrinegate: [4.8, 5.3], watchtower: [9.5, 10.8], dock: [0.3, 1.2],
      cavemouth: [5, 6.6], stonebridge: [1, 1.5], signpost: [2.3, 2.8], pagoda: [18, 20], ruinkeep: [13, 15], orevein: [2.5, 3.8], castle: [16, 19],
    };
    for (const k of LANDSCAPE_KINDS)
      for (let v = 0; v < SCENERY_VARIANTS[k]; v++) {
        const m = sceneryModel(k, v, 'plain');
        if (k === 'waterfall') expect(m.height, `${k}#${v}`).toBe([6, 10, 14][v]);
        else {
          expect(m.height, `${k}#${v}`).toBeGreaterThanOrEqual(range[k]![0]);
          expect(m.height, `${k}#${v}`).toBeLessThanOrEqual(range[k]![1]);
        }
        expect(m.sway, `${k}#${v}`).toBe(k === 'bamboo' || k === 'willow' ? 1 : 0);
      }
    // grains of a model at (x, z) m with their bottom between y0 and y1 m
    const column = (m: SceneryModel, wx: number, wz: number, y0: number, y1: number) => {
      const g = m.grid, x = Math.floor((wx - m.origin[0]) / m.grain), z = Math.floor((wz - m.origin[2]) / m.grain);
      const out: number[] = [];
      for (let y = 0; y < g.sy; y++) {
        const wy = m.origin[1] + y * m.grain;
        if (wy >= y0 - 1e-9 && wy < y1 - 1e-9 && g.get(x, y, z)) out.push(wy);
      }
      return out;
    };
    // the shrine gate: only its two posts (and their pads) at body height
    for (let v = 0; v < SCENERY_VARIANTS.shrinegate; v++) {
      const m = sceneryModel('shrinegate', v, 'plain'), g = m.grid;
      for (let z = 0; z < g.sz; z++)
        for (let y = 0; y < g.sy; y++)
          for (let x = 0; x < g.sx; x++) {
            const wy = m.origin[1] + y * m.grain;
            if (!g.get(x, y, z) || wy < 0 || wy >= 1.6) continue;
            const wx = m.origin[0] + (x + 0.5) * m.grain, wz = m.origin[2] + (z + 0.5) * m.grain;
            expect(Math.hypot(Math.abs(wx) - 1.5, wz), `shrinegate#${v} at ${wx} ${wy} ${wz}`).toBeLessThan(0.5);
          }
    }
    // the jetty: its deck top ~0.4 m up all along its 10 m out over the water (+z)
    for (let v = 0; v < SCENERY_VARIANTS.dock; v++) {
      const m = sceneryModel('dock', v, 'plain');
      for (const wz of [1, 5, 9]) expect(Math.max(...column(m, 0.06, wz + 0.06, 0, 1)) + m.grain, `dock#${v} at ${wz}`).toBeCloseTo(0.375, 5);
      expect(m.origin[2] + m.grid.sz * m.grain).toBeGreaterThan(9);
    }
    // the stone bridge: a gentle hump (0.875 m at the crown, ~0.1 m at the ends), open under the arch
    const sb = sceneryModel('stonebridge', 0, 'plain');
    expect(Math.max(...column(sb, 0.06, 0.06, -1, 2)) + sb.grain).toBeCloseTo(0.875, 5);
    expect(Math.max(...column(sb, 0.06, 3.94, -1, 2)) + sb.grain).toBeLessThanOrEqual(0.25);
    expect(column(sb, 0.06, 0.06, -1, 0.25)).toEqual([]);
    expect(column(sb, 0.06, 2, -1, 0)).toEqual([]);
    for (let v = 0; v < SCENERY_VARIANTS.waterfall; v++) expect(sceneryModel('waterfall', v, 'plain').glow, `waterfall#${v}`).toBeDefined();
    expect(sceneryModel('signpost', 1, 'plain').glow).toBeDefined();
    // the pagoda: only its 6 m plinth at body height; the keep ~11 m square at its foot; the ore veins glow
    for (let v = 0; v < SCENERY_VARIANTS.pagoda; v++) {
      const f = bodyFootprint('pagoda', v);
      expect([f.x1 - f.x0, f.z1 - f.z0], `pagoda#${v}`).toEqual([6, 6]);
      expect(Math.abs(f.x0 + f.x1) + Math.abs(f.z0 + f.z1), `pagoda#${v}`).toBeLessThanOrEqual(0.25);
    }
    for (let v = 0; v < SCENERY_VARIANTS.ruinkeep; v++) {
      const f = bodyFootprint('ruinkeep', v);
      for (const w of [f.x1 - f.x0, f.z1 - f.z0]) {
        expect(w, `ruinkeep#${v}`).toBeGreaterThanOrEqual(10.5);
        expect(w, `ruinkeep#${v}`).toBeLessThanOrEqual(12);
      }
    }
    for (let v = 0; v < SCENERY_VARIANTS.orevein; v++) expect(sceneryModel('orevein', v, 'plain').glow, `orevein#${v}`).toBeDefined();
  });

  it('far LOD (coarsen twice) stays small', () => {
    for (const k of SCENERY_KINDS) {
      const m = sceneryModel(k, 0, 'plain');
      const far = meshVoxArrays(coarsen(coarsen(m.grid)), m.grain * 4, OPTS).index.length / 3;
      expect(far, k).toBeLessThan(budget(k) / 4);
    }
  });
});
