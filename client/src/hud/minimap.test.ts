import { describe, expect, it } from 'vitest';
import type { BuildingJSON } from '../protocol';
import { fakeParent } from '../fakedom';
import { RADAR_FILL_ALPHA, bigToggle, RADAR_RIM_ALPHA, RADAR_RIM_DARK_ALPHA, buildingAnnotations, cellLabel, placeAnnotation, cellOf8, decodeRows, drawActorMark, drawMarks, drawRadarLayer, encodeRows, type MarkCtx, type MiniView, worldToMap } from './minimap';

/** a canvas context that records the path points of each fill */
function recorder() {
  const calls: string[] = [];
  const pts: [number, number][] = [];
  const ctx: MarkCtx = {
    fillStyle: '', strokeStyle: '', lineWidth: 0, globalAlpha: 1,
    beginPath: () => { calls.push('begin'); pts.length = 0; },
    moveTo: (x, y) => { calls.push('moveTo'); pts.push([x, y]); },
    lineTo: (x, y) => { calls.push('lineTo'); pts.push([x, y]); },
    closePath: () => calls.push('close'),
    rect: (x, y, w, h) => { calls.push('rect'); pts.push([x, y], [x + w, y + h]); },
    fill: () => calls.push('fill'),
    stroke: () => calls.push('stroke'),
    arc: (x, y, r) => { calls.push('arc'); pts.push([x, y], [r, r]); },
  };
  return { ctx, calls, pts };
}

describe('minimap', () => {
  it('puts world (125,125) in 8×8 cell (4,4) on the 250 m map', () => {
    expect(cellOf8(125, 125, 250)).toEqual([4, 4]);
  });

  it('maps the corners and clamps the far edge into the last cell', () => {
    expect(cellOf8(0, 0, 250)).toEqual([0, 0]);
    expect(cellOf8(31.24, 31.26, 250)).toEqual([0, 1]);
    expect(cellOf8(250, 250, 250)).toEqual([7, 7]);
    expect(cellOf8(-3, 260, 250)).toEqual([0, 7]);
  });

  it('labels cells with a row kana and a column number', () => {
    expect(cellLabel(0, 0)).toBe('い1');
    expect(cellLabel(4, 4)).toBe('ほ5');
    expect(cellLabel(7, 7)).toBe('ち8');
  });

  it('maps x right and z down onto the image', () => {
    expect(worldToMap(125, 62.5, 250, 200)).toEqual([100, 50]);
  });

  it('decodes the territory run lengths (v, n pairs per z row)', () => {
    const g = decodeRows([[0, 2, 1, 1, 3, 1], [2, 4]], 4);
    expect([...g]).toEqual([0, 0, 1, 3, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(encodeRows(g, 4)).toEqual([[0, 2, 1, 1, 3, 1], [2, 4], [0, 4], [0, 4]]);
  });

  it('draws a summon as a diamond, unlike the infantry triangle (A) and square (B)', () => {
    const e = { x: 0, z: 0, team: 1, dead: false, dummy: false };
    const sq = recorder();
    drawActorMark(sq.ctx, 50, 50, e, 0);
    expect(sq.calls).toContain('rect');
    const tri = recorder();
    drawActorMark(tri.ctx, 50, 50, { ...e, team: 0 }, 0);
    expect(tri.calls.filter((c) => c === 'moveTo' || c === 'lineTo').length).toBe(3);
    for (const team of [0, 1]) {
      const d = recorder();
      drawActorMark(d.ctx, 50, 50, { ...e, team, summon: true }, 0);
      expect(d.calls).not.toContain('rect');
      expect(d.calls).toContain('fill');
      // four corners straight above, right, below and left of the centre, bigger than a player mark
      expect(d.pts.length).toBe(4);
      const [top, right, bottom, left] = d.pts;
      expect(top[0]).toBe(50);
      expect(bottom[0]).toBe(50);
      expect(right[1]).toBe(50);
      expect(left[1]).toBe(50);
      expect(right[0] - 50).toBeGreaterThan(6.5);
      expect(50 - top[1]).toBeGreaterThan(6.5);
    }
  });

  it('draws a hollow (radar-only) mark as a team-coloured outline with no fill', () => {
    for (const summon of [false, true]) {
      const h = recorder();
      drawActorMark(h.ctx, 50, 50, { x: 0, z: 0, team: 1, dead: false, dummy: false, summon }, 0, 1, true);
      expect(h.calls).toContain('stroke');
      expect(h.calls).not.toContain('fill');
      expect(h.ctx.lineWidth).toBe(2);
      expect(h.ctx.strokeStyle).toBe(h.ctx.fillStyle);
    }
  });

  it('draws the radar circles as one faint team-coloured layer and restores the alpha', () => {
    const r = recorder();
    const alphas: number[] = [];
    let a = 1;
    Object.defineProperty(r.ctx, 'globalAlpha', { get: () => a, set: (v: number) => { a = v; alphas.push(v); } });
    drawRadarLayer(r.ctx, [{ x: 125, z: 125, r: 20 }, { x: 0, z: 250, r: 46.875 }], 250, 500, 0);
    // two arcs for the fill, two for the rim (these circles do not overlap, so each keeps its whole rim)
    expect(r.calls.filter((c) => c === 'arc').length).toBe(4);
    // circle centres and radii are scaled onto the image
    // (the rim path, recorded last) each circle: a moveTo onto its rim, then the arc (centre, radius)
    expect(r.pts[0]).toEqual([290, 250]);
    expect(r.pts[1]).toEqual([250, 250]);
    expect(r.pts[2]).toEqual([40, 40]);
    expect(alphas).toEqual([RADAR_FILL_ALPHA, RADAR_RIM_DARK_ALPHA, RADAR_RIM_ALPHA, 1]);
    // strong enough to read over the own territory colour and bright ground, still a light fill
    expect(RADAR_FILL_ALPHA).toBeGreaterThanOrEqual(0.12);
    expect(RADAR_FILL_ALPHA).toBeLessThanOrEqual(0.25);
    expect(RADAR_RIM_ALPHA).toBeGreaterThanOrEqual(0.6);
    expect(r.calls.indexOf('fill')).toBeLessThan(r.calls.indexOf('stroke'));
    expect(r.calls.filter((c) => c === 'stroke').length).toBe(2);
  });

  it('draws radar circles before buildings, and radar dots after actors and before self', () => {
    const log: string[] = [];
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get: (t, k) => (k in t ? t[k] : (...args: unknown[]) => { log.push(`${String(k)}(${args.join(',')})`); }),
      set: (t, k, val) => { t[k] = val; log.push(`${String(k)}=${val}`); return true; },
    }) as unknown as CanvasRenderingContext2D;
    const b: BuildingJSON = { id: 1, type: 'territory_tower', team: 1, hp: 50, maxHp: 100, x: 100, y: 0, z: 100, rot: 0, done: true, doneAtMs: 0, owner: 2 };
    const v: MiniView = {
      self: { x: 10, z: 10, yaw: 0 },
      entities: [{ x: 50, z: 50, team: 1, dead: false, dummy: false }],
      buildings: [b],
      radar: [{ x: 125, z: 125, r: 20 }],
      radarDots: [{ x: 200, z: 200, team: 1, summon: false, alpha: 0.42 }],
      serverNow: 0,
    };
    drawMarks(ctx, v, { W: 250, S: 250, myTeam: 0, bases: [[20, 20], [230, 230]], nodes: [], big: false });
    const circle = log.indexOf('arc(125,125,20,0,6.283185307179586)');
    const building = log.findIndex((l) => l.startsWith('fillRect('));
    const actor = log.findIndex((l) => l.startsWith('rect(44.8,44.8'));
    const dot = log.indexOf('globalAlpha=0.42');
    const self = log.findIndex((l) => l.startsWith('translate('));
    expect(circle).toBeGreaterThanOrEqual(0);
    expect(circle).toBeLessThan(building);
    expect(building).toBeLessThan(actor);
    expect(actor).toBeLessThan(dot);
    expect(dot).toBeLessThan(self);
    // the dot is hollow: drawn without a fill between its alpha and the alpha reset
    const reset = log.indexOf('globalAlpha=1', dot);
    expect(log.slice(dot, reset)).not.toContain('fill()');
    expect(log.slice(dot, reset)).toContain('stroke()');
    // small map: no age label or HP bar text
    expect(log.some((l) => l.startsWith('fillText(') && l.includes('前'))).toBe(false);
  });

  it('annotates only remembered enemy buildings, and only on the big map', () => {
    const b: BuildingJSON = { id: 1, type: 'wall', team: 1, hp: 30, maxHp: 120, x: 0, y: 0, z: 0, rot: 0, done: true, doneAtMs: 0, owner: 2, seenAtMs: 5000 };
    expect(buildingAnnotations(b, 0, 80000, true)).toEqual({ hp: 0.25, label: '1分前' });
    expect(buildingAnnotations(b, 0, 20000, true)).toEqual({ hp: 0.25, label: '15秒前' });
    // seen within 10 s: the bar but no label
    expect(buildingAnnotations(b, 0, 14000, true)).toEqual({ hp: 0.25 });
    expect(buildingAnnotations(b, 0, 80000, false)).toEqual({});
    expect(buildingAnnotations({ ...b, seenAtMs: undefined }, 0, 80000, true)).toEqual({});
    expect(buildingAnnotations({ ...b, team: 0 }, 0, 80000, true)).toEqual({});
    // a remembered enemy construction: the age label, but no HP bar
    expect(buildingAnnotations({ ...b, done: false }, 0, 80000, true)).toEqual({ label: '1分前' });
    expect(buildingAnnotations({ ...b, done: false }, 0, 14000, true)).toEqual({});
    // own constructions: nothing
    expect(buildingAnnotations({ ...b, done: false, team: 0, seenAtMs: undefined }, 0, 80000, true)).toEqual({});
  });

  it('places annotations below, else above, else skips, never over a base disc or another block', () => {
    // free: below the mark
    expect(placeAnnotation(100, 100, 6, 30, 20, [], [])).toEqual({ x: 85, y: 108, w: 30, h: 20 });
    // a base disc right under the building: goes above
    const above = placeAnnotation(100, 100, 6, 30, 20, [[100, 125]], []);
    expect(above).toEqual({ x: 85, y: 72, w: 30, h: 20 });
    // a block already below and a base above: skipped
    expect(placeAnnotation(100, 100, 6, 30, 20, [[100, 75]], [{ x: 90, y: 110, w: 30, h: 20 }])).toBeNull();
  });

  it('draws the age label on the big map', () => {
    const log: string[] = [];
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get: (t, k) => (k in t ? t[k] : (...args: unknown[]) => { log.push(`${String(k)}(${args.join(',')})`); }),
      set: (t, k, val) => { t[k] = val; return true; },
    }) as unknown as CanvasRenderingContext2D;
    const b: BuildingJSON = { id: 1, type: 'wall', team: 1, hp: 30, maxHp: 120, x: 100, y: 0, z: 100, rot: 0, done: true, doneAtMs: 0, owner: 2, seenAtMs: 5000 };
    drawMarks(ctx, { self: null, entities: [], buildings: [b], serverNow: 80000 }, { W: 250, S: 250, myTeam: 0, bases: [], nodes: [], big: true });
    expect(log.some((l) => l.startsWith('fillText(1分前'))).toBe(true);
  });
});

describe('big map host', () => {
  it('big map moves to the host and back', () => {
    const { doc } = fakeParent();
    const region = doc.createElement('div'), host = doc.createElement('div'), root = doc.createElement('div');
    region.appendChild(root);
    const H = (e: unknown) => e as HTMLElement;
    bigToggle(H(root), H(region), H(host), true);
    expect(root.parent).toBe(host);
    expect(root.classList.contains('big')).toBe(true);
    bigToggle(H(root), H(region), H(host), false);
    expect(root.parent).toBe(region);
    expect(root.classList.contains('big')).toBe(false);
  });
});
