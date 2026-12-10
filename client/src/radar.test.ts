import { describe, expect, it } from 'vitest';
import { RadarDots, SNAPSHOT_FRESH_MS, ageLabel, inCircles, outerRim, mergeRadar, radarAlpha, radarCircles, structureCircles } from './radar';
import type { BuildingJSON, RadarMsg } from './protocol';

const msg = (full: boolean, ...ids: number[]): RadarMsg => ({ t: 'radar', full, list: ids.map((id) => ({ id, x: id, z: id * 2 })) });
const bld = (o: Partial<BuildingJSON>): BuildingJSON => ({
  id: 1, type: 'territory_tower', team: 1, hp: 1, maxHp: 1, x: 10, y: 0, z: 20, rot: 0, done: true, doneAtMs: 0, owner: 0, ...o,
});

describe('RadarDots', () => {
  it('full replaces everything', () => {
    const r = new RadarDots();
    r.apply(msg(true, 1, 2), 0);
    r.apply(msg(true, 3), 100);
    expect(r.list(100).map((d) => d.id)).toEqual([3]);
  });
  it('partial demotes missing near dots to far, keeping position and at', () => {
    const r = new RadarDots();
    r.apply(msg(true, 1, 2), 0);
    r.apply(msg(false, 2), 1000);
    const d = r.list(1000);
    const d1 = d.find((x) => x.id === 1)!, d2 = d.find((x) => x.id === 2)!;
    expect(d1).toMatchObject({ far: true, x: 1, z: 2, at: 0 });
    expect(d2).toMatchObject({ far: false, at: 1000 });
  });
  it('a far dot is untouched by later partials', () => {
    const r = new RadarDots();
    r.apply(msg(true, 1), 0);
    r.apply(msg(false, 2), 1000);
    r.apply(msg(false, 2), 2000);
    expect(r.list(2000).find((x) => x.id === 1)).toMatchObject({ far: true, at: 0 });
  });
  it('expires after 6 s and reset clears', () => {
    const r = new RadarDots();
    r.apply(msg(true, 1), 0);
    expect(r.list(6000)).toHaveLength(1);
    expect(r.list(6001)).toHaveLength(0);
    r.apply(msg(true, 1), 7000);
    r.reset();
    expect(r.list(7000)).toHaveLength(0);
  });
  it('a full list keeps the server far flag (f): far contacts fade from receipt, no near flash', () => {
    const r = new RadarDots();
    r.apply({ t: 'radar', full: true, list: [{ id: 1, x: 0, z: 0, f: true }, { id: 2, x: 0, z: 0 }] }, 0);
    const d = r.list(0);
    expect(d.find((x) => x.id === 1)).toMatchObject({ far: true, at: 0 });
    expect(d.find((x) => x.id === 2)).toMatchObject({ far: false });
    expect(radarAlpha(d.find((x) => x.id === 1)!, 0)).toBe(1);
    expect(radarAlpha(d.find((x) => x.id === 1)!, 3000)).toBeCloseTo(0.7, 9);
  });
  it('partial: a dropped near dot outside every building/base circle is removed, inside one it turns far', () => {
    const r = new RadarDots();
    // dot 1 is 50 m from the circle, dot 2 inside it, dot 3 is far already
    r.apply({ t: 'radar', full: true, list: [{ id: 1, x: 52, z: 4 }, { id: 2, x: 2, z: 4 }, { id: 3, x: 90, z: 6, f: true }] }, 0);
    const cover = [{ x: 2, z: 4, r: 1 }];
    r.apply(msg(false), 200, cover);
    const d = r.list(200);
    expect(d.map((x) => x.id).sort()).toEqual([2, 3]);
    expect(d.find((x) => x.id === 2)).toMatchObject({ far: true, at: 0 });
    // a far dot is never dropped by a partial, even outside the cover
    expect(d.find((x) => x.id === 3)).toMatchObject({ far: true });
    // with no building/base circles at all (practice), the near dot simply goes
    const p = new RadarDots();
    p.apply(msg(true, 1), 0);
    p.apply(msg(false), 200, []);
    expect(p.list(200)).toHaveLength(0);
  });
  it('inCircles grows the radius by the slack', () => {
    expect(inCircles(0, 12, [{ x: 0, z: 0, r: 10 }])).toBe(false);
    expect(inCircles(0, 12, [{ x: 0, z: 0, r: 10 }], 4)).toBe(true);
    expect(inCircles(0, 0, [])).toBe(false);
  });
  it('carries the summon flag', () => {
    const r = new RadarDots();
    r.apply({ t: 'radar', full: true, list: [{ id: 5, x: 0, z: 0, s: true }] }, 0);
    expect(r.list(0)[0].summon).toBe(true);
  });
});

describe('radarAlpha', () => {
  const dot = { id: 1, x: 0, z: 0, summon: false, at: 0 };
  it('1 near, fades far, floors at 0.35', () => {
    expect(radarAlpha({ ...dot, far: false }, 5000)).toBe(1);
    expect(radarAlpha({ ...dot, far: true }, 5000)).toBeCloseTo(0.5, 9);
    expect(radarAlpha({ ...dot, far: true }, 9000)).toBe(0.35);
  });
});

describe('ageLabel', () => {
  it('formats', () => {
    expect(ageLabel(10000)).toBeNull();
    expect(ageLabel(10001)).toBe('10秒前');
    expect(ageLabel(59999)).toBe('59秒前');
    expect(ageLabel(125000)).toBe('2分前');
  });
});

describe('radarCircles', () => {
  it('walls, unfinished and enemy buildings give no circle', () => {
    const c = radarCircles([], [bld({ type: 'wall' }), bld({ done: false }), bld({ team: 2 })], 1, [0, 0], 250);
    expect(c).toHaveLength(1); // base only
  });
  it('tower and base are 46.875 on a 250 m map', () => {
    const c = radarCircles([], [bld({})], 1, [5, 6], 250);
    expect(c).toEqual([{ x: 10, z: 20, r: 46.875 }, { x: 5, z: 6, r: 46.875 }]);
  });
  it('no base (practice, or the map names none): no base circle and no building circles', () => {
    expect(radarCircles([{ x: 1, z: 2 }], [bld({})], 1, null, 250)).toEqual([{ x: 1, z: 2, r: 20 }]);
    expect(structureCircles([bld({})], 1, null, 250)).toEqual([]);
    expect(structureCircles([bld({})], 1, [5, 6], 250)).toEqual([{ x: 10, z: 20, r: 46.875 }, { x: 5, z: 6, r: 46.875 }]);
  });
  it('allies give r 20', () => {
    const c = radarCircles([{ x: 1, z: 2 }, { x: 3, z: 4 }], [], 1, [0, 0], 250);
    expect(c.slice(0, 2)).toEqual([{ x: 1, z: 2, r: 20 }, { x: 3, z: 4, r: 20 }]);
  });
});

describe('mergeRadar', () => {
  const d = (id: number) => ({ id, x: 0, z: 0, summon: false, far: false, at: 0 });
  it('drops a dot only for a remote seen in a snapshot within one interval', () => {
    const now = 10000;
    const seen = new Map([[1, now - 50], [2, now - SNAPSHOT_FRESH_MS - 1]]);
    // 1: fresh snapshot wins; 2: frozen remote (left snapshot range), the radar dot wins; 3: no remote
    expect(mergeRadar([d(1), d(2), d(3)], seen, now).map((x) => x.id)).toEqual([2, 3]);
  });
  it('the window covers one far replication interval (5 Hz)', () => {
    expect(SNAPSHOT_FRESH_MS).toBeGreaterThanOrEqual(200);
    expect(SNAPSHOT_FRESH_MS).toBeLessThan(500);
  });
});

describe('outerRim', () => {
  const len = (arcs: { from: number; to: number }[]) => arcs.reduce((s, a) => s + a.to - a.from, 0);
  it('a lone circle is its whole rim', () => {
    expect(outerRim([{ x: 0, z: 0, r: 5 }])).toEqual([{ x: 0, z: 0, r: 5, from: 0, to: Math.PI * 2 }]);
  });
  it('a circle inside another, or a duplicate, adds no rim', () => {
    expect(outerRim([{ x: 0, z: 0, r: 10 }, { x: 2, z: 0, r: 3 }])).toHaveLength(1);
    expect(outerRim([{ x: 0, z: 0, r: 10 }, { x: 0, z: 0, r: 10 }])).toHaveLength(1);
  });
  it('two equal circles one radius apart each lose the third of their rim inside the other', () => {
    const arcs = outerRim([{ x: 0, z: 0, r: 10 }, { x: 10, z: 0, r: 10 }]);
    const a = arcs.filter((x) => x.x === 0), b = arcs.filter((x) => x.x === 10);
    expect(len(a)).toBeCloseTo((Math.PI * 2 * 2) / 3, 9);
    expect(len(b)).toBeCloseTo((Math.PI * 2 * 2) / 3, 9);
    // circle a's rim facing +x (angle 0) is inside b, so no kept arc covers angle 0 strictly inside
    expect(a.some((x) => x.from < 0.01 && x.to > 0.01)).toBe(false);
    // the point at angle π (far side) is kept
    expect(a.some((x) => x.from <= Math.PI && x.to >= Math.PI)).toBe(true);
  });
  it('no rim point lies strictly inside another circle', () => {
    const cs = [{ x: 0, z: 0, r: 20 }, { x: 15, z: 5, r: 20 }, { x: 5, z: -18, r: 12 }, { x: 60, z: 0, r: 10 }];
    for (const a of outerRim(cs)) {
      for (let t = 0.05; t < 1; t += 0.1) {
        const ang = a.from + (a.to - a.from) * t, px = a.x + Math.cos(ang) * a.r, pz = a.z + Math.sin(ang) * a.r;
        for (const c of cs) if (c.x !== a.x || c.z !== a.z) expect(Math.hypot(px - c.x, pz - c.z)).toBeGreaterThan(c.r - 1e-6);
      }
    }
  });
});
