import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { BUILDING_ID_BASE, BuildingLayer } from './buildings';
import type { BoxJSON, BuildingJSON } from './protocol';
import { Heightfield } from './terrain';
import { type BuildingModels, type ModelArrays, type ModelBuilder, type ModelRequest, syncBuilder } from './voxbuildings';
import { buildModelArrays } from './voxbuildmodel';
import { CAGE } from './crafting';
import { VOX } from './voxlook';

const n = 65;
const hf = new Heightfield(new Float32Array(n * n).fill(10), n, 1, 64);
const BUILD_MS = 10_000;
const SN = 1_000_000;

/** builds only when told to: each job runs (and is delivered, even if cancelled: a build that had started) on flush */
class Deferred implements ModelBuilder {
  jobs: { req: ModelRequest; done: (r: ModelArrays) => void; cancelled: boolean }[] = [];
  build(req: ModelRequest, done: (r: ModelArrays) => void): () => void {
    const j = { req, done, cancelled: false };
    this.jobs.push(j);
    return () => (j.cancelled = true);
  }
  /** runs the jobs (all, or those matching), in order or reversed */
  flush(pick: (j: Deferred['jobs'][number]) => boolean = () => true, reverse = false): void {
    const run = this.jobs.filter(pick);
    this.jobs = this.jobs.filter((j) => !pick(j));
    for (const j of reverse ? run.reverse() : run) j.done(buildModelArrays(j.req));
  }
  get open(): number {
    return this.jobs.filter((j) => !j.cancelled).length;
  }
  dispose(): void {}
}

function layer(builder: ModelBuilder = new Deferred()) {
  const L = new BuildingLayer(new THREE.Scene(), [], [], new THREE.Group(), hf, { builder });
  const models = (L as unknown as { models: BuildingModels }).models;
  return { L, models, d: builder as Deferred };
}
const bld = (k: number, over: Partial<BuildingJSON> = {}): BuildingJSON => ({
  id: BUILDING_ID_BASE + k, type: 'scaffold', team: k % 2, hp: 500, maxHp: 500, x: 8 + 6 * k, y: 0, z: 20, rot: 0, done: true, doneAtMs: 1, owner: 0, ...over,
});
/** a site at progress p at server time SN */
const site = (k: number, p: number) => bld(k, { done: false, doneAtMs: SN + (1 - p) * BUILD_MS });
const boxOf = (b: BuildingJSON, h: number): BoxJSON => ({ id: b.id, min: [b.x - 1.5, 9.5, b.z - 1.5], max: [b.x + 1.5, 9.5 + h, b.z + 1.5] });
const lodOf = (L: BuildingLayer, b: BuildingJSON) => L.group.getObjectByName(`building-${b.type}-${b.id}`) as THREE.LOD;
const fineGeo = (L: BuildingLayer, b: BuildingJSON) => (lodOf(L, b).levels[0].object as THREE.Mesh).geometry;
const frame = (L: BuildingLayer, sn = SN) => L.frame(sn, () => BUILD_MS);

const isPlaceholder = (o: THREE.Object3D) => (o as THREE.Mesh).isMesh && (o as THREE.Mesh).geometry.type === 'BoxGeometry';
const placeholders = (L: BuildingLayer) => {
  let n = 0;
  L.group.traverse((o) => (isPlaceholder(o) ? n++ : 0));
  return n;
};

describe('BuildingLayer model builds', { timeout: 30_000 }, () => {
  it('builds nothing on the main thread; a plain box stands in until the model arrives', () => {
    const { L, models, d } = layer();
    const list = [0, 1, 2].map((k) => bld(k));
    L.setBuildings(list);
    L.setBoxes(list.map((b, k) => boxOf(b, 1.7 + 0.3 * k))); // different sizes: no shared models
    frame(L);
    expect(models.builds).toBe(0);
    expect(d.open).toBe(3);
    expect(L.queued).toBe(3);
    expect(lodOf(L, list[0]).visible).toBe(false);
    expect(placeholders(L)).toBe(3);
    d.flush();
    expect(models.builds).toBe(3);
    expect(L.queued).toBe(0);
    for (const b of list) expect(lodOf(L, b).visible).toBe(true);
    expect(placeholders(L)).toBe(0);
    // the far mesh comes with the model: coarser, and not the fine one
    const far = (lodOf(L, list[0]).levels[1].object as THREE.Mesh).geometry;
    expect(far !== fineGeo(L, list[0])).toBe(true);
    expect(far.getIndex()!.count).toBeGreaterThan(0);
    expect(far.getIndex()!.count).toBeLessThan(fineGeo(L, list[0]).getIndex()!.count);
    L.dispose();
  });

  it('shares one build between buildings with the same model, with a reference each', () => {
    const { L, models, d } = layer();
    const a = bld(0), b = bld(2); // same team and type
    L.setBuildings([a, b]);
    L.setBoxes([boxOf(a, 1.7), boxOf(b, 1.7)]);
    expect(d.jobs.length).toBe(1);
    d.flush();
    expect(fineGeo(L, a) === fineGeo(L, b)).toBe(true);
    L.setBuildings([b]);
    L.setBoxes([boxOf(b, 1.7)]);
    expect(models.counts).toEqual({ live: 1, idle: 0 });
    L.setBuildings([]);
    L.setBoxes([]);
    expect(models.counts).toEqual({ live: 0, idle: 1 });
    L.dispose();
  });

  it('keeps a site\'s model until the next step arrives, and drops stale steps', () => {
    const { L, models, d } = layer();
    const a = site(0, 0.62);
    L.setBuildings([a]);
    frame(L);
    expect(d.jobs.map((j) => j.req.step)).toEqual([0.6]); // its real step first, no step 0
    d.flush();
    const k = (p: number) => models.key('scaffold', a.team, [3, 10 + 1.2 - 9.5, 3], p);
    const at60 = fineGeo(L, a);
    frame(L, SN + 0.1 * BUILD_MS); // 72%
    expect(fineGeo(L, a) === at60).toBe(true); // still the 60% model while 70% is built
    frame(L, SN + 0.2 * BUILD_MS); // 82%: the 70% build is not wanted any more
    expect(d.jobs.map((j) => [j.req.step, j.cancelled])).toEqual([[0.7, true], [0.8, false]]);
    expect(fineGeo(L, a) === at60).toBe(true);
    d.flush(() => true, true); // the 80% result first, then the stale 70% one
    const shown = fineGeo(L, a);
    expect(shown !== at60).toBe(true);
    const m80 = models.acquire(k(0.8))!;
    expect(shown === m80.fine).toBe(true);
    models.release(m80);
    expect(models.acquire(k(0.7))).toBeNull(); // the stale result made no geometry
    expect(models.builds).toBe(2);
    expect(models.counts).toEqual({ live: 1, idle: 1 }); // 80% shown, 60% idle
    L.dispose();
  });

  it('a completing site stays drawn (no plain box) until the completed model arrives', () => {
    const { L, models, d } = layer();
    const s = site(0, 0.95);
    L.setBuildings([s]);
    frame(L);
    d.flush();
    const siteGrp = lodOf(L, s).parent!;
    const done = { ...s, done: true };
    L.setBuildings([done]);
    L.setBoxes([boxOf(done, 1.7)]);
    frame(L);
    expect(placeholders(L)).toBe(0);
    expect(siteGrp.parent === L.group).toBe(true); // the site is still drawn
    expect(L.group.children.length).toBe(2);
    expect(d.open).toBe(1);
    d.flush();
    expect(siteGrp.parent).toBeNull();
    expect(L.group.children.length).toBe(1);
    expect(lodOf(L, done).visible).toBe(true);
    expect(models.counts).toEqual({ live: 1, idle: 1 }); // the site's model went back to the cache
    L.dispose();
  });

  it('a building removed while its model is built: the result is discarded', () => {
    const { L, models, d } = layer();
    const a = bld(0), b = bld(1);
    L.setBuildings([a, b]);
    L.setBoxes([boxOf(a, 1.7), boxOf(b, 1.9)]);
    L.setBuildings([b]);
    L.setBoxes([boxOf(b, 1.9)]);
    expect(d.open).toBe(1); // a's build (and builds for the boxes before setBoxes) cancelled
    expect(d.jobs.length).toBeGreaterThan(1);
    d.flush(); // they all deliver; only b's makes a model
    expect(models.builds).toBe(1);
    expect(models.counts).toEqual({ live: 1, idle: 0 });
    expect(L.group.children.length).toBe(1);
    L.setBuildings([]);
    L.setBoxes([]);
    L.dispose();
    d.flush();
  });

  it('rounds the model height up to 0.25 m: boxes on uneven ground share a model that covers them', () => {
    const { L, models, d } = layer();
    const a = bld(0), b = bld(2);
    const ba = boxOf(a, 1.8), bb = boxOf(b, 1.85);
    bb.min[1] -= 0.1; // lower ground under b
    L.setBoxes([ba, bb]); // boxes only (no list): plain stone, no flag
    expect(d.jobs.length).toBe(1);
    d.flush();
    expect(models.builds).toBe(1);
    for (const box of [ba, bb]) {
      const lod = L.group.getObjectByName(`building-box-${box.id}`) as THREE.LOD;
      const geo = (lod.levels[0].object as THREE.Mesh).geometry;
      geo.computeBoundingBox();
      const bb3 = geo.boundingBox!.clone().translate(lod.position);
      for (const a3 of [0, 2] as const) {
        const ax = a3 === 0 ? 'x' : 'z';
        expect(Math.abs(bb3.min[ax] - box.min[a3])).toBeLessThanOrEqual(0.05);
        expect(Math.abs(bb3.max[ax] - box.max[a3])).toBeLessThanOrEqual(0.05);
      }
      expect(Math.abs(bb3.max.y - box.max[1])).toBeLessThanOrEqual(0.05);
      expect(bb3.min.y).toBeLessThanOrEqual(box.min[1] + 0.05);
      expect(bb3.min.y).toBeGreaterThan(box.min[1] - 0.25 - 0.05);
    }
    L.dispose();
  });

  it('builds at once with a synchronous builder', () => {
    const { L, models } = layer(syncBuilder);
    const list = [0, 1, 2, 3].map((k) => bld(k));
    L.setBuildings(list);
    L.setBoxes(list.map((b, k) => boxOf(b, 1.7 + 0.3 * k)));
    expect(models.builds).toBeGreaterThanOrEqual(4);
    expect(L.queued).toBe(0);
    for (const b of list) expect(lodOf(L, b).visible).toBe(true);
    L.dispose();
  });

  it('keeps grass out of sites as well as boxes', () => {
    const { L } = layer();
    const done = bld(0), s = site(1, 0.3);
    L.setBuildings([done, s]);
    const box = boxOf(done, 1.7);
    L.setBoxes([box]);
    const ids = L.grassBoxes.map((g) => g.id);
    expect(ids).toEqual([done.id, s.id]);
    const sb = L.grassBoxes[1];
    expect(sb.min[0]).toBeCloseTo(s.x - 1.5, 6);
    expect(sb.max[2]).toBeCloseTo(s.z + 1.5, 6);
    expect(sb.max[1]).toBeGreaterThan(10);
    const before = L.grassBoxes;
    L.setBuildings([done, s]);
    expect(L.grassBoxes === before).toBe(true); // unchanged: same array
    L.setBuildings([done]);
    expect(L.grassBoxes.map((g) => g.id)).toEqual([done.id]);
    L.dispose();
  });
  it('shake moves a building for 150 ms, then restores it', () => {
    const { L } = layer();
    L.setBuildings([bld(0)]);
    const grp = (L as unknown as { entries: Map<number, { grp: THREE.Group }> }).entries.get(BUILDING_ID_BASE)!.grp;
    const rest = grp.position.clone();
    L.shake(BUILDING_ID_BASE, 1000);
    L.stepShake(1010);
    expect(grp.position.distanceTo(rest)).toBeGreaterThan(0);
    expect(grp.position.distanceTo(rest)).toBeLessThanOrEqual(0.05 + 1e-9);
    L.stepShake(1150);
    expect(grp.position.equals(rest)).toBe(true);
    L.shake(12345, 0); // unknown id: ignored
  });
});

describe('cage pillars (Task 8)', { timeout: 30_000 }, () => {
  /** 8 team-2 pillars on the 3 m ring round (40, 30), boxes from the ground (10) − sink to the pillar height */
  const ring = () => {
    const s = CAGE.pillar_size_m / 2;
    const list: BuildingJSON[] = [], boxes: BoxJSON[] = [];
    for (let k = 0; k < CAGE.pillars; k++) {
      const a = (k * 2 * Math.PI) / CAGE.pillars, x = 40 + Math.cos(a) * CAGE.ring_radius_m, z = 30 + Math.sin(a) * CAGE.ring_radius_m;
      const b = bld(50 + k, { type: CAGE.pillar_type, team: 2, hp: CAGE.pillar_hp, maxHp: CAGE.pillar_hp, x, y: 10, z });
      list.push(b);
      boxes.push({ id: b.id, min: [x - s, 9.5, z - s], max: [x + s, 10 + CAGE.pillar_height_m, z + s] });
    }
    return { list, boxes };
  };
  const prop: BoxJSON = { id: 2 ** 31, min: [2, 10, 2], max: [4, 11, 4] };
  const pillarLods = (L: BuildingLayer) => {
    const out: THREE.Object3D[] = [];
    L.group.traverse((o) => (o.name.startsWith(`building-${CAGE.pillar_type}-`) ? out.push(o) : 0));
    return out;
  };

  it('cage pillars render and leave', () => {
    const hfProps: { kind: string; min: [number, number, number]; max: [number, number, number] }[] = [];
    const removed: { type: string; centre: number[] }[] = [];
    const L = new BuildingLayer(new THREE.Scene(), [{ kind: 'rock', min: [2, 10, 2], max: [4, 11, 4] }], hfProps, new THREE.Group(), hf, {
      builder: syncBuilder, onRemoved: (type, centre) => removed.push({ type, centre: [...centre] }),
    });
    const other = bld(0);
    L.setBuildings([other]);
    L.setBoxes([prop, boxOf(other, 1.7)]);
    expect(hfProps).toHaveLength(2);
    const before = L.grassBoxes.map((b) => b.id);

    const { list, boxes } = ring();
    L.setBuildings([other, ...list]);
    L.setBoxes([prop, boxOf(other, 1.7), ...boxes]);
    const lods = pillarLods(L);
    expect(lods).toHaveLength(8);
    for (const o of lods) expect(o.visible).toBe(true);
    expect(hfProps).toHaveLength(2 + 8);
    // a pillar stands as tall as the cage says, above the ground it stands on
    const bb = new THREE.Box3().setFromObject(lods[0]);
    expect(bb.max.y).toBeCloseTo(10 + CAGE.pillar_height_m, 1);
    expect(bb.max.x - bb.min.x).toBeCloseTo(CAGE.pillar_size_m, 1);

    // gone from the lists: the meshes go, the grass boxes and the collision copy are back to before, and each pillar shatters
    L.setBuildings([other]);
    L.setBoxes([prop, boxOf(other, 1.7)]);
    expect(pillarLods(L)).toHaveLength(0);
    expect(hfProps).toHaveLength(2);
    expect(L.grassBoxes.map((b) => b.id)).toEqual(before);
    expect(removed).toHaveLength(8);
    expect(removed.every((r) => r.type === CAGE.pillar_type)).toBe(true);
    expect(removed[0].centre[1]).toBeGreaterThan(10);
    // the other order (the boxes go first): the pillars stay drawn until the list drops them too
    L.setBuildings([other, ...list]);
    L.setBoxes([prop, boxOf(other, 1.7), ...boxes]);
    L.setBoxes([prop, boxOf(other, 1.7)]);
    expect(pillarLods(L)).toHaveLength(8);
    expect(removed).toHaveLength(8);
    L.setBuildings([other]);
    expect(pillarLods(L)).toHaveLength(0);
    expect(removed).toHaveLength(16);
    // an ordinary building leaving does not shatter
    L.setBuildings([]);
    L.setBoxes([prop]);
    expect(removed).toHaveLength(16);
    L.dispose();
  });

  it('team-2 pillars carry no flag; a pillar before its box still has the cage size', () => {
    const d = new Deferred();
    const { L } = layer(d);
    const { list } = ring();
    L.setBuildings(list.slice(0, 1)); // the list before the boxes: no box yet, drawn from the cage spec
    expect(d.jobs).toHaveLength(1);
    expect(d.jobs[0].req.flag).toBe(false);
    expect(d.jobs[0].req.type).toBe(CAGE.pillar_type);
    const g = VOX.propGrain;
    expect(d.jobs[0].req.n[0] * g).toBeCloseTo(CAGE.pillar_size_m, 1);
    expect(d.jobs[0].req.n[1] * g).toBeGreaterThanOrEqual(CAGE.pillar_height_m);
    L.dispose();
  });

  it('prewarm builds the three pillar models once; a cage then needs no build', () => {
    const d = new Deferred();
    const { L, models } = layer(d);
    L.prewarmPillars();
    L.prewarmPillars();
    expect(d.jobs.map((j) => j.req.crack ?? 0)).toEqual([0, 1, 2]);
    d.flush();
    expect(models.builds).toBe(3);
    const { list, boxes } = ring();
    L.setBuildings(list);
    L.setBoxes(boxes);
    expect(d.jobs).toHaveLength(0);
    expect(pillarLods(L).every((o) => o.visible)).toBe(true);
    L.dispose();
  });

  it('a hit pillar cracks: a new model at each third of its HP', () => {
    const d = new Deferred();
    const { L } = layer(d);
    const { list, boxes } = ring();
    L.setBuildings(list.slice(0, 1));
    L.setBoxes(boxes.slice(0, 1));
    d.flush();
    const id = list[0].id;
    expect(d.jobs).toHaveLength(0);
    L.hit(id, 10); // 80 / 90: still whole
    expect(d.jobs).toHaveLength(0);
    L.hit(id, 25); // 55 / 90: the first cracks
    expect(d.jobs.map((j) => j.req.crack)).toEqual([1]);
    d.flush();
    L.hit(id, 30); // 25 / 90: broken through
    expect(d.jobs.map((j) => j.req.crack)).toEqual([2]);
    d.flush();
    // an ordinary building takes hits without a new model
    L.setBuildings([...list.slice(0, 1), bld(0)]);
    d.flush();
    L.hit(BUILDING_ID_BASE, 400);
    expect(d.jobs).toHaveLength(0);
    L.dispose();
  });
});
