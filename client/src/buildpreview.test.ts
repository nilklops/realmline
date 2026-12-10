import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { ARROW_SECTORS, BuildPreview, GAIN_OPACITY, type GainInput, PREVIEW_BAD, PREVIEW_OK, attackRange, costRow, heldText, previewRings } from './buildpreview';
import { areaPreview } from './build';
import { MASTER, TUNING } from './master';
import { TEAM_COLOUR } from './hud/war';
import { BuildingModels, modelGrains, syncBuilder } from './voxbuildings';
import { VOX } from './voxlook';

const flat = () => 2;
const SIZE = 256;
const feet = [100, 2, 100];

/** distance range of an annulus' vertices from (x, z) */
function radii(pos: Float32Array, x: number, z: number): [number, number] {
  let lo = Infinity, hi = 0;
  for (let i = 0; i < pos.length; i += 3) {
    const r = Math.hypot(pos[i] - x, pos[i + 2] - z);
    lo = Math.min(lo, r);
    hi = Math.max(hi, r);
  }
  return [lo, hi];
}

describe('build preview', () => {
  it('shows the cached building model at the snapped ghost spot, model top at the box top', () => {
    const models = new BuildingModels(syncBuilder);
    const p = new BuildPreview(models);
    p.update('territory_tower', 0, 103.5, 98, 0, true, feet, SIZE, flat);
    expect(p.model.visible).toBe(true);
    expect(p.box.visible).toBe(false);
    const [w, d] = TUNING.footprints.territory_tower;
    const lo = 2 - Number(TUNING.building_sink_m ?? 0.5), hi = 2 + TUNING.building_heights.territory_tower;
    // the same geometry the world draws (BuildingLayer asks the cache with the same box)
    const same = models.get('territory_tower', 0, [w, hi - lo, d], 1, true);
    expect(p.model.geometry).toBe(same.fine);
    const modelH = modelGrains([w, hi - lo, d])[1] * VOX.propGrain;
    expect(p.model.position.x).toBe(103.5);
    expect(p.model.position.z).toBe(98);
    expect(p.model.position.y).toBeCloseTo(hi - modelH, 9);
    expect(p.spot).toMatchObject({ type: 'territory_tower', x: 103.5, z: 98, rot: 0, lo, hi, ok: true });
    // the footprint outline stays, at the ground under the model
    expect(p.edge.visible).toBe(true);
    expect(p.edge.scale.x).toBe(w);
    expect(p.edge.scale.z).toBe(d);
    expect(p.edge.position.y).toBeLessThan(2.5);
  });

  it('follows the ghost without rebuilding: moving on even ground reuses the model', () => {
    const models = new BuildingModels(syncBuilder);
    const p = new BuildPreview(models);
    p.update('wall', 0, 100, 100, 0, true, feet, SIZE, flat);
    const builds = models.builds, geo = p.model.geometry;
    for (let k = 0; k < 20; k++) p.update('wall', 0, 100 + k * 0.5, 100 - k * 0.5, 0, k % 2 === 0, feet, SIZE, flat);
    expect(models.builds).toBe(builds);
    expect(p.model.geometry).toBe(geo);
    expect(p.model.position.x).toBe(109.5);
    expect(p.model.position.z).toBe(90.5);
  });

  it('turns with the ghost: an odd turn swaps the footprint and uses that model', () => {
    const models = new BuildingModels(syncBuilder);
    const p = new BuildPreview(models);
    p.update('wall', 1, 100, 100, 0, true, feet, SIZE, flat);
    const g0 = p.model.geometry;
    g0.computeBoundingBox();
    const b0 = g0.boundingBox!.clone();
    p.update('wall', 1, 100, 100, 1, true, feet, SIZE, flat);
    const g1 = p.model.geometry;
    expect(g1).not.toBe(g0);
    g1.computeBoundingBox();
    const b1 = g1.boundingBox!;
    const [w, d] = TUNING.footprints.wall;
    expect(w).not.toBe(d);
    // rot 0: long along x; rot 1: long along z (the flag may stick out a little)
    expect(b0.max.x - b0.min.x).toBeGreaterThan(b0.max.z - b0.min.z + 3);
    expect(b1.max.z - b1.min.z).toBeGreaterThan(b1.max.x - b1.min.x + 3);
    expect(b1.max.z - b1.min.z).toBeCloseTo(w, 0);
    expect(p.spot.w).toBe(d);
    expect(p.edge.scale.x).toBe(d);
    // rot 2 looks like rot 0 (the server's box is the same): back to the first model
    p.update('wall', 1, 100, 100, 2, true, feet, SIZE, flat);
    expect(p.model.geometry).toBe(g0);
  });

  it('tints by validity: cool green when it can be placed, red when not', () => {
    const p = new BuildPreview(new BuildingModels(syncBuilder));
    p.update('scaffold', 0, 100, 100, 0, true, feet, SIZE, flat);
    expect('#' + p.modelMat.color.getHexString()).toBe(PREVIEW_OK);
    expect(p.modelMat.transparent).toBe(true);
    expect(p.modelMat.opacity).toBeLessThan(0.8);
    expect(p.modelMat.depthWrite).toBe(false);
    p.update('scaffold', 0, 100, 100, 0, false, feet, SIZE, flat);
    expect('#' + p.modelMat.color.getHexString()).toBe(PREVIEW_BAD);
    expect('#' + p.boxMat.color.getHexString()).toBe(PREVIEW_BAD);
    const c = p.modelMat.color;
    expect(c.r).toBeGreaterThan(c.g);
  });

  it('falls back to the box ghost until the model is in (no cache, or a build in flight)', () => {
    const p = new BuildPreview(null);
    p.update('guard_tower', 0, 100, 100, 0, true, feet, SIZE, flat);
    expect(p.model.visible).toBe(false);
    expect(p.box.visible).toBe(true);
    expect(p.box.scale.y).toBeCloseTo(p.spot.hi - p.spot.lo, 9);
  });

  it('draws the rings per type: reach around the player, territory for towers, attack for the guard tower', () => {
    const p = new BuildPreview(new BuildingModels(syncBuilder));
    const reach = Number(MASTER.config.construction_range_m);
    p.update('scaffold', 0, 103, 100, 0, true, feet, SIZE, flat);
    expect(p.reach.mesh.visible).toBe(true);
    const [rl, rh] = radii(p.reach.positions, feet[0], feet[2]);
    expect(rh).toBeCloseTo(reach, 4);
    expect(rl).toBeGreaterThan(reach - 0.3);
    expect(p.territoryEdge.mesh.visible).toBe(false);
    expect(p.attack.mesh.visible).toBe(false);

    p.update('territory_tower', 0, 103, 100, 0, true, feet, SIZE, flat);
    const tr = previewRings('territory_tower', SIZE).territory;
    expect(tr).toBeCloseTo(1.25 * (SIZE / 8), 9);
    expect(p.territoryEdge.mesh.visible).toBe(true);
    expect(radii(p.territoryEdge.positions, 103, 100)[1]).toBeCloseTo(tr, 4);
    expect(p.attack.mesh.visible).toBe(false);
    // draped on the ground, a little above it
    for (let i = 1; i < p.territoryEdge.positions.length; i += 3) expect(p.territoryEdge.positions[i]).toBeGreaterThan(2);

    p.update('frontier_tower', 0, 103, 100, 0, true, feet, SIZE, flat);
    expect(radii(p.territoryEdge.positions, 103, 100)[1]).toBeCloseTo(0.8 * (SIZE / 8), 4);

    p.update('guard_tower', 0, 103, 100, 0, true, feet, SIZE, flat);
    expect(attackRange('guard_tower')).toBe(Number(MASTER.config.guard_tower_range_m));
    expect(p.attack.mesh.visible).toBe(true);
    expect(radii(p.attack.positions, 103, 100)[1]).toBeCloseTo(Number(MASTER.config.guard_tower_range_m), 4);
    expect(p.territoryEdge.mesh.visible).toBe(false);
    for (const t of ['wall', 'scaffold', 'siege_foundry', 'spirit_gate']) expect(previewRings(t, SIZE)).toEqual({ reach, territory: 0, attack: 0 });
  });

  it('rewrites the ring buffers in place (no new arrays as the player moves)', () => {
    const p = new BuildPreview(new BuildingModels(syncBuilder));
    p.update('territory_tower', 0, 103, 100, 0, true, feet, SIZE, flat);
    const a = p.reach.mesh.geometry.getAttribute('position').array, b = p.territoryEdge.mesh.geometry.getAttribute('position').array;
    p.update('territory_tower', 0, 110, 104, 0, true, [106, 2, 103], SIZE, (x) => x * 0.01);
    expect(p.reach.mesh.geometry.getAttribute('position').array).toBe(a);
    expect(p.territoryEdge.mesh.geometry.getAttribute('position').array).toBe(b);
    expect(radii(p.reach.positions, 106, 103)[1]).toBeCloseTo(Number(MASTER.config.construction_range_m), 4);
    // the edge follows the slope (vertex 1 is the outer rim at angle 0)
    expect(p.territoryEdge.positions[3 + 1]).toBeCloseTo((110 + previewRings('territory_tower', SIZE).territory) * 0.01 + 0.2, 4);
  });

  it('draws only a few meshes', () => {
    const p = new BuildPreview(new BuildingModels(syncBuilder));
    const drawn = () => p.group.children.filter((o) => o.visible && (o as THREE.Mesh).isMesh || (o.visible && (o as THREE.LineSegments).isLineSegments)).length;
    p.update('scaffold', 0, 103, 100, 0, true, feet, SIZE, flat);
    expect(drawn()).toBe(3); // model, outline, reach
    p.update('territory_tower', 0, 103, 100, 0, true, feet, SIZE, flat);
    expect(drawn()).toBe(4); // + edge (no territory grid yet: no gain cells)
    p.setGain(terrGame(), flat);
    expect(drawn()).toBe(6); // + gain cells, arrows
    p.update('guard_tower', 0, 103, 100, 0, true, feet, SIZE, flat);
    expect(drawn()).toBe(4);
  });

  it('gives the model back to the cache on dispose', () => {
    const models = new BuildingModels(syncBuilder);
    const p = new BuildPreview(models);
    p.update('scaffold', 0, 103, 100, 0, true, feet, SIZE, flat);
    expect(models.counts.live).toBe(1);
    p.dispose();
    expect(models.counts).toEqual({ live: 0, idle: 1 });
  });
});

const GRID = 256; // SIZE / GRID = 1 m cells
/** a territory grid where team A holds x < 100 (all cells count) */
function terrGame(team = 0): GainInput {
  const terr = new Uint8Array(GRID * GRID), mask = new Uint8Array(GRID * GRID).fill(1);
  for (let j = 0; j < GRID; j++) for (let i = 0; i < 100; i++) terr[j * GRID + i] = 1;
  // an enemy strip to the south-east: x >= 130, z >= 100
  for (let j = 100; j < GRID; j++) for (let i = 130; i < GRID; i++) terr[j * GRID + i] = 2;
  return { terr, mask, grid: GRID, size: SIZE, team };
}

/** the cell centres the gain mesh draws (one quad = 4 vertices) */
function gainCentres(p: BuildPreview): [number, number][] {
  const pos = p.gain.positions, n = (p.gain.mesh.geometry.drawRange.count / 6) | 0, out: [number, number][] = [];
  for (let q = 0; q < n; q++) out.push([(pos[q * 12] + pos[q * 12 + 3]) / 2, (pos[q * 12 + 2] + pos[q * 12 + 8]) / 2]);
  return out;
}

describe('territory gain on the ground', () => {
  it('tints only the cells the tower gains: not the ones already ours, the enemy ones paler', () => {
    const p = new BuildPreview(new BuildingModels(syncBuilder));
    const g = terrGame();
    p.update('territory_tower', 0, 96, 100, 0, true, [94, 2, 100], SIZE, flat);
    p.setGain(g, flat);
    expect(p.gain.mesh.visible).toBe(true);
    expect((p.gain.mesh.material as THREE.MeshBasicMaterial).opacity).toBe(GAIN_OPACITY);
    expect(GAIN_OPACITY).toBeGreaterThanOrEqual(0.45);
    const r = previewRings('territory_tower', SIZE).territory;
    const cs = gainCentres(p);
    expect(cs.length).toBe(p.gain.own + p.gain.disputed);
    for (const [cx, cz] of cs) {
      expect(cx).toBeGreaterThan(100); // x < 100 is already ours: never drawn
      expect(Math.hypot(cx - 96, cz - 100)).toBeLessThanOrEqual(r + 1e-6);
    }
    // the same count the HUD's area preview uses for its percentages
    const ap = areaPreview(g.terr!, g.mask, GRID, SIZE, 0, { x: 96, z: 100, r });
    expect(p.gain.own).toBe(ap.after.a - ap.before.a);
    expect(p.gain.disputed).toBe(ap.before.b - ap.after.b);
    expect(p.gain.disputed).toBeGreaterThan(0);
    // own gain in the team colour, disputed cells paler (closer to white)
    const col = p.gain.mesh.geometry.getAttribute('color').array as Float32Array;
    let own = -1, disp = -1;
    cs.forEach(([cx, cz], q) => {
      if (cx >= 130 && cz >= 100) disp = q;
      else own = q;
    });
    const team = new THREE.Color(TEAM_COLOUR[0]);
    expect(col[own * 12]).toBeCloseTo(team.r, 5);
    expect(col[own * 12 + 2]).toBeCloseTo(team.b, 5);
    expect(col[disp * 12]).toBeGreaterThan(team.r + 0.1);
    // draped on the ground, a little above it
    for (let q = 0; q < cs.length; q++) for (let v = 0; v < 4; v++) expect(p.gain.positions[q * 12 + v * 3 + 1]).toBeCloseTo(2.16, 5);
  });

  it('puts arrows at the foot of the ghost pointing toward the gain (a cue at play distance)', () => {
    const p = new BuildPreview(new BuildingModels(syncBuilder));
    p.update('territory_tower', 0, 96, 100, 0, true, [94, 2, 100], SIZE, flat);
    p.setGain(terrGame(), flat);
    expect(p.arrows.mesh.visible).toBe(true);
    const L = p.arrows.lengths;
    // east (sector 0) gains about the most; west (x < 100 is ours) gains nothing
    expect(L[0]).toBeGreaterThan(0);
    expect(L[ARROW_SECTORS / 2]).toBe(0);
    expect(L[0]).toBeGreaterThan(0.9 * Math.max(...L));
    // the tip of the east arrow: further east than its base, within a few metres of the ghost
    const pos = p.arrows.positions, base = pos[0], tip = pos[6];
    expect(tip).toBeGreaterThan(base + 0.7);
    expect(tip - 96).toBeLessThan(8);
  });

  it('shows nothing where the tower gains nothing, or for a type without territory', () => {
    const p = new BuildPreview(new BuildingModels(syncBuilder));
    const g = terrGame();
    g.terr!.fill(1); // all ours already
    p.update('territory_tower', 0, 96, 100, 0, true, [94, 2, 100], SIZE, flat);
    p.setGain(g, flat);
    expect(p.gain.mesh.visible).toBe(false);
    expect(p.arrows.mesh.visible).toBe(false);
    p.update('wall', 0, 96, 100, 0, true, [94, 2, 100], SIZE, flat);
    p.setGain(terrGame(), flat);
    expect(p.gain.mesh.visible).toBe(false);
    expect(p.arrows.mesh.visible).toBe(false);
    p.update('territory_tower', 0, 96, 100, 0, true, [94, 2, 100], SIZE, flat);
    p.setGain(null, flat);
    expect(p.gain.mesh.visible).toBe(false);
  });

  it('redraws only when the spot or the territory grid change, into the same buffers', () => {
    const p = new BuildPreview(new BuildingModels(syncBuilder));
    const g = terrGame();
    p.update('territory_tower', 0, 96, 100, 0, true, [94, 2, 100], SIZE, flat);
    p.setGain(g, flat);
    const arr = p.gain.positions, n0 = p.gain.own;
    // same spot, same grid: untouched
    p.gain.own = -7;
    p.setGain(g, flat);
    expect(p.gain.own).toBe(-7);
    p.gain.own = n0;
    // moved half a metre: redrawn into the same arrays
    p.update('territory_tower', 0, 96.5, 100, 0, true, [94, 2, 100], SIZE, flat);
    p.setGain(g, flat);
    expect(p.gain.positions).toBe(arr);
    expect(p.gain.mesh.geometry.getAttribute('position').array).toBe(arr);
    // the server sent a new grid (a new array) at the same spot: redrawn with the new gain
    const g2 = terrGame();
    for (let j = 0; j < GRID; j++) for (let i = 100; i < 120; i++) g2.terr![j * GRID + i] = 1;
    const before = p.gain.own;
    p.setGain(g2, flat);
    expect(p.gain.own).toBeLessThan(before);
    expect(p.gain.positions).toBe(arr);
    // the frontier tower's smaller circle fits the buffers already made
    p.update('frontier_tower', 0, 96.5, 100, 0, true, [94, 2, 100], SIZE, flat);
    p.setGain(g2, flat);
    expect(p.gain.positions).toBe(arr);
  });

  it('uses the team B colour and bit for team B', () => {
    const p = new BuildPreview(new BuildingModels(syncBuilder));
    const g = terrGame(1);
    p.update('territory_tower', 1, 140, 120, 0, true, [138, 2, 120], SIZE, flat);
    p.setGain(g, flat);
    for (const [cx, cz] of gainCentres(p)) expect(cx >= 130 && cz >= 100).toBe(false); // B's own strip is not a gain
    const col = p.gain.mesh.geometry.getAttribute('color').array as Float32Array;
    expect(p.gain.own).toBeGreaterThan(0);
    const c = new THREE.Color(TEAM_COLOUR[1]);
    const cs = gainCentres(p);
    const q = cs.findIndex(([cx]) => cx >= 100 && cx < 130);
    expect(col[q * 12]).toBeCloseTo(c.r, 5);
  });
});

describe('build menu cost', () => {
  it('shows each cost and marks the ones the crystals held do not cover', () => {
    // war_5: building_cost_multiplier 0.65 — territory ceil(15×0.65) = 10, guard ceil(18×0.65) = 12, scaffold 0
    expect(costRow('territory_tower', 'war_5', 10)).toEqual({ cost: 10, short: false, text: '10 結晶' });
    expect(costRow('guard_tower', 'war_5', 10)).toEqual({ cost: 12, short: true, text: '12 結晶' });
    expect(costRow('scaffold', 'war_5', 0).short).toBe(false);
    expect(costRow('nope', 'war_5', 99)).toMatchObject({ short: true, text: '? 結晶' });
    expect(heldText(7)).toBe('所持 7 結晶');
  });
});
