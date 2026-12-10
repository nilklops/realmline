// Buildings and box meshes. The server's boxes message is exactly
// World.Boxes (map props, then completed buildings): it replaces the Wasm box
// set (WarState) and here the rendered boxes — a completed building is drawn
// at its box, and the client's own collision copy (Heightfield.props, used by
// the camera, aiming and feet placement) is replaced by the same list. A
// building under construction (not in boxes) is drawn as a frame that rises
// with its progress. Each building carries its team's flag: A a triangular
// pennant, B a swallowtail banner (shape and colour); the name plate adds
// the letter. The models are 4.4 cm voxels (voxbuildings.ts): one LOD per
// building (fine, then coarsened beyond VOX.propCoarseM), one shared
// material, geometry cached by type/team/size/10% progress step. Models are
// built in a worker; until one arrives the building keeps what it showed
// (a plain box at first, the last site step, or the site when it completes).
// The cage's pillars (team 2, Task 8) are drawn the same way, as ice columns with no flag: always
// complete, sized by the cage spec until their box arrives, cracking by HP (a new model at each
// third), and when one leaves the lists `onRemoved` lets the scene shatter it.
import { shadedBasic } from './look/sun';
import * as THREE from 'three/webgpu';
import { footprint } from './build';
import { CAGE } from './crafting';
import { TUNING } from './master';
import type { BoxJSON, BuildingJSON } from './protocol';
import { type Heightfield, type Prop, type V3 } from './terrain';
import { buildVoxProps, disposeVoxProps } from './voxprops';
import { BuildingModels, type BuildingModel, type ModelBuilder, crackStage, modelGrains, progressStep, roofHeightM } from './voxbuildings';
import { VOX } from './voxlook';

/** building IDs (build.IDBase = 3<<28); prop IDs are 1<<31|k */
export const BUILDING_ID_BASE = 3 << 28;
export const isPropBox = (id: number): boolean => id >= 2 ** 31;
/** a PvE arena's walkable floor slab (mapdata.FloorIDBase = 1<<31 | 1<<30): drawn by the mechanics view, not as rock */
export const isFloorBox = (id: number): boolean => id >= 2 ** 31 + 2 ** 30;
/** a hit building's shake: how long (ms) and how far at most (m) */
const SHAKE_MS = 150;
const SHAKE_M = 0.05;

interface Entry {
  id: number;
  grp: THREE.Group;
  key: string;
  /** fine model near, coarsened beyond VOX.propCoarseM (hidden until the first model is in) */
  lod: THREE.LOD;
  fine: THREE.Mesh;
  far: THREE.Mesh;
  /** a plain box shown until the first model is built (none when `prev` stands in) */
  placeholder: THREE.Mesh | null;
  model: BuildingModel | null;
  /** progress step of the model shown (NaN: none yet) and of the one wanted (1 = completed) */
  step: number;
  want: number;
  /** the model build in flight (its step and crack), cancelled when another is wanted or the entry goes */
  ticket: { step: number; crack: number; cancel: () => void } | null;
  /** crack stage wanted (a cage pillar's, by HP; 0 for every other kind) and of the model shown */
  crack: number;
  shownCrack: number;
  /** the entry this one replaced (a site that completed), still drawn until this one has a model */
  prev: Entry | null;
  type: string;
  team: number;
  size: V3;
  flag: boolean;
  /** a site under construction: the box it will fill (keeps grass out) */
  site?: BoxJSON;
  /** where the name plate goes (above the flag) */
  anchor: V3;
  /** the middle of the box */
  centre: V3;
}

export class BuildingLayer {
  readonly group = new THREE.Group();
  private entries = new Map<number, Entry>();
  /** buildings shaking from a hit: id → until (ms) */
  private readonly shaking = new Map<number, number>();
  private readonly models: BuildingModels;
  /** one material for every building: colour is in the vertices */
  private readonly material = shadedBasic();
  private readonly placeholderMat = new THREE.MeshBasicMaterial({ color: '#9a9286' });
  /** unit box standing on y = 0 (scaled per building) */
  private readonly placeholderGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  private readonly emptyGeo = new THREE.BufferGeometry();
  private propsGroup: THREE.Group;
  private propKey = '';
  list: BuildingJSON[] = [];
  boxes: BoxJSON[] = [];
  /** boxes that keep grass out: World.Boxes plus the sites under construction (a new array when they change) */
  grassBoxes: BoxJSON[] = [];
  /** building HP as last seen (buildings list, then hit{dst}) */
  readonly hp = new Map<number, { hp: number; maxHp: number }>();

  /** the cage pillar models built ahead (prewarmPillars) */
  private readonly warm: BuildingModel[] = [];
  /** a cage pillar left the lists (broken or expired): its type, box middle and size, to shatter it */
  private readonly onRemoved: ((type: string, centre: V3, size: V3) => void) | undefined;

  /** `builder` makes the model meshes (default: workers in the browser, synchronous in tests) */
  constructor(
    private readonly scene: THREE.Scene, private readonly mapProps: Prop[], private readonly hfProps: Prop[], propsGroup: THREE.Group, private readonly hf: Heightfield,
    opts: { builder?: ModelBuilder; onRemoved?: (type: string, centre: V3, size: V3) => void } = {},
  ) {
    this.models = new BuildingModels(opts.builder);
    this.onRemoved = opts.onRemoved;
    this.group.name = 'buildings';
    this.propsGroup = propsGroup;
    this.propKey = JSON.stringify(mapProps.map((p) => [p.min, p.max]));
    scene.add(this.group);
  }

  setBuildings(list: BuildingJSON[]): void {
    this.list = list;
    for (const b of list) this.hp.set(b.id, { hp: b.hp, maxHp: b.maxHp });
    this.rebuild();
  }

  /** boxes drawn by the mechanics view, not as rock (M4b: the bridge's crumbling railing piece) */
  private mechIds = new Set<number>();

  /** the prop-range boxes MechView draws (pve slabs of kind railing); redraws the props when the set changed */
  setMechIds(ids: number[]): void {
    const key = ids.slice().sort((a, b) => a - b).join(',');
    if (key === [...this.mechIds].sort((a, b) => a - b).join(',')) return;
    this.mechIds = new Set(ids);
    if (this.boxes.length) this.setBoxes(this.boxes);
  }

  /** boxes: exactly World.Boxes. Props are redrawn if theirs changed; the collision copy is replaced. */
  setBoxes(boxes: BoxJSON[]): void {
    this.boxes = boxes;
    const props: Prop[] = [];
    const bld: Prop[] = [];
    const floors: Prop[] = [];
    for (const b of boxes) {
      const p: Prop = { kind: 'building', min: b.min.map(Math.fround) as V3, max: b.max.map(Math.fround) as V3 };
      if (isFloorBox(b.id) || this.mechIds.has(b.id)) {
        p.kind = 'floor';
        floors.push(p); // walked on (the surface), drawn by MechView
      } else if (isPropBox(b.id)) {
        const k = b.id - 2 ** 31;
        p.kind = this.mapProps[k]?.kind ?? 'rock';
        props.push(p);
      } else bld.push(p);
    }
    this.hfProps.splice(0, this.hfProps.length, ...props, ...bld, ...floors);
    this.hf.propsChanged();
    const key = JSON.stringify(props.map((p) => [p.min, p.max]));
    if (key !== this.propKey) {
      // the prop set itself changed: redraw it from the boxes
      this.propKey = key;
      const parent = this.propsGroup.parent ?? this.scene;
      parent.remove(this.propsGroup);
      disposeVoxProps(this.propsGroup);
      this.propsGroup = buildVoxProps(props, this.hf);
      parent.add(this.propsGroup);
    }
    this.rebuild();
  }

  /**
   * Builds the cage pillar's models (whole, cracked, broken through) ahead of the first cage, so a cage
   * that lives 4 s is not drawn as plain boxes while its models are made. Every pillar box has the same
   * size (build.Site: sink below the lowest ground to the pillar height above it). The models are held
   * until dispose.
   */
  prewarmPillars(): void {
    if (this.warm.length) return;
    const s = CAGE.pillar_size_m, size: V3 = [s, Number(TUNING.building_sink_m ?? 0.5) + CAGE.pillar_height_m, s];
    for (const c of [0, 1, 2]) this.models.request(CAGE.pillar_type, 2, size, 1, false, (m) => this.warm.push(m), c);
  }

  hit(id: number, amount: number): void {
    const h = this.hp.get(id);
    if (h) h.hp = Math.max(0, h.hp - amount);
    const e = this.entries.get(id);
    if (e) this.restage(e);
  }

  /** a cage pillar whose HP crossed a third asks for its cracked model (the whole one stays until it is in) */
  private restage(e: Entry): void {
    if (e.type !== CAGE.pillar_type) return;
    const h = this.hp.get(e.id);
    const c = h ? crackStage(h.hp, h.maxHp) : 0;
    if (c === e.crack) return;
    e.crack = c;
    this.request(e);
  }

  /** a hit shakes the building a little for SHAKE_MS (spec 6.11); an unknown id is ignored */
  shake(id: number, now: number): void {
    if (this.entries.has(id)) this.shaking.set(id, now + SHAKE_MS);
  }

  /** moves each shaking building's group by at most SHAKE_M, back to rest when its shake is over */
  stepShake(now: number): void {
    for (const [id, until] of this.shaking) {
      const grp = this.entries.get(id)?.grp;
      const k = (until - now) / SHAKE_MS;
      if (!grp || k <= 0) {
        grp?.position.set(0, 0, 0);
        this.shaking.delete(id);
        continue;
      }
      grp.position.set(SHAKE_M * Math.min(1, k) * Math.sin(now * 0.19), 0, SHAKE_M * Math.min(1, k) * Math.cos(now * 0.23));
    }
  }

  /** redraws buildings whose shape changed (done, box, type, team) */
  private rebuild(): void {
    const boxById = new Map(this.boxes.filter((b) => !isPropBox(b.id)).map((b) => [b.id, b]));
    const want = new Map<number, { b?: BuildingJSON; box?: BoxJSON }>();
    for (const b of this.list) want.set(b.id, { b, box: b.done ? boxById.get(b.id) : undefined });
    for (const [id, box] of boxById) if (!want.has(id)) want.set(id, { box });
    for (const [id, e] of this.entries) {
      if (want.has(id)) continue;
      this.drop(id, e);
      if (e.type !== CAGE.pillar_type) continue;
      this.hp.delete(id); // a pillar id never comes back
      this.onRemoved?.(e.type, e.centre, e.size);
    }
    for (const [id, w] of want) {
      const key = JSON.stringify([w.b?.type, w.b?.team, w.b?.done, w.b?.x, w.b?.z, w.b?.rot, w.box?.min, w.box?.max]);
      const e = this.entries.get(id);
      if (e && e.key === key) continue;
      // a pillar going (out of the list or the boxes first, the other message to follow) stays as it is until both say so
      if (e && e.type === CAGE.pillar_type && e.model && (!w.b || !w.box)) continue;
      // a changed building (a site completing): the old one stays drawn until the new model is in
      let prev: Entry | null = null;
      if (e) {
        this.entries.delete(id);
        this.cancel(e);
        if (e.model) {
          this.unshow(e.prev);
          e.prev = null;
          prev = e;
        } else {
          prev = e.prev;
          e.prev = null;
          this.unshow(e);
        }
      }
      this.entries.set(id, this.make(id, key, w.b, w.box, prev));
    }
    for (const e of this.entries.values()) this.restage(e);
    const sites = [...this.entries.values()].flatMap((e) => (e.site ? [e.site] : []));
    const grass = [...this.boxes, ...sites];
    if (JSON.stringify(grass) !== JSON.stringify(this.grassBoxes)) this.grassBoxes = grass;
  }

  private drop(id: number, e: Entry): void {
    this.unshow(e);
    this.entries.delete(id);
  }

  /** takes an entry (and the one it replaced) off the screen: its model back to the cache, its build cancelled */
  private unshow(e: Entry | null): void {
    if (!e) return;
    this.cancel(e);
    this.group.remove(e.grp);
    if (e.model) this.models.release(e.model);
    e.model = null;
    this.unshow(e.prev);
    e.prev = null;
  }

  private cancel(e: Entry): void {
    e.ticket?.cancel();
    e.ticket = null;
  }

  /** shows model `m` (built at `step`); the previous one goes back to the cache, a replaced entry goes */
  private show(e: Entry, m: BuildingModel, step: number): void {
    if (e.model) this.models.release(e.model);
    e.model = m;
    e.step = step;
    e.fine.geometry = m.fine;
    e.far.geometry = m.far;
    e.lod.visible = true;
    if (e.placeholder) {
      e.grp.remove(e.placeholder);
      e.placeholder = null;
    }
    this.unshow(e.prev);
    e.prev = null;
  }

  /** asks for the wanted model: shown now if cached, else when its build arrives (the old one stays until then) */
  private request(e: Entry): void {
    if (Number.isNaN(e.want)) return; // a site before its first frame()
    if (e.want === e.step && e.crack === e.shownCrack) {
      this.cancel(e);
      return;
    }
    if (e.ticket?.step === e.want && e.ticket.crack === e.crack) return;
    this.cancel(e);
    const step = e.want, crack = e.crack;
    let now = false;
    const cancel = this.models.request(e.type, e.team, e.size, step, e.flag, (m) => {
      now = true;
      e.ticket = null;
      e.shownCrack = crack;
      this.show(e, m, step);
    }, crack);
    if (!now) e.ticket = { step, crack, cancel };
  }

  private make(id: number, key: string, b: BuildingJSON | undefined, box: BoxJSON | undefined, prev: Entry | null): Entry {
    const grp = new THREE.Group();
    const team = b?.team ?? 0;
    // a cage pillar: no build menu entry, footprint or height in the tuning; the cage spec sizes it
    const pillar = b?.type === CAGE.pillar_type;
    let minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number;
    if (box) {
      [minX, minY, minZ] = box.min;
      [maxX, maxY, maxZ] = box.max;
    } else {
      const half = CAGE.pillar_size_m / 2;
      const fr = pillar ? { minX: b!.x - half, minZ: b!.z - half, maxX: b!.x + half, maxZ: b!.z + half } : footprint(b!.type, b!.x, b!.z, b!.rot);
      const hs = [this.hf.heightAt(fr.minX, fr.minZ), this.hf.heightAt(fr.maxX, fr.minZ), this.hf.heightAt(fr.minX, fr.maxZ), this.hf.heightAt(fr.maxX, fr.maxZ)];
      minX = fr.minX; minZ = fr.minZ; maxX = fr.maxX; maxZ = fr.maxZ;
      minY = Math.min(...hs) - Number(TUNING.building_sink_m ?? 0.5);
      // build.Site: a pillar rises its height above the lowest ground under it, a building above the highest
      maxY = pillar ? Math.min(...hs) + CAGE.pillar_height_m : Math.max(...hs) + (TUNING.building_heights[b!.type] ?? 3);
    }
    const sx = maxX - minX, sy = maxY - minY, sz = maxZ - minZ;
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    // the model's height is rounded up (modelGrains) so boxes on slightly different ground share
    // one: its top is the box's top and the extra sinks below the box's bottom (already underground)
    const modelH = modelGrains([sx, sy, sz])[1] * VOX.propGrain;
    // a pillar is never a site (no construction frame)
    const done = !b || b.done || pillar;
    const type = b?.type ?? '';
    const size: V3 = [sx, sy, sz];
    // the model: drawn at the box (a site: stone up to its progress inside a scaffold of the full box);
    // the team flag on its pole is part of it (A triangle pennant, B swallowtail). It is built in
    // frame() (a site's step needs the server time); a plain box stands in until then.
    const fine = new THREE.Mesh(this.emptyGeo, this.material);
    const far = new THREE.Mesh(this.emptyGeo, this.material);
    const lod = new THREE.LOD();
    lod.addLevel(fine, 0);
    lod.addLevel(far, VOX.propCoarseM);
    lod.position.set(cx, maxY - modelH, cz);
    lod.name = `building-${type || 'box'}-${id}`;
    lod.visible = false;
    grp.add(lod);
    // the plain box until the first model, unless the building it replaces is still drawn
    let placeholder: THREE.Mesh | null = null;
    if (!prev) {
      placeholder = new THREE.Mesh(this.placeholderGeo, this.placeholderMat);
      placeholder.position.set(cx, minY, cz);
      placeholder.scale.set(sx, done ? sy : 0.05 * sy, sz);
      grp.add(placeholder);
    }
    grp.userData.id = id;
    this.group.add(grp);
    const roofH = done ? roofHeightM(type, size) : 0;
    // plate: above a finished building; at a site, low on the frame (a tall frame would put it off screen)
    const anchorY = done ? maxY + roofH + 3 : minY + Math.min(sy * 0.5, 3.5) + 1;
    const site: BoxJSON | undefined = done ? undefined : { id, min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
    // neutral (team 2) pillars carry no team flag
    const e: Entry = {
      id, grp, key, lod, fine, far, placeholder, model: null, step: NaN, want: NaN, ticket: null, crack: 0, shownCrack: 0, prev, type, team, size,
      flag: !!b && team < 2, site, anchor: [cx, anchorY, cz], centre: [cx, (minY + maxY) / 2, cz],
    };
    if (done) {
      e.want = 1;
      this.request(e);
    }
    return e;
  }

  /** Construction progress by server time (asks for a site's next step); returns plate anchor points for the HUD. */
  frame(serverNow: number, buildMsOf: (type: string) => number): { id: number; x: number; y: number; z: number; b: BuildingJSON | undefined }[] {
    const out: { id: number; x: number; y: number; z: number; b: BuildingJSON | undefined }[] = [];
    const byId = new Map(this.list.map((b) => [b.id, b]));
    for (const e of this.entries.values()) {
      const b = byId.get(e.id);
      if (e.site && b) {
        const total = buildMsOf(b.type) || 1;
        const t = Math.max(0, Math.min(1, 1 - (b.doneAtMs - serverNow) / total));
        const want = progressStep(Math.min(t, 0.99)); // a site stays a site until the server says done
        if (want !== e.want) {
          e.want = want;
          e.placeholder?.scale.setY(Math.max(0.05, want) * e.size[1]);
          this.request(e);
        }
      }
      out.push({ id: e.id, x: e.anchor[0], y: e.anchor[1], z: e.anchor[2], b });
    }
    return out;
  }

  /** buildings waiting for a model build (for tests and the debug readout) */
  get queued(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.ticket) n++;
    return n;
  }

  /** the model cache (the build preview shows the same models) */
  get modelCache(): BuildingModels {
    return this.models;
  }

  /** models made and the main-thread time spent wrapping them in geometry (ms, total) */
  get modelStats(): { builds: number; applyMs: number } {
    return { builds: this.models.builds, applyMs: this.models.applyMs };
  }

  dispose(): void {
    for (const [id, e] of this.entries) this.drop(id, e);
    for (const m of this.warm) this.models.release(m);
    this.warm.length = 0;
    this.models.dispose();
    this.material.dispose();
    this.placeholderMat.dispose();
    this.placeholderGeo.dispose();
    this.emptyGeo.dispose();
  }
}
