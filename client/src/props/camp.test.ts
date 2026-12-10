import { describe, expect, it } from 'vitest';
import { Heightfield, type Prop } from '../terrain';
import { TOWN_GRAIN, TOWN_PROP_KINDS, townModel } from './props';

const flat = new Heightfield(new Float32Array(65 * 65).fill(10), 65, 1, 64);
const P = (kind: string, min: [number, number, number], max: [number, number, number], face?: string, look?: string): Prop =>
  ({ kind, min, max, ...(face ? { face } : {}), ...(look ? { look } : {}) }) as Prop;

function filled(m: NonNullable<ReturnType<typeof townModel>>): number {
  let n = 0;
  for (const v of m.grid.data) if (v) n++;
  return n;
}

/** the colour of the grain at a world point */
function at(m: NonNullable<ReturnType<typeof townModel>>, x: number, y: number, z: number): number {
  const g = TOWN_GRAIN;
  return m.grid.get(Math.floor((x - m.origin[0]) / g), Math.floor((y - m.origin[1]) / g), Math.floor((z - m.origin[2]) / g));
}

describe('camp lines (round 4)', () => {
  it('draws the tent and the cookfire kinds', () => {
    expect(TOWN_PROP_KINDS.has('tent')).toBe(true);
    expect(TOWN_PROP_KINDS.has('cookfire')).toBe(true);
  });

  it('a tent: canvas from the ground at its sides up to the ridge at its middle, the door flap on its face', () => {
    for (const face of ['n', 's', 'e', 'w']) {
      const m = townModel(P('tent', [20, 10, 20], [24.6, 12.8, 24], face, 'sorei'), flat, 4, [0, 0])!;
      expect(filled(m)).toBeGreaterThan(400);
      const alongX = face === 'n' || face === 's';
      // the ridge over the middle, near the box top
      const mx = 22.3, mz = 22.0;
      let top = 0;
      for (let y = 10; y < 13.5; y += 0.0625) if (at(m, mx, y, mz)) top = y;
      expect(top, face).toBeGreaterThan(12.3);
      // the sides come down to the ground: a grain near the box's side, low
      expect(at(m, alongX ? 20.05 : mx, 10.2, alongX ? mz : 20.05)).not.toBe(0);
    }
  });

  it('a cookfire: embers inside a stone ring, a pot over it', () => {
    const m = townModel(P('cookfire', [20, 10, 20], [21.6, 11.5, 21.6]), flat, 2, [0, 0])!;
    expect(filled(m)).toBeGreaterThan(60);
    expect(at(m, 20.8, 10.6, 20.8)).toBe(0x3f3d3c);
  });
});
