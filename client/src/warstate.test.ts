// Restoring the scene from the join state after a rejoin: every war-layer
// message the server sends a (re)joiner is applied, and boxes replace the
// Wasm box set exactly.
import { describe, expect, it } from 'vitest';
import { WarState } from './warstate';

const boxes1 = [
  { min: [1, 2, 3], max: [4, 5, 6], id: 2147483648 },
  { min: [10.100000381469727, 0, 0], max: [12, 3, 2], id: 805306369 },
];

function sink() {
  const calls: Float32Array[] = [];
  return { calls, simSetBoxes: (b: Float32Array) => (calls.push(b), null) };
}

describe('war state', () => {
  it('restores war, territory, boxes, buildings, econ and offers from the join messages', () => {
    const s = new WarState(256);
    const sim = sink();
    s.setSelf(5, 0);
    const msgs: { t: string; [k: string]: unknown }[] = [
      { t: 'war', phase: 'active', phaseUntilMs: 400000, nowMs: 100000, gauge: [9000, 8000], area: [0.2, 0.25], players: [5, 5], need: 5 },
      { t: 'territory', grid: 256, area: [0.2, 0.25], rows: Array.from({ length: 256 }, (_, j) => (j === 3 ? [0, 10, 1, 5, 3, 1, 0, 240] : [0, 256])) },
      { t: 'boxes', boxes: boxes1 },
      { t: 'buildings', list: [{ id: 805306369, type: 'scaffold', team: 0, hp: 500, maxHp: 500, x: 11, y: 0, z: 1, rot: 0, done: true, doneAtMs: 1, owner: 5 }] },
      { t: 'econ', held: 12, budget: 54, warehouse: 30 },
      { t: 'tradeOffer', req: 'r1', from: 9, n: 4 },
    ];
    for (const m of msgs) expect(s.apply(m, sim), m.t).toBe(true);
    expect(s.war?.phase).toBe('active');
    expect(s.territory![3 * 256 + 10]).toBe(1);
    expect(s.territory![3 * 256 + 15]).toBe(3);
    expect(s.buildings.map((b) => b.id)).toEqual([805306369]);
    expect(s.econ).toEqual({ held: 12, budget: 54, warehouse: 30 });
    expect(s.offers).toEqual([{ req: 'r1', from: 9, n: 4 }]);
    expect(s.placedByMe.scaffold).toBe(1);
    expect(sim.calls.length).toBe(1);
    expect([...sim.calls[0]]).toEqual([1, 2, 3, 4, 5, 6, 2147483648, 10.100000381469727, 0, 0, 12, 3, 2, 805306369].map(Math.fround));
    expect(s.boxes).toEqual(boxes1);
  });

  it('keeps the node reserves from nodes{left} and forgets them on reset', () => {
    const s = new WarState(256);
    expect(s.apply({ t: 'nodes', left: { c1: 120, c2: 0 } }, sink())).toBe(true);
    expect(s.nodeLeft).toEqual({ c1: 120, c2: 0 });
    s.apply({ t: 'nodes', left: { c1: 119, c2: 0 } }, sink());
    expect(s.nodeLeft.c1).toBe(119);
    s.reset();
    expect(s.nodeLeft).toEqual({});
  });

  it('replaces the whole box set on every boxes message', () => {
    const s = new WarState(256);
    const sim = sink();
    s.apply({ t: 'boxes', boxes: boxes1 }, sim);
    s.apply({ t: 'boxes', boxes: [boxes1[0]] }, sim);
    expect(sim.calls[1].length).toBe(7);
    expect(s.boxes).toEqual([boxes1[0]]);
  });

  it('keep: holds the first boxes (the map props) and replaces only the rest (M11)', () => {
    const s = new WarState(256);
    const sim = sink();
    s.apply({ t: 'boxes', boxes: boxes1 }, sim);
    const extra = { min: [9, 0, 9], max: [10, 1, 10], id: 7 };
    s.apply({ t: 'boxes', keep: 1, boxes: [extra] }, sim);
    expect(s.boxes).toEqual([boxes1[0], extra]);
    expect(sim.calls[1].length).toBe(14);
    s.apply({ t: 'boxes', keep: 1, boxes: [] }, sim);
    expect(s.boxes).toEqual([boxes1[0]]);
  });

  it('keeps several offers from one sender, keyed by (from, req)', () => {
    const s = new WarState(256);
    s.apply({ t: 'tradeOffer', req: 'a', from: 1, n: 2 }, sink());
    s.apply({ t: 'tradeOffer', req: 'b', from: 1, n: 5 }, sink());
    s.apply({ t: 'tradeOffer', req: 'a', from: 1, n: 2 }, sink()); // a repeat replaces, not duplicates
    expect(s.offers.map((o) => o.req).sort()).toEqual(['a', 'b']);
    expect(s.takeOffer('a', 1)?.n).toBe(2);
    expect(s.offers.map((o) => o.req)).toEqual(['b']);
  });

  it('drops answered offers and forgets everything on reset', () => {
    const s = new WarState(256);
    s.apply({ t: 'tradeOffer', req: 'a', from: 1, n: 2 }, sink());
    s.apply({ t: 'tradeOffer', req: 'b', from: 2, n: 3 }, sink());
    s.takeOffer('a', 1);
    expect(s.offers.map((o) => o.req)).toEqual(['b']);
    s.reset();
    expect(s.offers).toEqual([]);
    expect(s.war).toBeNull();
    expect(s.buildings).toEqual([]);
  });

  it('counts my placements for this war only', () => {
    const s = new WarState(256);
    s.setSelf(5, 1);
    const b = (id: number, owner: number, type = 'scaffold', team = 1) => ({ id, type, team, hp: 1, maxHp: 1, x: 0, y: 0, z: 0, rot: 0, done: false, doneAtMs: 0, owner });
    s.apply({ t: 'buildings', list: [b(1, 5), b(2, 6, 'spirit_gate'), b(3, 6, 'spirit_gate', 0)] }, sink());
    s.apply({ t: 'buildings', list: [] }, sink()); // destroyed: still placed this war
    expect(s.placedByMe.scaffold).toBe(1);
    expect(s.placedByTeam.spirit_gate).toBe(1);
    s.apply({ t: 'war', phase: 'queue', phaseUntilMs: 0, nowMs: 0, gauge: [10000, 10000], area: [0, 0], players: [0, 0], need: 5 }, sink());
    expect(s.placedByMe.scaffold ?? 0).toBe(0);
  });
});
