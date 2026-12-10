import { describe, expect, it } from 'vitest';
import { TEAM_COLOUR } from './hud/war';
import { VOX, type VoxGrid } from './voxlook';
import { BuildingModels, MODEL_HEIGHT_STEP_M, buildingVox, modelGrains, roofHeightM, syncBuilder } from './voxbuildings';
import { CAGE } from './crafting';
import { TUNING } from './master';
import { GATE_MEMBRANE, PILLAR_CRACK, SCAFFOLD_RGB, type ModelReplyMsg, type ModelRequest, buildModelArrays, modelJobRunner } from './voxbuildmodel';

const g = VOX.propGrain;
const TYPES = ['territory_tower', 'frontier_tower', 'guard_tower', 'wall', 'scaffold', 'siege_foundry', 'spirit_gate'] as const;
/** the kinds whose completed model is a solid block filling the box */
const BOX_TYPES = new Set<string>(['territory_tower', 'frontier_tower', 'guard_tower', 'wall', 'scaffold']);
const SIZE: Record<string, [number, number, number]> = {
  territory_tower: [6, 8.6, 6],
  frontier_tower: [4, 6.7, 4],
  guard_tower: [5, 7.5, 5],
  wall: [10, 3.6, 2],
  scaffold: [3, 1.7, 3],
  siege_foundry: [5, 4.5, 5],
  spirit_gate: [5, 5.5, 5],
};
const hex = (s: string) => parseInt(s.slice(1), 16);

/** filled grains per layer */
function layerFill(v: VoxGrid, y: number): number {
  let n = 0;
  for (let z = 0; z < v.sz; z++) for (let x = 0; x < v.sx; x++) if (v.get(x, y, z)) n++;
  return n;
}
/** height (m) of the highest layer that covers ≥ 90% of the footprint, counting up from the bottom */
function solidHeight(v: VoxGrid): number {
  let y = 0;
  while (y < v.sy && layerFill(v, y) >= 0.9 * v.sx * v.sz) y++;
  return y * g;
}
function bounds(v: VoxGrid, yMax = v.sy) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let z = 0; z < v.sz; z++)
    for (let y = 0; y < yMax; y++)
      for (let x = 0; x < v.sx; x++) {
        if (!v.get(x, y, z)) continue;
        const c = [x, y, z];
        for (let a = 0; a < 3; a++) {
          lo[a] = Math.min(lo[a], c[a] * g);
          hi[a] = Math.max(hi[a], (c[a] + 1) * g);
        }
      }
  return { lo, hi };
}
/** height (m) of the top of the built part: the highest layer holding a grain that is not the scaffold */
function builtTop(v: VoxGrid): number {
  for (let y = v.sy - 1; y >= 0; y--)
    for (let z = 0; z < v.sz; z++) for (let x = 0; x < v.sx; x++) if (v.get(x, y, z) && !SCAFFOLD_RGB.has(v.get(x, y, z))) return (y + 1) * g;
  return 0;
}
function has(v: VoxGrid, rgb: number): boolean {
  return v.data.includes(rgb);
}

describe('voxel buildings', { timeout: 60_000 }, () => {
  it('completed walls fill the collision box within 5 cm', () => {
    for (const size of [[10, 3.6, 2], [2, 3.2, 10]] as [number, number, number][]) {
      const v = buildingVox('wall', 0, size, 1);
      const ny = Math.round(size[1] / g);
      const { lo, hi } = bounds(v, ny);
      for (let a = 0; a < 3; a++) {
        expect(Math.abs(lo[a])).toBeLessThanOrEqual(0.05);
        expect(Math.abs(hi[a] - size[a])).toBeLessThanOrEqual(0.05);
      }
      expect(solidHeight(v)).toBeGreaterThanOrEqual(size[1] - 0.05);
      // merlons rise above the box, but no more than a metre, and never sideways out of it
      const all = bounds(v);
      expect(all.hi[1]).toBeGreaterThan(size[1]);
      expect(all.hi[1]).toBeLessThanOrEqual(size[1] + 1);
      expect(all.hi[0]).toBeLessThanOrEqual(size[0] + 0.05);
      expect(all.hi[2]).toBeLessThanOrEqual(size[2] + 0.05);
    }
  });

  it('every completed kind fills its box sides within 5 cm', () => {
    for (const t of ['territory_tower', 'frontier_tower', 'guard_tower', 'scaffold', 'mystery']) {
      const size = SIZE[t] ?? [3, 3, 3];
      const v = buildingVox(t, 1, size, 1);
      const { lo, hi } = bounds(v, Math.round(size[1] / g));
      for (let a = 0; a < 3; a++) {
        expect(Math.abs(lo[a]), t).toBeLessThanOrEqual(0.05);
        expect(Math.abs(hi[a] - size[a]), t).toBeLessThanOrEqual(0.05);
      }
    }
  });

  it('construction rises with progress', () => {
    for (const t of TYPES) {
      const size = SIZE[t];
      // a solid block rises as a whole; the open kinds (pillars, a gate) by their built top
      const height = BOX_TYPES.has(t) ? solidHeight : builtTop;
      const h = [0.3, 0.7, 1].map((p) => height(buildingVox(t, 0, size, p)));
      expect(h[0], t).toBeLessThan(h[1]);
      expect(h[1], t).toBeLessThan(h[2]);
      expect(h[0], t).toBeGreaterThan(0.2 * size[1] - 0.1);
      expect(h[1], t).toBeLessThanOrEqual(0.7 * size[1] + 0.05);
    }
    // a site still shows its full height (scaffolding poles), not just the built part
    const site = buildingVox('territory_tower', 0, SIZE.territory_tower, 0.3);
    expect(bounds(site).hi[1]).toBeGreaterThanOrEqual(SIZE.territory_tower[1] - 0.05);
  });

  it('towers are recognisable by their tops', () => {
    for (const t of ['territory_tower', 'frontier_tower']) {
      const size = SIZE[t];
      const v = buildingVox(t, 0, size, 1);
      const ny = Math.round(size[1] / g);
      const roof = roofHeightM(t, size);
      expect(roof).toBeGreaterThan(1);
      expect(bounds(v).hi[1]).toBeGreaterThanOrEqual(size[1] + roof - 0.1);
      // the roof narrows as it rises, in team colour
      expect(layerFill(v, ny + Math.round(roof / g) - 2)).toBeLessThan(0.3 * layerFill(v, ny));
      let team = 0;
      for (let z = 0; z < v.sz; z++) for (let x = 0; x < v.sx; x++) if (v.get(x, ny + 2, z) === hex(TEAM_COLOUR[0])) team++;
      expect(team).toBeGreaterThan(0);
    }
    // territory: pyramid (narrows both ways); frontier: a ridge (one way)
    const span = (v: VoxGrid, y: number) => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let z = 0; z < v.sz; z++)
        for (let x = 0; x < v.sx; x++)
          if (v.get(x, y, z)) {
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
          }
      return [(x1 - x0 + 1) * g, (z1 - z0 + 1) * g];
    };
    const ter = buildingVox('territory_tower', 0, SIZE.territory_tower, 1);
    const terTop = Math.round(SIZE.territory_tower[1] / g) + Math.round(roofHeightM('territory_tower', SIZE.territory_tower) / g) - 3;
    const [tx, tz] = span(ter, terTop);
    expect(tx).toBeLessThan(1.5);
    expect(tz).toBeLessThan(1.5);
    const fro = buildingVox('frontier_tower', 0, SIZE.frontier_tower, 1);
    const froTop = Math.round(SIZE.frontier_tower[1] / g) + Math.round(roofHeightM('frontier_tower', SIZE.frontier_tower) / g) - 3;
    const [fx, fz] = span(fro, froTop);
    expect(Math.max(fx, fz)).toBeGreaterThan(3.5);
    expect(Math.min(fx, fz)).toBeLessThan(1);

    // guard tower: four corner posts above the box, open in the middle
    const gt = buildingVox('guard_tower', 0, SIZE.guard_tower, 1);
    const ny = Math.round(SIZE.guard_tower[1] / g);
    const y = ny + Math.round(1.0 / g);
    const q = (x0: number, z0: number) => {
      let n = 0;
      for (let z = z0; z < z0 + gt.sz / 2; z++) for (let x = x0; x < x0 + gt.sx / 2; x++) if (gt.get(x, y, z)) n++;
      return n;
    };
    const h2 = Math.floor(gt.sx / 2);
    for (const [x0, z0] of [[0, 0], [h2, 0], [0, h2], [h2, h2]]) expect(q(x0, z0)).toBeGreaterThan(50);
    expect(gt.get(h2, y, h2)).toBe(0);
    expect(roofHeightM('guard_tower', SIZE.guard_tower)).toBe(0);
  });

  it('the siege foundry carries a brazier above its box; the spirit gate a glowing membrane between pillars', () => {
    const size = SIZE.siege_foundry;
    const v = buildingVox('siege_foundry', 0, size, 1);
    const ny = Math.round(size[1] / g);
    expect(v.sy).toBeGreaterThan(ny + Math.round(0.5 / g));
    // the brazier: over the middle, above the box top
    let mid = 0;
    const cx = v.sx / 2, cz = v.sz / 2;
    for (let y = ny; y < v.sy; y++)
      for (let z = 0; z < v.sz; z++) for (let x = 0; x < v.sx; x++) if (v.get(x, y, z) && Math.hypot(x + 0.5 - cx, z + 0.5 - cz) * g < 1.2) mid++;
    expect(mid).toBeGreaterThan(500);
    // it narrows to a top far smaller than the box's top face
    let top = v.sy - 1;
    while (top > 0 && layerFill(v, top) === 0) top--;
    expect(top).toBeGreaterThan(ny);
    expect(layerFill(v, top)).toBeLessThan(0.4 * v.sx * v.sz);
    // a low wide platform: the bottom metre and a half fills the footprint
    expect(solidHeight(v)).toBeGreaterThan(0.8);
    expect(solidHeight(v)).toBeLessThan(2);

    const gs = SIZE.spirit_gate;
    const w = buildingVox('spirit_gate', 1, gs, 1);
    const gy = Math.round(gs[1] / g);
    const mx = Math.floor(w.sx / 2), mz = Math.floor(w.sz / 2);
    let glow = 0;
    for (let y = 0; y < w.sy; y++) for (let z = mz - 3; z <= mz + 3; z++) if (w.get(mx, y, z) === GATE_MEMBRANE) glow++;
    expect(glow).toBeGreaterThan(Math.round(2 / g));
    // two pillars at the ends reach the box top (their horned heads rise above it)
    for (const px of [Math.round(0.4 / g), w.sx - 1 - Math.round(0.4 / g)]) {
      let h = 0;
      for (let y = 0; y < w.sy; y++) if (w.get(px, y, mz)) h = y + 1;
      expect(h * g, `pillar ${px}`).toBeGreaterThanOrEqual(gs[1]);
    }
    expect(w.sy * g).toBeGreaterThan(gs[1] + 0.5);
  });

  it('a summoning site shows no team colour at any progress (the darker team shade included)', () => {
    for (const t of ['siege_foundry', 'spirit_gate'] as const)
      for (const team of [0, 1])
        for (const p of [0.3, 0.6, 0.99]) {
          const v = buildingVox(t, team, SIZE[t], p);
          const tc = hex(TEAM_COLOUR[team]);
          const dark = ((((tc >> 16) & 255) * 0.8) << 16) | ((((tc >> 8) & 255) * 0.8) << 8) | ((tc & 255) * 0.8);
          let n = 0;
          for (let y = 0; y < v.sy; y++)
            for (let z = 0; z < v.sz; z++)
              for (let x = 0; x < v.sx; x++) {
                const c = v.get(x, y, z);
                if (c === tc || Math.abs(((c >> 16) & 255) - ((dark >> 16) & 255)) + Math.abs(((c >> 8) & 255) - ((dark >> 8) & 255)) + Math.abs((c & 255) - (dark & 255)) <= 3) n++;
              }
          expect(n, `${t} ${team} ${p}`).toBe(0);
        }
  });

  it('every type builds for both teams', () => {
    for (const t of [...TYPES, 'mystery'])
      for (const team of [0, 1])
        for (const p of [0, 0.5, 1]) {
          const size = SIZE[t] ?? [3, 3, 3];
          const v = buildingVox(t, team, size, p);
          if (t !== 'mystery' && p === 1) expect(has(v, hex(TEAM_COLOUR[team])), `${t} ${team}`).toBe(true);
          expect(has(v, hex(TEAM_COLOUR[1 - team])), `${t} ${team} other`).toBe(false);
        }
  });

  it('cage_pillar model has the pillar height', () => {
    const sink = Number(TUNING.building_sink_m ?? 0.5);
    const size: [number, number, number] = [CAGE.pillar_size_m, CAGE.pillar_height_m + sink, CAGE.pillar_size_m];
    for (const crack of [0, 1, 2]) {
      const v = buildingVox(CAGE.pillar_type, 2, size, 1, crack);
      const b = bounds(v);
      // the grains' top above the ground (the box bottom is `sink` under it) is the pillar height, and the sides fill the box
      expect(b.hi[1] - sink, `crack ${crack}`).toBeCloseTo(CAGE.pillar_height_m, 1);
      expect(Math.abs(b.hi[0] - size[0])).toBeLessThanOrEqual(0.05);
      expect(Math.abs(b.hi[2] - size[2])).toBeLessThanOrEqual(0.05);
      // ice with ember veins, and no team colour
      expect(has(v, hex('#9fe3ff')), 'ice').toBe(true);
      expect(has(v, hex('#e8f8ff')), 'pale ice').toBe(true);
      expect(has(v, hex('#ff7a3c')), 'ember').toBe(true);
      for (const tc of TEAM_COLOUR) expect(has(v, hex(tc))).toBe(false);
      // a body cannot see through: the middle of each side is solid up to the mantle reach
      expect(solidHeight(v)).toBeGreaterThan(sink + 1.5);
    }
    // cracks show: each stage has more dark crack grains than the one before
    const cracks = [0, 1, 2].map((c) => buildingVox(CAGE.pillar_type, 2, size, 1, c).data.filter((x) => x === PILLAR_CRACK).length);
    expect(cracks[0]).toBe(0);
    expect(cracks[1]).toBeGreaterThan(0);
    expect(cracks[2]).toBeGreaterThan(cracks[1]);
    // the crack stage is part of the model cache key
    const m = new BuildingModels(syncBuilder);
    expect(m.get(CAGE.pillar_type, 2, size, 1, false, 1).fine === m.get(CAGE.pillar_type, 2, size, 1, false, 0).fine).toBe(false);
    expect(m.key('wall', 0, [10, 3.6, 2], 1)).toBe(m.key('wall', 0, [10, 3.6, 2], 1, true, 0));
    m.dispose();
  });

  it('models are cached by type, team, size and 10% progress step, and stay modest', () => {
    const m = new BuildingModels(syncBuilder);
    const a = m.get('wall', 0, [10, 3.6, 2], 1);
    const b = m.get('wall', 0, [10.005, 3.6, 2], 1); // the same in grains
    expect(b.fine === a.fine).toBe(true);
    const h = m.get('wall', 0, [10, 3.55, 2], 1); // the same 0.25 m height step
    expect(h.fine === a.fine).toBe(true);
    expect(m.get('wall', 0, [10, 3.8, 2], 1).fine === a.fine).toBe(false);
    const c = m.get('wall', 1, [10, 3.6, 2], 1);
    expect(c.fine === a.fine).toBe(false);
    const s1 = m.get('wall', 0, [10, 3.6, 2], 0.31);
    const s2 = m.get('wall', 0, [10, 3.6, 2], 0.38);
    expect(s2.fine === s1.fine).toBe(true);
    expect(s1.fine === m.get('wall', 0, [10, 3.6, 2], 0.41).fine).toBe(false);
    for (const t of TYPES) {
      const md = m.get(t, 0, SIZE[t], 1);
      const tris = md.fine.getIndex()!.count / 3;
      const far = md.far.getIndex()!.count / 3;
      expect(tris, t).toBeLessThan(60_000);
      expect(far, t).toBeLessThan(tris * 0.6);
    }
    m.dispose();
  });

  it('model heights round up to 0.25 m and never fall short of the box', () => {
    expect(MODEL_HEIGHT_STEP_M).toBe(0.25);
    for (let h = 1; h < 12; h += 0.037) {
      const ny = modelGrains([3, h, 3])[1];
      expect(ny * g).toBeGreaterThanOrEqual(h - 1e-6);
      expect(ny * g).toBeLessThan(h + 0.25 + g);
      expect(ny).toBe(modelGrains([3, Math.ceil(h / 0.25 - 1e-6) * 0.25, 3])[1]);
    }
  });

  it('acquire is cache-only; one build per key', () => {
    const m = new BuildingModels(syncBuilder);
    const a = m.get('scaffold', 0, [3, 1.7, 3], 0.4);
    expect(m.acquire(m.key('scaffold', 1, [3, 1.7, 3], 0.4)) === null).toBe(true);
    expect(m.acquire(m.key('scaffold', 0, [3, 1.7, 3], 0.45)) === a).toBe(true);
    expect(m.builds).toBe(1);
    m.dispose();
  });

  it('the worker job loop builds, transfers the arrays, and skips jobs cancelled before they run', () => {
    const posts: { msg: ModelReplyMsg; transfer: ArrayBuffer[] }[] = [];
    const tasks: (() => void)[] = [];
    const run = modelJobRunner((msg, transfer) => posts.push({ msg, transfer }), (f) => tasks.push(f));
    const req = (step: number): ModelRequest => ({ type: 'scaffold', team: 0, n: modelGrains([3, 1.7, 3]), step, flag: true });
    run({ t: 'build', id: 1, req: req(0.6) });
    run({ t: 'build', id: 2, req: req(0.7) });
    run({ t: 'build', id: 3, req: req(0.8) });
    run({ t: 'cancel', id: 2 });
    while (tasks.length) tasks.shift()!();
    expect(posts.map((p) => p.msg.id)).toEqual([1, 3]);
    const p = posts[1];
    if (!('res' in p.msg)) throw new Error('no result');
    expect(p.transfer.length).toBe(6);
    expect(p.transfer).toContain(p.msg.res.fine.position.buffer);
    expect(p.transfer).toContain(p.msg.res.far.index.buffer);
    // the same model the main thread would build
    const same = buildModelArrays(req(0.8));
    expect(Array.from(p.msg.res.fine.index)).toEqual(Array.from(same.fine.index));
    expect(Array.from(p.msg.res.fine.color)).toEqual(Array.from(same.fine.color));
  });
});
