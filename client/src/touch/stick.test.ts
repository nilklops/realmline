import { describe, expect, it } from 'vitest';
import { stickKeys } from './stick';

describe('stickKeys', () => {
  it('straight up is W', () => expect(stickKeys(0, -1)).toEqual(['KeyW']));
  it('up-right is W+D', () => expect(stickKeys(0.7, -0.7)).toEqual(['KeyW', 'KeyD']));
  it('inside the dead zone is nothing', () => {
    expect(stickKeys(0.1, 0.1)).toEqual([]);
    expect(stickKeys(0, 0)).toEqual([]);
    expect(stickKeys(0.2, 0)).toEqual([]);
  });

  it('all 8 sectors (x right +, y down +)', () => {
    const c = Math.SQRT1_2;
    const want: [number, number, string[]][] = [
      [0, -1, ['KeyW']],
      [c, -c, ['KeyW', 'KeyD']],
      [1, 0, ['KeyD']],
      [c, c, ['KeyS', 'KeyD']],
      [0, 1, ['KeyS']],
      [-c, c, ['KeyA', 'KeyS']],
      [-1, 0, ['KeyA']],
      [-c, -c, ['KeyW', 'KeyA']],
    ];
    for (const [x, y, keys] of want) expect(stickKeys(x, y), `${x},${y}`).toEqual(keys);
  });

  it('each sector is 45° wide around its direction', () => {
    const at = (deg: number, r = 0.8) => {
      const a = (deg * Math.PI) / 180; // 0° = right, 90° = down
      return stickKeys(Math.cos(a) * r, Math.sin(a) * r);
    };
    expect(at(22)).toEqual(['KeyD']);
    expect(at(23)).toEqual(['KeyS', 'KeyD']);
    expect(at(-22)).toEqual(['KeyD']);
    expect(at(-23)).toEqual(['KeyW', 'KeyD']);
    expect(at(-67)).toEqual(['KeyW', 'KeyD']);
    expect(at(-68)).toEqual(['KeyW']);
    expect(at(180)).toEqual(['KeyA']);
    expect(at(158)).toEqual(['KeyA']);
    expect(at(157)).toEqual(['KeyA', 'KeyS']);
  });

  it('the dead zone is a parameter; beyond the rim is still full', () => {
    expect(stickKeys(0.3, 0, 0.5)).toEqual([]);
    expect(stickKeys(0.3, 0)).toEqual(['KeyD']);
    expect(stickKeys(0, 5)).toEqual(['KeyS']);
  });
});
