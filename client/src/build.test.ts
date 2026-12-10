import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUILD_ERROR_TEXT, type BuildCtx, areaPreview, buildCapText, buildErrorText, footprint, predictBuild, slopeTan } from './build';
import { decodeRows } from './hud/minimap';
import type { BuildingJSON } from './protocol';

const jp = /[ぁ-んァ-ヶ一-龠]/;

/** every code the server can answer a build with: server/warglue.go errCode (build.* and the shared ones) */
function serverBuildCodes(): string[] {
  const src = readFileSync(new URL('../../server/warglue.go', import.meta.url), 'utf8');
  const codes = new Set<string>();
  for (const m of src.matchAll(/\{build\.Err\w+, "(\w+)"\}/g)) codes.add(m[1]);
  for (const m of src.matchAll(/\{(?:econ\.ErrRequestID|errNoWar), "(\w+)"\}/g)) codes.add(m[1]);
  codes.add('busy'); // over requests_per_tick_max or a replaced session (warglue.go)
  return [...codes];
}

describe('build error texts', () => {
  it('has a Japanese sentence for every server build error code', () => {
    const codes = serverBuildCodes();
    expect(codes.length).toBeGreaterThanOrEqual(12);
    for (const c of ['range', 'mask', 'slope', 'occupied', 'cap', 'rule', 'funds', 'per_player', 'phase', 'dead', 'request_id', 'busy']) expect(codes).toContain(c);
    for (const c of codes) expect(BUILD_ERROR_TEXT[c], c).toMatch(jp);
    expect(BUILD_ERROR_TEXT.slope).toBe('斜面が急すぎます');
    // the list in sim/protocol.go says the same
    const doc = readFileSync(new URL('../../sim/protocol.go', import.meta.url), 'utf8');
    const listed = /build\{req, type, x, z, rot\}[\s\S]*?Codes: ([a-z_, \t\n/]+)\./.exec(doc)![1].replace(/\/\//g, '').split(',').map((s) => s.trim());
    expect(listed).toEqual(['request_id', 'phase', 'rule', 'dead', 'range', 'mask', 'slope', 'occupied', 'cap', 'per_player', 'funds']);
    for (const c of listed) expect(BUILD_ERROR_TEXT[c], c).toMatch(jp);
  });

  it('falls back to a generic sentence for an unknown code', () => {
    expect(buildErrorText('zzz')).toMatch(jp);
  });
});

// a flat 100 m map (grid 100, 1 m cells) with a 30° ramp for x > 60
const flatCtx = (over: Partial<BuildCtx> = {}): BuildCtx => ({
  mode: 'war_5', phase: 'active', team: 0, myId: 7, alive: true, feet: [20, 0, 20], held: 50,
  size: 100, cell: 1, grid: 100,
  heightAt: (x) => (x > 60 ? (x - 60) * Math.tan((30 * Math.PI) / 180) : 0),
  buildable: (i, j) => !(i >= 40 && i < 45 && j >= 0 && j < 100),
  owner: (x) => [x < 50, x > 30],
  bases: [[10, 50], [90, 50]],
  baseRadius: 31.25,
  buildings: [],
  placedByMe: {},
  placedByTeam: {},
  ...over,
});

const bld = (o: Partial<BuildingJSON>): BuildingJSON => ({ id: 1, type: 'scaffold', team: 0, hp: 1, maxHp: 1, x: 0, y: 0, z: 0, rot: 0, done: false, doneAtMs: 0, owner: 1, ...o });

describe('predictBuild (client-side checks in the server order)', () => {
  it('passes a good spot and catches each cheap failure', () => {
    const c = flatCtx();
    expect(predictBuild(c, 'scaffold', 22, 20, 0)).toBeNull();
    expect(predictBuild(flatCtx({ phase: 'preparation' }), 'scaffold', 22, 20, 0)).toBe('phase');
    expect(predictBuild(c, 'jammer', 22, 20, 0)).toBe('rule');
    expect(predictBuild(flatCtx({ alive: false }), 'scaffold', 22, 20, 0)).toBe('dead');
    expect(predictBuild(c, 'scaffold', 25.1, 20, 0)).toBe('range');
    expect(predictBuild(c, 'scaffold', 25, 20, 0)).toBeNull();
    expect(predictBuild(flatCtx({ feet: [1, 0, 20] }), 'scaffold', 1, 20, 0)).toBe('mask'); // half outside the map
    expect(predictBuild(flatCtx({ feet: [41, 0, 20] }), 'scaffold', 41, 20, 0)).toBe('mask');
    expect(predictBuild(flatCtx({ feet: [70, 6, 20] }), 'scaffold', 70, 20, 0)).toBe('slope');
    expect(predictBuild(flatCtx({ buildings: [bld({ x: 22, z: 23.4, type: 'scaffold' })] }), 'scaffold', 22, 20, 0)).toBe('occupied'); // 0.4 m gap
    expect(predictBuild(flatCtx({ buildings: [bld({ x: 22, z: 25.5, type: 'scaffold' })] }), 'scaffold', 22, 20, 0)).toBeNull(); // 2.5 m gap
    const four = [0, 1, 2, 3].map((k) => bld({ id: 10 + k, type: 'territory_tower', x: 20 + 9 * k, z: 60 }));
    expect(predictBuild(flatCtx({ buildings: four }), 'territory_tower', 22, 20, 0)).toBe('cap');
    expect(predictBuild(flatCtx({ placedByMe: { scaffold: 1 } }), 'scaffold', 22, 20, 0)).toBe('per_player');
    expect(predictBuild(flatCtx({ feet: [35, 0, 20] }), 'territory_tower', 35, 20, 0)).toBe('rule'); // contested: own_exclusive fails
    expect(predictBuild(flatCtx({ feet: [35, 0, 20] }), 'frontier_tower', 35, 20, 0)).toBeNull(); // overlap allowed
    expect(predictBuild(flatCtx({ held: 9 }), 'territory_tower', 22, 20, 0)).toBe('funds'); // cost ceil(15×0.65) = 10
    expect(predictBuild(flatCtx({ held: 10 }), 'territory_tower', 22, 20, 0)).toBeNull();
  });

  it('places siege_foundry and spirit_gate by their own rules', () => {
    // foundry: own_exclusive (contested spot fails), cap 1
    expect(predictBuild(flatCtx(), 'siege_foundry', 22, 20, 0)).toBeNull();
    expect(predictBuild(flatCtx({ feet: [35, 0, 20] }), 'siege_foundry', 35, 20, 0)).toBe('rule');
    expect(predictBuild(flatCtx({ buildings: [bld({ id: 5, type: 'siege_foundry', x: 20, z: 40 })] }), 'siege_foundry', 22, 20, 0)).toBe('cap');
    // gate: base_only (base at (10, 50), radius 31.25), not rebuildable
    expect(predictBuild(flatCtx({ feet: [10, 0, 20] }), 'spirit_gate', 10, 20, 0)).toBeNull();
        expect(predictBuild(flatCtx({ feet: [10, 0, 18.5] }), 'spirit_gate', 10, 18.5, 0)).toBe('rule'); // 31.5 m from the base;
    expect(predictBuild(flatCtx({ feet: [10, 0, 20], placedByTeam: { spirit_gate: 1 } }), 'spirit_gate', 10, 20, 0)).toBe('cap');
    expect(BUILD_ERROR_TEXT.cap).toMatch(/この種類は陣営の上限/);
    expect(buildCapText('spirit_gate')).toBe('この戦争ではもう建てられません');
    expect(buildCapText('siege_foundry')).toBe(BUILD_ERROR_TEXT.cap);
  });

  it('rotates the footprint by 90° steps (odd rot swaps width and depth)', () => {
    expect(footprint('wall', 50, 50, 0)).toEqual({ minX: 45, minZ: 49, maxX: 55, maxZ: 51 });
    expect(footprint('wall', 50, 50, 1)).toEqual({ minX: 49, minZ: 45, maxX: 51, maxZ: 55 });
  });

  it('measures slope like build.Site.slope (19° passes, 21° fails)', () => {
    const lim = Math.tan((20 * Math.PI) / 180);
    for (const [deg, ok] of [[19, true], [21, false]] as const) {
      const t = Math.tan((deg * Math.PI) / 180);
      const h = (x: number, z: number) => (x * 0.6 + z * 0.8) * t; // a plane sloping diagonally
      expect(slopeTan(footprint('scaffold', 50, 50, 0), h) <= lim + 1e-9, String(deg)).toBe(ok);
    }
  });
});

describe('areaPreview (port of war.Territory fill + Counts)', () => {
  it('reproduces the Go counts for every fixture circle', () => {
    const f = JSON.parse(readFileSync(new URL('./testdata/territory-fixture.json', import.meta.url), 'utf8')) as { size: number; grid: number; maskRows: number[][]; rows: number[][]; a: number; b: number; total: number; cases: { team: number; x: number; z: number; r: number; a: number; b: number; areaOwn: number }[] };
    const terr = decodeRows(f.rows, f.grid);
    const mask = decodeRows(f.maskRows, f.grid);
    for (const c of f.cases) {
      const p = areaPreview(terr, mask, f.grid, f.size, c.team, { x: c.x, z: c.z, r: c.r });
      expect([p.before.a, p.before.b, p.total]).toEqual([f.a, f.b, f.total]);
      expect([p.after.a, p.after.b], JSON.stringify(c)).toEqual([c.a, c.b]);
      expect(p.ownAfter).toBeCloseTo(c.areaOwn * 100, 9);
    }
  });
});

describe('BuildMode panel icons', () => {
  it('fetches no building icon until the build panel first opens; the rows keep their names', async () => {
    const { FakeDoc, fakeParent } = await import('./fakedom');
    const { BuildMode } = await import('./build');
    const { BUILD_TYPES } = await import('./master');
    const g = globalThis as { document?: unknown };
    const was = g.document;
    g.document = new FakeDoc();
    try {
      const { parent, asHtml } = fakeParent();
      const b = new BuildMode(asHtml, 'war_5');
      const imgs = () => parent.all().filter((e) => e.tagName === 'IMG');
      expect(imgs()).toEqual([]);
      expect(parent.findAll('build-row')).toHaveLength(BUILD_TYPES.length);
      expect(parent.findAll('nm').map((e) => e.textContent).every((t) => t !== '')).toBe(true);
      b.toggle(true);
      expect(imgs()).toHaveLength(BUILD_TYPES.length);
      expect(parent.findAll('build-ic')).toHaveLength(BUILD_TYPES.length);
      // closing and opening again does not request them twice
      b.toggle(false);
      b.toggle(true);
      expect(imgs()).toHaveLength(BUILD_TYPES.length);
    } finally {
      g.document = was;
    }
  });
});
