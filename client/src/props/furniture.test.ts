import { describe, expect, it } from 'vitest';
import { Heightfield, type Prop } from '../terrain';
import { FURNITURE_KINDS, furnitureModel } from './furniture';
import { TOWN_GRAIN, TOWN_PROP_KINDS, type Face, type TownModel, townModel } from './props';

type V3 = [number, number, number];
const flat = new Heightfield(new Float32Array(65 * 65).fill(10), 65, 1, 64);
const FACES: Face[] = ['n', 's', 'w', 'e'];

/** typical boxes per kind: [W along x, D along z, H] (m); a faced kind's W runs along its front when it faces n/s */
const SIZES: Record<string, [number, number, number][]> = {
  counter: [[2, 0.8, 1], [4.5, 0.9, 1], [6, 0.7, 1]],
  bar: [[4, 0.8, 1.05], [7, 0.8, 1.05]],
  shelf: [[1.5, 0.5, 2], [3.5, 0.6, 2.4], [2.4, 0.45, 2.2]],
  table: [[1, 1, 0.8], [2.4, 1, 0.8], [1.6, 0.8, 0.8], [0.9, 2, 0.8]],
  chair: [[0.55, 0.55, 0.5], [0.5, 0.6, 0.45]],
  stool: [[0.45, 0.45, 0.45], [0.5, 0.5, 0.5]],
  fireplace: [[2, 0.8, 2.4], [2.8, 1, 3]],
  forge: [[2, 1.2, 1.1], [2.6, 1.6, 1.1]],
  grindstone: [[0.9, 0.5, 1], [1.2, 0.7, 1]],
  cask: [[1, 1, 1.2], [1.4, 1.4, 1.2], [1.2, 1.4, 1.2]],
  lockers: [[2, 0.5, 1.8], [3.5, 0.5, 1.8]],
  planter: [[1, 0.7, 0.5], [4, 1.2, 0.5], [0.8, 3, 0.5]],
  cart: [[1.8, 1, 1.1], [2.4, 1.3, 1.1]],
  banner: [[0.25, 0.25, 4.5], [0.35, 0.35, 6]],
  signpost: [[0.25, 0.25, 2.4], [0.3, 0.3, 2.8]],
  stonelantern: [[0.6, 0.6, 1.4], [0.8, 0.8, 1.9]],
  fence: [[6, 0.2, 1.1], [0.25, 12, 2.2], [1, 0.15, 1]],
  blossom: [[0.9, 0.9, 5], [0.7, 0.7, 4]],
  gardenpine: [[0.8, 0.8, 4], [0.9, 0.9, 5], [0.7, 0.7, 3.5]],
  bathrock: [[1, 1, 0.5], [2.5, 1.6, 1.4], [1.4, 2.2, 0.9]],
  spout: [[0.5, 0.5, 1.2], [0.8, 0.8, 1.5]],
  tubs: [[0.5, 0.5, 0.4], [0.8, 0.6, 0.6]],
};
const LOOKS: Record<string, string[]> = {
  counter: ['armory', 'bath', 'inn', 'workshop'],
  shelf: ['armory', 'inn', 'workshop', 'bath', 'shop'],
  planter: ['stone', 'wood'],
  banner: ['jade', 'crimson'],
  fence: ['wood', 'bamboo'],
};
/** how far (m) a kind may draw outside its box: to the sides, and above its top (below is the foundation) */
const OUT: Record<string, [number, number]> = {
  counter: [0.32, 0.52], bar: [0.32, 0.9], chair: [0.32, 0.55], forge: [0.32, 2.05], fireplace: [0.32, 0.4],
  banner: [0.75, 0.3], signpost: [1.3, 0.3], blossom: [2.3, 0.3], gardenpine: [2.2, 0.3], cart: [0.32, 0.3],
};
/** the share of the box's footprint columns that must hold grains under its top */
const COVER: Record<string, number> = { grindstone: 0.6, cart: 0.6, tubs: 0.6, bathrock: 0.6 };

const P = (kind: string, [w, d, h]: [number, number, number], face?: Face, look?: string): Prop => {
  const min: V3 = [20, 10, 20];
  return { kind, min, max: [20 + w, 10 + h, 20 + d], ...(face ? { face } : {}), ...(look ? { look } : {}) };
};

/** filled grains' extent in world metres, and the box footprint's covered share */
function measure(m: TownModel) {
  const { grid, x0, x1, z0, z1, y1 } = m;
  let ax = Infinity, bx = -Infinity, ay = Infinity, by = -Infinity, az = Infinity, bz = -Infinity, n = 0;
  for (let z = 0; z < grid.sz; z++)
    for (let y = 0; y < grid.sy; y++)
      for (let x = 0; x < grid.sx; x++) {
        if (!grid.get(x, y, z)) continue;
        n++;
        ax = Math.min(ax, x); bx = Math.max(bx, x + 1);
        ay = Math.min(ay, y); by = Math.max(by, y + 1);
        az = Math.min(az, z); bz = Math.max(bz, z + 1);
      }
  let cov = 0;
  for (let z = z0; z < z1; z++)
    for (let x = x0; x < x1; x++) {
      for (let y = 0; y < y1; y++) if (grid.get(x, y, z)) {
        cov++;
        break;
      }
    }
  const g = TOWN_GRAIN, o = m.origin;
  return {
    n,
    min: [o[0] + ax * g, o[1] + ay * g, o[2] + az * g],
    max: [o[0] + bx * g, o[1] + by * g, o[2] + bz * g],
    cover: cov / ((x1 - x0) * (z1 - z0)),
  };
}

describe('W1 town furniture', () => {
  it('lists the same kinds as props.ts draws', () => {
    for (const k of FURNITURE_KINDS) expect(TOWN_PROP_KINDS.has(k), k).toBe(true);
    const old = ['house', 'inn', 'armory', 'workshop', 'tower', 'gate', 'pillar', 'wall', 'board', 'lamp', 'stall', 'crate', 'barrel',
      'fountain', 'well', 'bench', 'hedge', 'tree', 'rack', 'stand', 'anvil', 'workbench', 'trough', 'logpile', 'orepile',
      'birch', 'belfry_post', 'belfry', 'windmill', 'tent', 'cookfire', 'storehouse'];
    expect([...TOWN_PROP_KINDS].filter((k) => !old.includes(k)).sort()).toEqual([...FURNITURE_KINDS].sort());
    expect(Object.keys(SIZES).sort()).toEqual([...FURNITURE_KINDS].sort());
    expect(furnitureModel(P('house', [4, 4, 4]), flat, 0, 's')).toBeNull();
  });

  for (const kind of FURNITURE_KINDS)
    it(`${kind}: builds for every size, face and look, fills its box, stays near it`, () => {
      const [side, up] = OUT[kind] ?? [0.32, 0.4]; // 2.5 grains: a grain of rounding and two of lips, rails, a tap
      for (const size of SIZES[kind])
        for (const face of FACES)
          for (const look of LOOKS[kind] ?? [undefined]) {
            const p = P(kind, size, face, look);
            const m = townModel(p, flat, 5, [0, 0]);
            const what = `${kind} ${size} ${face} ${look ?? ''}`;
            expect(m, what).not.toBeNull();
            const s = measure(m!);
            expect(s.n, what).toBeGreaterThan(10);
            expect(s.cover, what).toBeGreaterThanOrEqual(COVER[kind] ?? 0.7);
            expect(s.min[0], what).toBeGreaterThanOrEqual(p.min[0] - side - 1e-6);
            expect(s.min[2], what).toBeGreaterThanOrEqual(p.min[2] - side - 1e-6);
            expect(s.max[0], what).toBeLessThanOrEqual(p.max[0] + side + 1e-6);
            expect(s.max[2], what).toBeLessThanOrEqual(p.max[2] + side + 1e-6);
            expect(s.max[1], what).toBeLessThanOrEqual(p.max[1] + up + 1e-6);
            expect(s.min[1], what).toBeGreaterThanOrEqual(9.7); // nothing sinks below the ground's foundation
          }
    });

  it('faced kinds turn: the n and s models differ', () => {
    for (const kind of ['counter', 'bar', 'shelf', 'chair', 'fireplace', 'forge', 'grindstone', 'cask', 'lockers', 'cart', 'banner', 'spout']) {
      const size = SIZES[kind][0];
      const n = townModel(P(kind, size, 'n'), flat, 2, [0, 0])!, s = townModel(P(kind, size, 's'), flat, 2, [0, 0])!;
      expect(n.grid.data, kind).not.toEqual(s.grid.data);
    }
  });

  it('a chair backrest stands on the side away from its face, its seat on the box top', () => {
    const g = TOWN_GRAIN;
    for (const face of FACES) {
      const p = P('chair', [0.5, 0.5, 0.5], face);
      const m = townModel(p, flat, 1, [0, 0])!;
      const at = (x: number, y: number, z: number) => m.grid.get(Math.floor((x - m.origin[0]) / g), Math.floor((y - m.origin[1]) / g), Math.floor((z - m.origin[2]) / g)) !== 0;
      const back: Record<Face, [number, number]> = { n: [20.25, 20.45], s: [20.25, 20.05], w: [20.45, 20.25], e: [20.05, 20.25] };
      const fr: Record<Face, [number, number]> = { n: [20.25, 20.05], s: [20.25, 20.45], w: [20.05, 20.25], e: [20.45, 20.25] };
      expect(at(back[face][0], 10.95, back[face][1]), face).toBe(true);
      expect(at(fr[face][0], 10.95, fr[face][1]), face).toBe(false);
      expect(at(20.25, 10.45, 20.25), face).toBe(true); // the seat
      expect(at(20.25, 10.55, 20.25), face).toBe(false);
    }
  });

  it('looks change the model, an unknown look falls back to a default', () => {
    for (const [kind, looks] of Object.entries(LOOKS)) {
      const size = SIZES[kind][1] ?? SIZES[kind][0];
      const datas = looks.map((l) => townModel(P(kind, size, 's', l), flat, 3, [0, 0])!.grid.data);
      for (let i = 1; i < datas.length; i++) expect(datas[i], `${kind} ${looks[i]}`).not.toEqual(datas[0]);
      expect(townModel(P(kind, size, 's', 'no-such-look'), flat, 3, [0, 0])).not.toBeNull();
    }
  });

  it('is deterministic per idx and varies between idx where it should', () => {
    for (const kind of FURNITURE_KINDS) {
      const size = SIZES[kind][0];
      const a = townModel(P(kind, size, 's'), flat, 7, [0, 0])!, b = townModel(P(kind, size, 's'), flat, 7, [0, 0])!;
      expect(a.grid.data, kind).toEqual(b.grid.data);
    }
    for (const kind of ['planter', 'cart', 'blossom', 'gardenpine', 'bathrock', 'signpost']) {
      const size = SIZES[kind][1];
      const a = townModel(P(kind, size, 's'), flat, 1, [0, 0])!, b = townModel(P(kind, size, 's'), flat, 2, [0, 0])!;
      expect(a.grid.data, kind).not.toEqual(b.grid.data);
    }
  });

  it('glows where it should: the hearth, the forge coals, the lantern windows, candles', () => {
    const glow = new Set([0xff7a1f, 0xffb43a, 0xff5214, 0xe8c77a]);
    for (const [kind, min] of [['fireplace', 20], ['forge', 30], ['stonelantern', 4], ['table', 1]] as [string, number][]) {
      const m = townModel(P(kind, SIZES[kind][0], 's'), flat, 1, [0, 0])!;
      let n = 0;
      for (const c of m.grid.data) if (glow.has(c)) n++;
      expect(n, kind).toBeGreaterThanOrEqual(min);
    }
  });
});
