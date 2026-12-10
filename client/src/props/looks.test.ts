import { describe, expect, it } from 'vitest';
import { Heightfield, type Prop } from '../terrain';
import { TOWN_GRAIN, townModel } from './props';

const flat = new Heightfield(new Float32Array(129 * 129).fill(10), 129, 1, 128);
const P = (kind: string, min: [number, number, number], max: [number, number, number], look?: string, face?: string): Prop => {
  const p: Prop = { kind, min, max };
  if (look) p.look = look;
  if (face) p.face = face;
  return p;
};
const count = (m: NonNullable<ReturnType<typeof townModel>>) => m.grid.data.reduce((n, c) => n + (c ? 1 : 0), 0);
const filledAt = (m: NonNullable<ReturnType<typeof townModel>>, x: number, y: number, z: number) =>
  m.grid.get(Math.floor((x - m.origin[0]) / TOWN_GRAIN), Math.floor((y - m.origin[1]) / TOWN_GRAIN), Math.floor((z - m.origin[2]) / TOWN_GRAIN)) !== 0;

// the west's props (tools/mapgen/world.py) with their looks and box sizes
const WEST: [string, string, [number, number, number]][] = [
  ['house', 'sumine', [10, 8.1, 10]], ['house', 'nationhall', [28, 14.3, 20]], ['house', 'workshop', [16, 7.8, 12]],
  ['house', 'wardrobe', [12, 7.8, 10]], ['house', 'onsen', [18, 7.8, 14]], ['house', 'stable', [16, 7.8, 10]],
  ['house', 'ashihara', [7, 6.1, 9]], ['house', 'yunohana', [8, 5.9, 8]], ['house', 'shimosato', [7, 6.7, 8]],
  ['house', 'kokebashi', [7, 6.3, 8]], ['house', 'takane', [9, 6.7, 8]], ['house', 'icehut', [2.8, 2.6, 2.4]],
  ['tower', 'sumine', [6, 11.3, 6]], ['tower', 'belltower', [9, 34.3, 9]], ['tower', 'ruin', [8, 22.3, 8]],
  ['gate', 'sumine', [3.2, 9.3, 4]], ['gate', 'practice', [1.2, 5.9, 1.2]], ['gate', 'trial', [9.2, 1.2, 1.6]],
  ['gate', 'ruins', [9.2, 1.4, 2]], ['gate', 'sorei', [2.4, 1.8, 13]], ['gate', 'hoshimi', [2.4, 1.8, 13]],
  ['house', 'machiya', [8, 7.6, 10]], ['house', 'kura', [7, 7.6, 9]], ['house', 'yashiki', [14, 6.4, 11]], ['house', 'temple', [18, 9, 14]],
  ['wall', 'neribei', [6, 2.4, 0.6]],
  ['wall', 'sumine', [1.7, 7.3, 6.8]], ['board', 'warboard', [4, 3.3, 0.5]], ['banner', 'sorei', [0.6, 8.3, 0.6]],
];

describe('P2 looks', () => {
  it('draws every look of the west, each different from its kind without a look, standing on the ground', () => {
    for (const [kind, look, [w, h, d]] of WEST) {
      const min: [number, number, number] = [40, 9.7, 40];
      const max: [number, number, number] = [40 + w, 9.7 + h, 40 + d];
      // gate lintels hang in the air (the generator puts them on the piers): lift them
      if (kind === 'gate' && h < 3) { min[1] += 5; max[1] += 5; }
      const m = townModel(P(kind, min, max, look, 's'), flat, 7, [60, 80]);
      expect(m, `${kind}/${look}`).not.toBeNull();
      expect(count(m!), `${kind}/${look}`).toBeGreaterThan(100);
      const plain = townModel(P(kind, min, max, undefined, 's'), flat, 7, [60, 80])!;
      expect(Array.from(m!.grid.data).join() === Array.from(plain.grid.data).join(), `${kind}/${look} differs`).toBe(false);
      if (kind !== 'gate' || h >= 3) {
        const pts = [[w / 2, d / 2], [0.1, 0.1], [0.2, d / 2], [w / 2, 0.2]];
        expect(pts.some(([a, b]) => filledAt(m!, min[0] + a, 9.9, min[2] + b)), `${kind}/${look} grounded`).toBe(true);
      }
    }
  });

  it('an unknown look falls back to the kind model', () => {
    for (const kind of ['house', 'tower', 'gate', 'wall', 'board', 'banner']) {
      const p = P(kind, [40, 10, 40], [48, 16, 47], 'no-such-look', 's');
      const m = townModel(p, flat, 3, [60, 80]);
      const plain = townModel(P(kind, [40, 10, 40], [48, 16, 47], undefined, 's'), flat, 3, [60, 80]);
      expect(Array.from(m!.grid.data).join()).toBe(Array.from(plain!.grid.data).join());
    }
  });

  it('the bell tower keeps the bell and the spire within reach of its box', () => {
    const m = townModel(P('tower', [40, 9.7, 40], [49, 44, 49], 'belltower'), flat, 1, [60, 80])!;
    // the spire's top near the box top, the shaft solid at the foot
    expect(filledAt(m, 44.5, 43.5, 44.5)).toBe(true);
    expect(filledAt(m, 40.1, 12, 40.1)).toBe(true);
  });
});
