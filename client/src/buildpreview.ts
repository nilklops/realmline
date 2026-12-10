// Build preview (build mode, own screen only): a translucent copy of the real building model at
// the ghost's spot, tinted cool green when the placement looks fine and red when it does not,
// over the footprint outline; and the placement aids drawn on the ground: the construction reach
// around the player, the territory a tower would add (the very cells it gains, tinted in the team
// colour, with a bold edge at the circle and arrows at the ghost's foot pointing to where the gain
// lies, so it reads at play distance) and the attack range of a building that shoots (guard tower). The model comes from the buildings' model cache
// (the same geometry the world draws; asked for only when type, team, turn or height step
// change). All ground marks are fixed-size meshes rewritten in place, so nothing is allocated per
// frame; only the marks in use are visible (model + outline + reach, plus 1-2 for a tower).
import * as THREE from 'three/webgpu';
import { TEAM_COLOUR } from './hud/war';
import { MASTER, TUNING, building, buildingStats } from './master';
import { MODEL_HEIGHT_STEP_M, modelGrains, type BuildingModel } from './voxbuildings';
import { VOX } from './voxlook';

/** what the preview needs of the model cache (BuildingModels) */
export interface PreviewModels {
  request(type: string, team: number, size: readonly number[], progress: number, flag: boolean, cb: (m: BuildingModel) => void): () => void;
  release(m: BuildingModel): void;
}

export type HeightFn = (x: number, z: number) => number;

/** ghost tint: valid (cool green-cyan) and invalid (red) */
export const PREVIEW_OK = '#7ff0d8';
export const PREVIEW_BAD = '#ff5a4a';
const MODEL_OPACITY = 0.62;
/** lift of the ground marks above the sim ground (the voxel ground steps up to 0.125 m) */
const LIFT_FILL = 0.16;
const LIFT_ARROW = 0.22;
const LIFT_EDGE = 0.2;
const SEGMENTS = 96;
/** a mark is re-draped when its centre moves more than this (m) or its radius changes */
const MOVE_EPS = 0.05;

/** territory circle radius of a type on this map (territory_radius_blocks × size/8), 0 if none */
export const territoryRadius = (type: string, size: number): number => (building(type)?.territory_radius_blocks ?? 0) * (size / 8);

/** gain cell look: opacity of the tinted cells, inset of each cell (share of its side) */
export const GAIN_OPACITY = 0.55;
const GAIN_INSET = 0.07;
/** arrows at the ghost's foot: one per sector, pointing out to the gain in that direction */
export const ARROW_SECTORS = 16;

/** the attack range of a building that shoots (m), 0 if it does not */
export const attackRange = (type: string): number => (type === 'guard_tower' ? Number(MASTER.config.guard_tower_range_m) : 0);

/** the rings shown for a type on a map of `size` m: construction reach (always), territory and attack (0 = none) */
export function previewRings(type: string, size: number): { reach: number; territory: number; attack: number } {
  return { reach: Number(MASTER.config.construction_range_m), territory: territoryRadius(type, size), attack: attackRange(type) };
}

/** a build menu row's cost and whether the crystals held fall short of it */
export function costRow(type: string, mode: string, held: number): { cost: number; short: boolean; text: string } {
  const cost = buildingStats(type, mode)?.cost ?? NaN;
  return { cost, short: !(held >= cost), text: `${Number.isFinite(cost) ? cost : '?'} 結晶` };
}

/** the held-crystals line of the build menu */
export const heldText = (held: number): string => `所持 ${held} 結晶`;

/**
 * A flat ring or disc (annulus rIn..rOut, `rows` vertex rings across, SEGMENTS around) draped on
 * the ground; its vertex buffer is made once and rewritten in place.
 */
export class DrapedAnnulus {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshBasicMaterial;
  private readonly pos: Float32Array;
  private readonly attr: THREE.BufferAttribute;
  private cx = NaN;
  private cz = NaN;
  private rIn = NaN;
  private rOut = NaN;

  constructor(private readonly rows: number, colour: string, opacity: number, private readonly lift: number, renderOrder: number) {
    const n = SEGMENTS, rw = rows + 1;
    this.pos = new Float32Array(n * rw * 3);
    const idx = new Uint32Array(n * rows * 6);
    let k = 0;
    for (let s = 0; s < n; s++) {
      const s1 = (s + 1) % n;
      for (let r = 0; r < rows; r++) {
        const a = s * rw + r, b = s * rw + r + 1, c = s1 * rw + r, d = s1 * rw + r + 1;
        idx.set([a, c, b, b, c, d], k);
        k += 6;
      }
    }
    const geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.material = new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.renderOrder = renderOrder;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** the vertex positions (tests) */
  get positions(): Float32Array {
    return this.pos;
  }

  /** shows the annulus at (x, z); re-drapes only when it moved or changed size */
  set(x: number, z: number, rIn: number, rOut: number, heightAt: HeightFn): void {
    this.mesh.visible = rOut > 0;
    if (rOut <= 0) return;
    if (Math.abs(x - this.cx) < MOVE_EPS && Math.abs(z - this.cz) < MOVE_EPS && rIn === this.rIn && rOut === this.rOut) return;
    this.cx = x;
    this.cz = z;
    this.rIn = rIn;
    this.rOut = rOut;
    const n = SEGMENTS, rw = this.rows + 1, p = this.pos;
    for (let s = 0; s < n; s++) {
      const a = (s / n) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      for (let r = 0; r < rw; r++) {
        const rad = rIn + ((rOut - rIn) * r) / this.rows;
        const px = x + ca * rad, pz = z + sa * rad, o = (s * rw + r) * 3;
        p[o] = px;
        p[o + 1] = heightAt(px, pz) + this.lift;
        p[o + 2] = pz;
      }
    }
    this.attr.needsUpdate = true;
  }

  hide(): void {
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

/** what a tower would do to the territory: the grid cells it gains (scratch buffers, reused) */
export interface GainInput {
  /** decoded territory grid (0 none, 1 A, 2 B, 3 both), null = none yet (all neutral) */
  terr: Uint8Array | null;
  /** Territory mask (cells that count) */
  mask: Uint8Array;
  grid: number;
  size: number;
  team: number;
}

/**
 * The cells a territory circle at (x, z) r gains for `team` (war.Territory.fill: a cell is in the
 * circle when its centre is within r), drawn as tinted, slightly inset quads draped on the ground:
 * cells that turn ours (neutral → own) in the team colour, cells taken into dispute (enemy → both)
 * paler. Cells already ours are not drawn, so only the gain shows. Also counts the gain per
 * direction sector around (x, z) for the arrows. Buffers grow only when a bigger circle needs it.
 */
export class GainCells {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshBasicMaterial;
  /** cells drawn: own gain, disputed */
  own = 0;
  disputed = 0;
  /** gain cells per direction sector (sector k is centred on angle k·2π/ARROW_SECTORS) */
  readonly sectors = new Float32Array(ARROW_SECTORS);
  private cap = 0;
  private pos = new Float32Array(0);
  private col = new Float32Array(0);
  private corners = new Float32Array(0);
  private readonly cOwn = new THREE.Color();
  private readonly cDisp = new THREE.Color();
  private readonly white = new THREE.Color('#ffffff');

  constructor(colour: string) {
    this.material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: GAIN_OPACITY, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.renderOrder = 3;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.setColour(colour);
  }

  setColour(colour: string): void {
    this.cOwn.set(colour);
    this.cDisp.copy(this.cOwn).lerp(this.white, 0.4);
  }

  /** the vertex positions (tests) */
  get positions(): Float32Array {
    return this.pos;
  }

  /** grows the buffers to hold `quads` cells (rare: once per bigger circle) */
  private ensure(quads: number, cornerN: number): void {
    if (this.corners.length < cornerN) this.corners = new Float32Array(cornerN);
    if (quads <= this.cap) return;
    this.cap = quads;
    this.pos = new Float32Array(quads * 12);
    this.col = new Float32Array(quads * 12);
    const idx = new Uint32Array(quads * 6);
    for (let q = 0; q < quads; q++) idx.set([q * 4, q * 4 + 2, q * 4 + 1, q * 4 + 1, q * 4 + 2, q * 4 + 3], q * 6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mesh.geometry.dispose();
    this.mesh.geometry = geo;
  }

  /** fills the cells the circle gains; hidden when r <= 0 or there is no gain */
  set(g: GainInput, x: number, z: number, r: number, heightAt: HeightFn): void {
    this.own = 0;
    this.disputed = 0;
    this.sectors.fill(0);
    if (r <= 0 || g.grid <= 0) {
      this.mesh.visible = false;
      return;
    }
    const { terr, mask, grid, size } = g;
    const cell = size / grid;
    const gridOf = (v: number) => Math.max(0, Math.min(grid - 1, Math.floor(v / cell)));
    const i0 = gridOf(x - r), j0 = gridOf(z - r), i1 = gridOf(x + r), j1 = gridOf(z + r);
    const ni = i1 - i0 + 1, nj = j1 - j0 + 1;
    this.ensure(ni * nj, (ni + 1) * (nj + 1));
    // the ground height at every cell corner of the box, once
    const cr = this.corners;
    for (let j = 0; j <= nj; j++) for (let i = 0; i <= ni; i++) cr[j * (ni + 1) + i] = heightAt((i0 + i) * cell, (j0 + j) * cell) + LIFT_FILL;
    const bit = g.team === 1 ? 2 : 1;
    const r2 = r * r, inset = cell * GAIN_INSET, p = this.pos, c = this.col;
    const secW = (Math.PI * 2) / ARROW_SECTORS;
    let q = 0;
    for (let j = j0; j <= j1; j++) {
      const dz = (j + 0.5) * cell - z;
      for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * cell - x;
        if (dx * dx + dz * dz > r2) continue;
        const k = j * grid + i;
        if (!mask[k]) continue;
        const v = terr ? terr[k] : 0;
        if (v & bit) continue; // already ours: no gain
        const disp = v !== 0;
        if (disp) this.disputed++;
        else this.own++;
        const sec = Math.round(Math.atan2(dz, dx) / secW + ARROW_SECTORS) % ARROW_SECTORS;
        this.sectors[sec] += 1;
        const ci = i - i0, cj = j - j0, W = ni + 1;
        const xa = i * cell + inset, xb = (i + 1) * cell - inset, za = j * cell + inset, zb = (j + 1) * cell - inset;
        const o = q * 12;
        p[o] = xa; p[o + 1] = cr[cj * W + ci]; p[o + 2] = za;
        p[o + 3] = xb; p[o + 4] = cr[cj * W + ci + 1]; p[o + 5] = za;
        p[o + 6] = xa; p[o + 7] = cr[(cj + 1) * W + ci]; p[o + 8] = zb;
        p[o + 9] = xb; p[o + 10] = cr[(cj + 1) * W + ci + 1]; p[o + 11] = zb;
        const cc = disp ? this.cDisp : this.cOwn;
        for (let v4 = 0; v4 < 4; v4++) {
          c[o + v4 * 3] = cc.r;
          c[o + v4 * 3 + 1] = cc.g;
          c[o + v4 * 3 + 2] = cc.b;
        }
        q++;
      }
    }
    const geo = this.mesh.geometry;
    geo.setDrawRange(0, q * 6);
    geo.getAttribute('position').needsUpdate = true;
    geo.getAttribute('color').needsUpdate = true;
    this.mesh.visible = q > 0;
  }

  hide(): void {
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * The near cue for the territory gain: arrows on the ground around the ghost's foot, one per
 * direction sector, each pointing out toward the gain in that direction and longer the more cells
 * it gains there (none where the tower adds nothing). One fixed buffer, rewritten in place.
 */
export class GainArrows {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshBasicMaterial;
  private readonly pos = new Float32Array(ARROW_SECTORS * 3 * 3);
  /** arrow length per sector (m; 0 = none; tests) */
  readonly lengths = new Float32Array(ARROW_SECTORS);

  constructor(colour: string) {
    // an arrow = one triangle: two base corners at r0 and the tip further out
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.renderOrder = 4;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** the vertex positions (tests) */
  get positions(): Float32Array {
    return this.pos;
  }

  /** arrows around (x, z) starting `r0` m out, from per-sector gain counts */
  set(x: number, z: number, r0: number, sectors: Float32Array, heightAt: HeightFn): void {
    let max = 0;
    for (let s = 0; s < ARROW_SECTORS; s++) max = Math.max(max, sectors[s]);
    const p = this.pos, secW = (Math.PI * 2) / ARROW_SECTORS, half = 0.38;
    for (let s = 0; s < ARROW_SECTORS; s++) {
      const n = sectors[s];
      const len = max > 0 && n > 0 ? 0.8 + 1.6 * Math.sqrt(n / max) : 0;
      this.lengths[s] = len;
      const a = s * secW, ca = Math.cos(a), sa = Math.sin(a);
      for (let v = 0; v < 3; v++) {
        // base left, base right, tip (all at r0 when the sector gains nothing: a collapsed triangle)
        const rad = v === 2 ? r0 + len : r0, side = len > 0 && v < 2 ? (v === 0 ? -half : half) : 0;
        const px = x + ca * rad - sa * side, pz = z + sa * rad + ca * side, o = (s * 3 + v) * 3;
        p[o] = px;
        p[o + 1] = heightAt(px, pz) + LIFT_ARROW;
        p[o + 2] = pz;
      }
    }
    this.mesh.geometry.getAttribute('position').needsUpdate = true;
    this.mesh.visible = max > 0;
  }

  hide(): void {
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

/** where the ghost stands (filled by BuildPreview.update; the same box the server's site will have) */
export interface PreviewSpot {
  type: string;
  team: number;
  x: number;
  z: number;
  rot: number;
  /** footprint size (m) after the turn */
  w: number;
  d: number;
  /** box bottom (lowest corner − sink) and top (highest corner + height) */
  lo: number;
  hi: number;
  ok: boolean;
}

export class BuildPreview {
  readonly group = new THREE.Group();
  /** the translucent building model (hidden until its geometry is in) */
  readonly model: THREE.Mesh;
  readonly modelMat: THREE.MeshBasicMaterial;
  /** a plain box ghost shown while the model is not in yet */
  readonly box: THREE.Mesh;
  readonly boxMat: THREE.MeshBasicMaterial;
  /** the footprint outline (a thin slab's edges at the ground; the whole box while there is no model) */
  readonly edge: THREE.LineSegments;
  readonly reach = new DrapedAnnulus(1, '#f2cf63', 0.85, LIFT_EDGE, 4);
  /** the cells a tower would gain (team colour; disputed ones paler) and the arrows at its foot */
  readonly gain: GainCells;
  readonly arrows: GainArrows;
  readonly territoryEdge: DrapedAnnulus;
  readonly attack = new DrapedAnnulus(1, '#ffad42', 0.9, LIFT_EDGE, 4);
  /** the model shown and the one asked for (type, team, odd turn, height step) */
  private shown: BuildingModel | null = null;
  private shownFor = { type: '', team: -1, odd: -1, hStep: -1, modelH: 0 };
  private want = { type: '', team: -1, odd: -1, hStep: -1, modelH: 0 };
  private ticket: (() => void) | null = null;
  private okTint = -1;
  private team = -1;
  readonly spot: PreviewSpot = { type: '', team: 0, x: 0, z: 0, rot: 0, w: 1, d: 1, lo: 0, hi: 1, ok: true };

  constructor(private readonly models: PreviewModels | null) {
    this.group.name = 'build-preview';
    this.modelMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: PREVIEW_OK, transparent: true, opacity: MODEL_OPACITY, depthWrite: false, fog: false });
    this.model = new THREE.Mesh(new THREE.BufferGeometry(), this.modelMat);
    this.model.renderOrder = 3;
    this.model.visible = false;
    this.model.frustumCulled = false;
    this.boxMat = new THREE.MeshBasicMaterial({ color: PREVIEW_OK, transparent: true, opacity: 0.3, depthWrite: false });
    this.box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.boxMat);
    this.box.renderOrder = 3;
    this.edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9 }));
    this.edge.renderOrder = 4;
    this.gain = new GainCells(TEAM_COLOUR[0]);
    this.arrows = new GainArrows(TEAM_COLOUR[0]);
    this.territoryEdge = new DrapedAnnulus(1, TEAM_COLOUR[0], 0.95, LIFT_EDGE, 4);
    this.group.add(this.model, this.box, this.edge, this.reach.mesh, this.gain.mesh, this.arrows.mesh, this.territoryEdge.mesh, this.attack.mesh);
  }

  /**
   * Puts the preview at the snapped spot (x, z, rot) the request would carry: model, outline and
   * rings. `ok` = the prediction passes. `feet` = the player's feet (the reach ring's centre).
   */
  update(type: string, team: number, x: number, z: number, rot: number, ok: boolean, feet: readonly number[], mapSize: number, heightAt: HeightFn): void {
    const fp = TUNING.footprints[type];
    const odd = rot % 2 === 1;
    const w = fp ? (odd ? fp[1] : fp[0]) : 1, d = fp ? (odd ? fp[0] : fp[1]) : 1;
    const h00 = heightAt(x - w / 2, z - d / 2), h10 = heightAt(x + w / 2, z - d / 2), h01 = heightAt(x - w / 2, z + d / 2), h11 = heightAt(x + w / 2, z + d / 2);
    const gLo = Math.min(h00, h10, h01, h11), gHi = Math.max(h00, h10, h01, h11);
    const lo = gLo - Number(TUNING.building_sink_m ?? 0.5), hi = gHi + (TUNING.building_heights[type] ?? 3);
    const s = this.spot;
    s.type = type; s.team = team; s.x = x; s.z = z; s.rot = rot; s.w = w; s.d = d; s.lo = lo; s.hi = hi; s.ok = ok;

    this.wantModel(type, team, rot % 2, hi - lo, w, d);
    const sf = this.shownFor;
    // the model shown fits this spot unless type or turn differ (a new height step keeps the old one until the new is in)
    const fits = !!this.shown && sf.type === type && sf.team === team && sf.odd === rot % 2;
    this.model.visible = fits;
    if (fits) this.model.position.set(x, hi - sf.modelH, z);
    this.box.visible = !fits;
    if (fits) {
      // the outline: a thin slab around the footprint at the ground
      this.edge.scale.set(w, Math.max(0.1, gHi - gLo + 0.1), d);
      this.edge.position.set(x, (gLo + gHi) / 2 + 0.05, z);
    } else {
      this.box.scale.set(w, hi - lo, d);
      this.box.position.set(x, (lo + hi) / 2, z);
      this.edge.scale.set(w, hi - lo, d);
      this.edge.position.set(x, (lo + hi) / 2, z);
    }
    const tint = ok ? 1 : 0;
    if (tint !== this.okTint) {
      this.okTint = tint;
      this.modelMat.color.set(ok ? PREVIEW_OK : PREVIEW_BAD);
      this.boxMat.color.set(ok ? PREVIEW_OK : PREVIEW_BAD);
    }
    if (team !== this.team) {
      this.team = team;
      const c = TEAM_COLOUR[team] ?? TEAM_COLOUR[0];
      this.gain.setColour(c);
      this.arrows.material.color.set(c);
      this.territoryEdge.material.color.set(c);
    }

    const reach = Number(MASTER.config.construction_range_m);
    this.reach.set(feet[0], feet[2], reach - 0.12, reach, heightAt);
    const tr = territoryRadius(type, mapSize);
    this.territoryEdge.set(x, z, tr - 0.5, tr, heightAt);
    if (tr <= 0) {
      this.gain.hide();
      this.arrows.hide();
    }
    const ar = attackRange(type);
    this.attack.set(x, z, ar - 0.22, ar, heightAt);
  }

  /**
   * The territory gain of a tower at the spot last given to update: the cells it gains and the
   * arrows at its foot. Redrawn only when the spot, radius, team or the territory grid (a new
   * array per server update) changed; `g` null = no territory grid yet (shows nothing).
   */
  setGain(g: GainInput | null, heightAt: HeightFn): void {
    const s = this.spot, r = territoryRadius(s.type, g?.size ?? 0), f = this.gainFor;
    if (!g || r <= 0) {
      this.gain.hide();
      this.arrows.hide();
      f.x = NaN;
      return;
    }
    if (f.x === s.x && f.z === s.z && f.r === r && f.team === g.team && f.terr === g.terr && f.mask === g.mask) {
      this.gain.mesh.visible = this.gain.own + this.gain.disputed > 0;
      this.arrows.mesh.visible = this.gain.mesh.visible;
      return;
    }
    f.x = s.x; f.z = s.z; f.r = r; f.team = g.team; f.terr = g.terr; f.mask = g.mask;
    this.gain.set(g, s.x, s.z, r, heightAt);
    // the arrows start just outside the footprint
    this.arrows.set(s.x, s.z, Math.hypot(s.w, s.d) / 2 + 0.5, this.gain.sectors, heightAt);
  }

  private readonly gainFor = { x: NaN, z: NaN, r: NaN, team: -1, terr: null as Uint8Array | null, mask: null as Uint8Array | null };

  /** asks the cache for the model of this type/team/turn/height step when that changed */
  private wantModel(type: string, team: number, odd: number, sy: number, w: number, d: number): void {
    if (!this.models) return;
    const hStep = Math.ceil(sy / MODEL_HEIGHT_STEP_M - 1e-6);
    const wt = this.want;
    if (wt.type === type && wt.team === team && wt.odd === odd && wt.hStep === hStep) return;
    wt.type = type; wt.team = team; wt.odd = odd; wt.hStep = hStep;
    // the model's height: the step-rounded height in whole grains, exactly as the cache builds it
    wt.modelH = modelGrains([w, sy, d])[1] * VOX.propGrain;
    this.ticket?.();
    this.ticket = null;
    const modelH = wt.modelH;
    let now = false;
    const cancel = this.models.request(type, team, [w, sy, d], 1, true, (m) => {
      now = true;
      this.ticket = null;
      this.show(m, type, team, odd, hStep, modelH);
    });
    if (!now) this.ticket = cancel;
  }

  private show(m: BuildingModel, type: string, team: number, odd: number, hStep: number, modelH: number): void {
    if (this.shown) this.models?.release(this.shown);
    this.shown = m;
    this.model.geometry = m.fine;
    const sf = this.shownFor;
    sf.type = type; sf.team = team; sf.odd = odd; sf.hStep = hStep; sf.modelH = modelH;
  }

  /** the model shown (tests) */
  get shownModel(): BuildingModel | null {
    return this.shown;
  }

  dispose(): void {
    this.ticket?.();
    this.ticket = null;
    if (this.shown) this.models?.release(this.shown);
    this.shown = null;
    this.modelMat.dispose();
    this.boxMat.dispose();
    this.box.geometry.dispose();
    this.edge.geometry.dispose();
    (this.edge.material as THREE.Material).dispose();
    for (const a of [this.reach, this.gain, this.arrows, this.territoryEdge, this.attack]) a.dispose();
  }
}
