import { describe, expect, it } from 'vitest';
import { skill } from './master';
import { ProjEndLog, hitCueFor, hitSourcePos } from './hitsrc';

describe('hit direction and clock', () => {
  it('a projectile skill takes the projEnd position over the source', () => {
    expect(hitSourcePos(skill('fire_bolt'), [0, 0, -20], [0.5, 1, -1])).toEqual([0.5, 1, -1]);
    expect(hitSourcePos(skill('basic_melee'), [0, 0, -2], [0.5, 1, -1])).toEqual([0, 0, -2]);
    expect(hitSourcePos(skill('fire_bolt'), [0, 0, -20], null)).toEqual([0, 0, -20]);
  });
  it('the projEnd log matches dst, 1.5 m and 200 ms', () => {
    const L = new ProjEndLog();
    L.add(7, [1, 1, 0], 1000);
    expect(L.near(7, [0, 0, 0], 1150)).toEqual([1, 1, 0]);
    expect(L.near(7, [0, 0, 0], 1300)).toBeNull();
    expect(L.near(8, [0, 0, 0], 1100)).toBeNull();
    expect(L.near(7, [5, 0, 0], 1100)).toBeNull();
  });
  it('self hits use performance.now, remote hits the server clock (drawT domain)', () => {
    expect(hitCueFor(true, 1000, 5e6, [0, 0, -2], 1).due).toBe(1000);
    expect(hitCueFor(false, 1000, 5e6, [0, 0, -2], 1).due).toBe(5e6);
    expect(hitCueFor(false, 1000, 5e6, [3, 0, -2], 1)).toMatchObject({ fromX: 3, fromZ: -2, tier: 1 });
  });
});
