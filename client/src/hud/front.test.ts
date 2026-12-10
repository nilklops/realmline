import { describe, expect, it } from 'vitest';
import { FXT } from '../master';
import { FrontMap, drawFront } from './front';
import { type MarkCtx, type MiniView, countFront } from './minimap';

const F = FXT.front;

/** n bodies in a ring of radius r around (x, z) */
function blob(f: FrontMap, x: number, z: number, n: number, ally: boolean, r = 3): void {
  for (let i = 0; i < n; i++) f.add(x + r * Math.cos(i), z + r * Math.sin(i), ally);
}

describe('front indicator', () => {
  it('tunables', () => {
    expect(F).toEqual({ update_ms: 500, cell_m: 16, r_m: 25, min_each: 2, marks: 4, group_r_m: 20, group_min: 3, pulse_ms: 1200 });
  });

  it('a clash where both sides stand within r_m; none where only one side is', () => {
    const f = new FrontMap(400);
    f.begin();
    blob(f, 100, 100, 6, true);
    blob(f, 115, 100, 5, false);
    blob(f, 300, 300, 8, true); // allies alone
    blob(f, 300, 60, 8, false); // enemies alone
    f.finish();
    expect(f.nMarks).toBe(1);
    const m = f.marks[0];
    expect(m.score).toBe(5);
    expect(Math.hypot(m.x - 107, m.z - 100)).toBeLessThan(12);
  });

  it('min_each of each side: one lone enemy near a group is no clash', () => {
    const f = new FrontMap(400);
    f.begin();
    blob(f, 100, 100, 6, true);
    f.add(110, 100, false);
    f.finish();
    expect(f.nMarks).toBe(0);
  });

  it('separate fights give separate marks, strongest first, at most `marks`, never two within r_m', () => {
    const f = new FrontMap(800);
    f.begin();
    const spots = [[100, 100, 3], [400, 100, 7], [100, 500, 4], [600, 600, 2], [700, 200, 5], [400, 700, 6]];
    for (const [x, z, n] of spots) {
      blob(f, x, z, n, true);
      blob(f, x + 10, z, n, false);
    }
    f.finish();
    expect(f.nMarks).toBe(F.marks);
    expect(f.marks.slice(0, f.nMarks).map((m) => m.score)).toEqual([7, 6, 5, 4]);
    for (let a = 0; a < f.nMarks; a++) for (let b = a + 1; b < f.nMarks; b++) expect(Math.hypot(f.marks[a].x - f.marks[b].x, f.marks[a].z - f.marks[b].z)).toBeGreaterThanOrEqual(F.r_m);
  });

  it('one long melee is one mark, not a mark per cell', () => {
    const f = new FrontMap(400);
    f.begin();
    for (let x = 100; x <= 140; x += 4) {
      f.add(x, 100, true);
      f.add(x, 108, false);
    }
    f.finish();
    expect(f.nMarks).toBeLessThanOrEqual(2);
    expect(f.nMarks).toBeGreaterThanOrEqual(1);
  });

  it('the largest ally group: its centre, head count and the way to the nearest clash', () => {
    const f = new FrontMap(400);
    f.begin();
    blob(f, 200, 300, 9, true, 4); // the main body, waiting
    blob(f, 200, 150, 3, true);
    blob(f, 210, 150, 3, false); // a skirmish north of it
    f.add(50, 50, true);
    f.finish();
    expect(f.group.n).toBe(9);
    expect(Math.hypot(f.group.x - 200, f.group.z - 300)).toBeLessThan(2);
    expect(f.group.dz).toBeLessThan(-0.9); // toward smaller z (up the map)
    expect(f.nMarks).toBe(1);
  });

  it('no group under group_min; no arrow without a clash', () => {
    const f = new FrontMap(400);
    f.begin();
    blob(f, 100, 100, 2, true);
    f.finish();
    expect(f.group.n).toBe(0);
    f.begin();
    blob(f, 100, 100, 5, true);
    f.finish();
    expect(f.group).toMatchObject({ n: 5, dx: 0, dz: 0 });
  });

  it('a new count forgets the old one; the marks array is reused', () => {
    const f = new FrontMap(400);
    const marks = f.marks, m0 = f.marks[0];
    f.begin();
    blob(f, 100, 100, 4, true);
    blob(f, 110, 100, 4, false);
    f.finish();
    expect(f.nMarks).toBe(1);
    f.begin();
    f.finish();
    expect(f.nMarks).toBe(0);
    expect(f.marks).toBe(marks);
    expect(f.marks[0]).toBe(m0);
  });

  it('countFront: me and living allies, living enemies in sight and radar contacts; not dummies or the dead', () => {
    const f = new FrontMap(400);
    const e = (x: number, team: number, dead = false, dummy = false) => ({ x, z: 100, team, dead, dummy });
    const v: MiniView = {
      self: { x: 100, z: 100, yaw: 0 },
      entities: [e(102, 0), e(104, 0, true), e(106, 1), e(108, 1, false, true), e(103, 2)],
      buildings: [],
      radarDots: [{ x: 110, z: 100, team: 1, summon: false, alpha: 1 }],
    };
    countFront(f, v, 0);
    expect(f.nMarks).toBe(1); // 2 allies (me and one) and 2 enemies (one seen, one radar)
    v.radarDots = [];
    countFront(f, v, 0);
    expect(f.nMarks).toBe(0);
  });

  it('drawFront: a ring and crossed strokes per mark, a group ring and arrow; alpha restored', () => {
    const f = new FrontMap(400);
    f.begin();
    blob(f, 200, 300, 6, true);
    blob(f, 200, 150, 3, true);
    blob(f, 210, 150, 3, false);
    f.finish();
    const calls: string[] = [];
    const ctx = {
      fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
      beginPath: () => calls.push('begin'), moveTo: () => calls.push('moveTo'), lineTo: () => calls.push('lineTo'), closePath: () => calls.push('close'),
      rect: () => calls.push('rect'), arc: () => calls.push('arc'), fill: () => calls.push('fill'), stroke: () => calls.push('stroke'),
    } as unknown as MarkCtx;
    drawFront(ctx, f, 432, 400, 300, '#3a7bff');
    expect(calls.filter((c) => c === 'arc').length).toBe(3); // the clash disc and ring, the group ring
    expect(calls).toContain('fill'); // the arrow head
    expect(ctx.globalAlpha).toBe(1);
  });
});
