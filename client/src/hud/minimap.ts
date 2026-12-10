// Minimap (GDD §9; spec "Layout": top right, in a kit panel, legend folded under it): a top-down image of the map with the
// territory bitset at full resolution (one pixel per Territory cell), an 8×8
// tactical grid with labels, both bases, crystal nodes, buildings, allies,
// the enemies the server lets us see, and ourselves. x runs right and z down
// (masks.png orientation). M toggles a larger view.
import type { BuildingJSON } from '../protocol';
import { ageLabel, outerRim, type RadarCircle } from '../radar';
import type { MapData } from '../terrain';
import { TEAM_COLOUR, TEAM_LETTER } from './war';
import { minimapLegend } from './keys';
import { FXT } from '../master';
import { FrontMap, drawFront } from './front';

/** The 8×8 tactical cell (column i, row j) holding world (x, z) on a map of side `size`. */
export function cellOf8(x: number, z: number, size: number): [number, number] {
  const c = (v: number) => Math.max(0, Math.min(7, Math.floor(v / (size / 8))));
  return [c(x), c(z)];
}

const ROWS = ['い', 'ろ', 'は', 'に', 'ほ', 'へ', 'と', 'ち'];
/** "ほ5": row kana (top to bottom) and column number (left to right). */
export const cellLabel = (i: number, j: number): string => `${ROWS[j]}${i + 1}`;

/** world (x, z) → pixels on a square image of side px */
export function worldToMap(x: number, z: number, size: number, px: number): [number, number] {
  return [(x / size) * px, (z / size) * px];
}

/**
 * The territory message's rows (run lengths [v, n, ...] per z row j) as a
 * grid×grid array of v (0 none, 1 A, 2 B, 3 contested), index j*grid+i.
 */
export function decodeRows(rows: number[][], grid: number): Uint8Array {
  const out = new Uint8Array(grid * grid);
  rows.slice(0, grid).forEach((row, j) => {
    let i = 0;
    for (let k = 0; k + 1 < row.length && i < grid; k += 2) {
      const v = row[k], n = row[k + 1];
      out.fill(v, j * grid + i, j * grid + Math.min(grid, i + n));
      i += n;
    }
  });
  return out;
}

export interface MiniEntity {
  x: number;
  z: number;
  team: number;
  dead: boolean;
  dummy: boolean;
  /** a summoned player: a larger diamond instead of the team's player shape */
  summon?: boolean;
}

/** the part of a 2D canvas context the marks use (tests record it) */
export type MarkCtx = Pick<CanvasRenderingContext2D, 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'globalAlpha' | 'beginPath' | 'moveTo' | 'lineTo' | 'closePath' | 'rect' | 'arc' | 'fill' | 'stroke'>;

/**
 * An actor's mark at (x, y): A triangle, B square (shape as well as colour), a summon a larger diamond; allies outlined white.
 * hollow (an enemy known only by radar): the same shape as a team-coloured outline, never filled.
 */
export function drawActorMark(ctx: MarkCtx, x: number, y: number, e: MiniEntity, myTeam: number, scale = 1, hollow = false): void {
  ctx.fillStyle = TEAM_COLOUR[e.team] ?? '#ccc';
  ctx.strokeStyle = hollow ? ctx.fillStyle : e.team === myTeam ? '#ffffff' : '#141720';
  ctx.lineWidth = hollow ? 2 : e.summon ? 3 : 2;
  ctx.beginPath();
  if (e.summon) {
    const r = 11 * scale;
    ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath();
  } else {
    const r = e.dummy ? 4 : 6.5;
    if (e.team === 0) {
      ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r * 0.8); ctx.lineTo(x - r, y + r * 0.8); ctx.closePath();
    } else ctx.rect(x - r * 0.8, y - r * 0.8, r * 1.6, r * 1.6);
  }
  if (!hollow) ctx.fill();
  ctx.stroke();
}

/** the radar layer's look: a light team-coloured fill, and a rim drawn dark then light so it reads over territory and bright ground */
export const RADAR_FILL_ALPHA = 0.16;
export const RADAR_RIM_DARK_ALPHA = 0.55;
export const RADAR_RIM_ALPHA = 0.9;
const RADAR_RIM = ['#cfe0ff', '#ffd6c9'];

/** The own team's radar range: the union of the circles, filled faintly in the team colour, with a two-tone rim around the union. */
export function drawRadarLayer(ctx: MarkCtx, circles: RadarCircle[], S: number, W: number, team: number): void {
  if (!circles.length) return;
  const k = W / S;
  ctx.fillStyle = TEAM_COLOUR[team] ?? '#ccc';
  // one path, so overlapping circles fill once (non-zero winding) instead of stacking
  ctx.beginPath();
  for (const c of circles) {
    ctx.moveTo(c.x * k + c.r * k, c.z * k);
    ctx.arc(c.x * k, c.z * k, c.r * k, 0, Math.PI * 2);
  }
  ctx.globalAlpha = RADAR_FILL_ALPHA;
  ctx.fill();
  // the rim: only the outer boundary of the union (no inner arcs where circles overlap)
  ctx.beginPath();
  for (const a of outerRim(circles)) {
    ctx.moveTo(a.x * k + Math.cos(a.from) * a.r * k, a.z * k + Math.sin(a.from) * a.r * k);
    ctx.arc(a.x * k, a.z * k, a.r * k, a.from, a.to);
  }
  ctx.strokeStyle = '#141720';
  ctx.lineWidth = 3;
  ctx.globalAlpha = RADAR_RIM_DARK_ALPHA;
  ctx.stroke();
  ctx.strokeStyle = RADAR_RIM[team] ?? '#eee';
  ctx.lineWidth = 1.5;
  ctx.globalAlpha = RADAR_RIM_ALPHA;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

/**
 * What the big map adds under a remembered enemy building: its last seen HP
 * (fraction, completed buildings only) and, when the sighting is older than 10 s, its age
 * (constructions too: a remembered construction may be a ghost of one long gone).
 */
export function buildingAnnotations(b: BuildingJSON, myTeam: number, serverNow: number, big: boolean): { hp?: number; label?: string } {
  if (!big || b.team === myTeam || b.seenAtMs === undefined) return {};
  const out: { hp?: number; label?: string } = {};
  if (b.done) out.hp = Math.max(0, Math.min(1, b.hp / Math.max(1, b.maxHp)));
  const label = ageLabel(serverNow - b.seenAtMs);
  if (label) out.label = label;
  return out;
}

export interface Rect { x: number; y: number; w: number; h: number }
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** a base disc on the minimap (radius 14) plus its outline, as a box */
export const BASE_DISC_R = 16;

/**
 * Where a building's annotation block (w×h, centred on x) goes: under the mark (top y+s+2), else over it
 * (bottom y-s-2), whichever overlaps neither a base disc nor an already placed block; null = skip it.
 */
export function placeAnnotation(x: number, y: number, s: number, w: number, h: number, basesPx: [number, number][], placed: Rect[]): Rect | null {
  const discs = basesPx.map(([bx, by]) => ({ x: bx - BASE_DISC_R, y: by - BASE_DISC_R, w: 2 * BASE_DISC_R, h: 2 * BASE_DISC_R }));
  for (const top of [y + s + 2, y - s - 2 - h]) {
    const r = { x: x - w / 2, y: top, w, h };
    if (!discs.some((d) => overlaps(r, d)) && !placed.some((p) => overlaps(r, p))) return r;
  }
  return null;
}

/** An enemy known only from the team radar; alpha fades far contacts. */
export interface MiniRadarDot { x: number; z: number; team: number; summon: boolean; alpha: number }

export interface MiniView {
  self: { x: number; z: number; yaw: number; summon?: boolean } | null;
  entities: MiniEntity[];
  buildings: BuildingJSON[];
  /** the own team's radar circles (world metres) */
  radar?: RadarCircle[];
  /** enemies seen only by radar (snapshot-visible ones already removed) */
  radarDots?: MiniRadarDot[];
  /** server game time (ms), for the age of remembered enemy buildings */
  serverNow?: number;
  /** a dungeon run's stone gates (closed: a red bar, open: dim) */
  gates?: { x: number; z: number; open: boolean }[];
  /** a dungeon run's next objective */
  goal?: [number, number];
  /** a dungeon run's patrols (M4b): each leader with its heading */
  patrols?: { x: number; z: number; dx: number; dz: number; aggro: boolean }[];
  /** team radio pings (radio/controller.ts): where a line was sent, or its sender (help, heal) */
  pings?: { x: number; z: number; ageMs: number; lifeMs: number }[];
}

/** a radio ping: a gold dot with two rings pulsing out from it, fading over its last second */
export function drawPing(ctx: MarkCtx, x: number, y: number, ageMs: number, lifeMs: number): void {
  const fade = Math.max(0, Math.min(1, (lifeMs - ageMs) / 1000));
  if (fade <= 0) return;
  for (let k = 0; k < 2; k++) {
    const ph = ((ageMs / 900 + k * 0.5) % 1 + 1) % 1;
    ctx.globalAlpha = fade * (1 - ph);
    ctx.strokeStyle = '#ffd25a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x, y, 10 + ph * 36, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = fade;
  ctx.fillStyle = '#ffd25a';
  ctx.strokeStyle = '#141720';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(x, y, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.globalAlpha = 1;
}

/** a patrol: an orange diamond with a heading tick at its leader (red once it fights) */
export function drawPatrolMark(ctx: MarkCtx, x: number, y: number, dx: number, dy: number, aggro: boolean): void {
  const s = 10;
  ctx.strokeStyle = '#141720';
  ctx.lineWidth = 3;
  ctx.fillStyle = aggro ? '#e0503a' : '#ff9a2e';
  ctx.beginPath();
  ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath();
  ctx.fill(); ctx.stroke();
  const l = Math.hypot(dx, dy) || 1;
  ctx.strokeStyle = '#ffe2b8';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(x + (dx / l) * (s - 1), y + (dy / l) * (s - 1));
  ctx.lineTo(x + (dx / l) * (s + 8), y + (dy / l) * (s + 8));
  ctx.stroke();
}

/** a run's gates and goal: closed gates as red blocks, open ones dim, the goal as a gold ring */
export function drawRunMarks(ctx: MarkCtx, P: (x: number, z: number) => [number, number], gates: { x: number; z: number; open: boolean }[], goal?: [number, number]): void {
  for (const g of gates) {
    const [x, y] = P(g.x, g.z);
    ctx.globalAlpha = g.open ? 0.35 : 1;
    ctx.fillStyle = g.open ? '#8a8f99' : '#e0503a';
    ctx.strokeStyle = '#141720';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.rect(x - 7, y - 7, 14, 14);
    ctx.fill(); ctx.stroke();
    if (!g.open) {
      ctx.strokeStyle = '#fff3c8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - 4, y - 4); ctx.lineTo(x + 4, y + 4);
      ctx.moveTo(x + 4, y - 4); ctx.lineTo(x - 4, y + 4);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  if (goal) {
    const [x, y] = P(goal[0], goal[1]);
    ctx.strokeStyle = '#141720';
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#ffd25a';
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.stroke();
  }
}

/** What drawMarks needs besides the view: image side W, map side S, our team, bases, nodes, and the M view. */
export interface MarkOpts {
  W: number;
  S: number;
  myTeam: number;
  bases: [number, number][];
  nodes: { x: number; z: number }[];
  big: boolean;
  /** base-camp: my team's warehouse building (a small storehouse icon by the base) */
  warehouse?: { x: number; z: number } | null;
}

/** base-camp: the warehouse icon — a little storehouse (a team-coloured roof over a crate front) at (x, y) */
export function drawWarehouseIcon(ctx: CanvasRenderingContext2D, x: number, y: number, team: number): void {
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#141720';
  ctx.fillStyle = '#c9a26a';
  ctx.fillRect(x - 7, y - 2, 14, 9);
  ctx.strokeRect(x - 7, y - 2, 14, 9);
  ctx.fillStyle = TEAM_COLOUR[team] ?? '#ccc';
  ctx.beginPath();
  ctx.moveTo(x - 10, y - 1); ctx.lineTo(x, y - 9); ctx.lineTo(x + 10, y - 1); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#9ff3ff'; // a crystal at the door
  ctx.fillRect(x - 2, y + 1, 4, 4);
}

/** The minimap's marks over the relief, territory and grid, bottom to top: radar circles, nodes, bases, buildings, actors, radar dots, self. */
export function drawMarks(ctx: CanvasRenderingContext2D, v: MiniView, o: MarkOpts): void {
  const { W, S } = o;
  const P = (x: number, z: number) => worldToMap(x, z, S, W);
  drawRadarLayer(ctx, v.radar ?? [], S, W, o.myTeam);
  // crystal nodes
  for (const nd of o.nodes) {
    const [x, y] = P(nd.x, nd.z);
    ctx.fillStyle = '#9ff3ff';
    ctx.strokeStyle = '#0b3340';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 8); ctx.lineTo(x + 6, y); ctx.lineTo(x, y + 8); ctx.lineTo(x - 6, y); ctx.closePath();
    ctx.fill(); ctx.stroke();
  }
  // bases: flag pole + team shape + letter
  o.bases.forEach(([bx, bz], team) => {
    const [x, y] = P(bx, bz);
    ctx.fillStyle = TEAM_COLOUR[team];
    ctx.strokeStyle = '#141720';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, y, 14, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 17px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(TEAM_LETTER[team], x, y + 1);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
  });
  if (o.warehouse) drawWarehouseIcon(ctx, ...P(o.warehouse.x, o.warehouse.z), o.myTeam);
  // buildings: squares, hollow while under construction
  const basesPx = o.bases.map(([bx, bz]) => P(bx, bz));
  const placed: Rect[] = [];
  for (const b of v.buildings) {
    const [x, y] = P(b.x, b.z);
    const s = b.type === 'territory_tower' ? 9 : b.type === 'wall' ? 7 : 6;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = TEAM_COLOUR[b.team] ?? '#ccc';
    ctx.fillStyle = TEAM_COLOUR[b.team] ?? '#ccc';
    if (b.done) {
      ctx.fillRect(x - s, y - s, 2 * s, 2 * s);
      ctx.strokeStyle = '#141720';
      ctx.lineWidth = 1.5;
    } else ctx.setLineDash([3, 3]);
    ctx.strokeRect(x - s, y - s, 2 * s, 2 * s);
    ctx.setLineDash([]);
    // M view: a remembered enemy building's last seen HP, and how old that sighting is
    const ann = buildingAnnotations(b, o.myTeam, v.serverNow ?? 0, o.big);
    if (ann.hp === undefined && !ann.label) continue;
    ctx.font = 'bold 12px sans-serif';
    const labelW = ann.label ? ctx.measureText?.(ann.label)?.width ?? ann.label.length * 12 : 0;
    const w = Math.max(2 * s + 2, labelW + 4), h = (ann.hp !== undefined ? 6 : 0) + (ann.label ? 14 : 0);
    const at = placeAnnotation(x, y, s, w, h, basesPx, placed);
    if (!at) continue;
    placed.push(at);
    let top = at.y;
    if (ann.hp !== undefined) {
      ctx.fillStyle = 'rgba(20,23,32,0.85)';
      ctx.fillRect(x - s - 1, top, 2 * s + 2, 5);
      ctx.fillStyle = TEAM_COLOUR[b.team] ?? '#ccc';
      ctx.fillRect(x - s, top + 1, 2 * s * ann.hp, 3);
      top += 6;
    }
    if (ann.label) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(15,18,26,0.8)';
      ctx.fillStyle = '#fff';
      ctx.strokeText(ann.label, x, top + 1);
      ctx.fillText(ann.label, x, top + 1);
      ctx.textAlign = 'left';
    }
  }
  if (v.gates || v.goal) drawRunMarks(ctx, P, v.gates ?? [], v.goal);
  // actors (summons last, on top)
  for (const e of v.entities) if (!e.dead && !e.summon) drawActorMark(ctx, ...P(e.x, e.z), e, o.myTeam);
  for (const e of v.entities) if (!e.dead && e.summon) drawActorMark(ctx, ...P(e.x, e.z), e, o.myTeam);
  // patrols over the mobs' marks (the leader's own mark sits under the diamond)
  for (const t of v.patrols ?? []) {
    const [x, y] = P(t.x, t.z);
    const [x2, y2] = P(t.x + t.dx, t.z + t.dz);
    drawPatrolMark(ctx, x, y, x2 - x, y2 - y, t.aggro);
  }
  // enemies known only by radar: hollow marks, far ones fading
  for (const d of v.radarDots ?? []) {
    ctx.globalAlpha = d.alpha;
    drawActorMark(ctx, ...P(d.x, d.z), { x: d.x, z: d.z, team: d.team, dead: false, dummy: false, summon: d.summon }, o.myTeam, 1, true);
  }
  ctx.globalAlpha = 1;
  for (const p of v.pings ?? []) drawPing(ctx, ...P(p.x, p.z), p.ageMs, p.lifeMs);
  // self: an arrow pointing where the camera faces
  if (v.self) {
    const [x, y] = P(v.self.x, v.self.z);
    // summoned: our diamond under the arrow
    if (v.self.summon) drawActorMark(ctx, x, y, { x: v.self.x, z: v.self.z, team: o.myTeam, dead: false, dummy: false, summon: true }, o.myTeam, 1.6);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-v.self.yaw);
    ctx.beginPath();
    ctx.moveTo(0, -13); ctx.lineTo(9, 9); ctx.lineTo(0, 4); ctx.lineTo(-9, 9); ctx.closePath();
    ctx.fillStyle = '#fff6c8';
    ctx.strokeStyle = TEAM_COLOUR[o.myTeam] ?? '#000';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  }
}

/** counts the bodies the minimap knows into the front: me and my living allies, the living enemies in sight and
 * the radar's enemy contacts (dummies and other sides left out) */
export function countFront(f: FrontMap, v: MiniView, myTeam: number): void {
  f.begin();
  if (v.self) f.add(v.self.x, v.self.z, true);
  for (const e of v.entities) if (!e.dead && !e.dummy && (e.team === myTeam || e.team === 1 - myTeam)) f.add(e.x, e.z, e.team === myTeam);
  for (const d of v.radarDots ?? []) if (d.team === 1 - myTeam) f.add(d.x, d.z, false);
  f.finish();
}

const TERR_RGB: Record<number, [number, number, number]> = { 1: [70, 130, 255], 2: [255, 100, 70] };

/**
 * M: the big map leaves its (scaled) region for `host` — a transformed region would trap a fixed, centred
 * box — and goes back to the top of its region when small.
 */
export function bigToggle(root: HTMLElement, region: HTMLElement, host: HTMLElement, big: boolean): void {
  root.classList.toggle('big', big);
  if (big) host.appendChild(root);
  else region.prepend(root);
}

export class Minimap {
  readonly root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private relief: HTMLCanvasElement;
  private terr: HTMLCanvasElement;
  private terrVersion = -1;
  private lastDraw = 0;
  private big = false;
  readonly size: number;
  /** the front indicator (war modes): where the armies meet, recomputed every fx.front.update_ms */
  readonly front: FrontMap | null;
  private frontAt = -Infinity;
  /** base-camp: my team's warehouse building (setWarehouse) */
  private warehouse: { x: number; z: number } | null = null;

  constructor(private readonly parent: HTMLElement, private readonly map: MapData, private myTeam: number, private readonly bases: [number, number][], private readonly nodes: { x: number; z: number }[], private readonly bigHost: HTMLElement) {
    this.size = map.hf.size;
    this.front = new FrontMap(this.size);
    this.root = document.createElement('div');
    this.root.className = 'k-panel minimap';
    parent.prepend(this.root); // above the kill feed
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = 432;
    this.root.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    const legend = document.createElement('div');
    legend.className = 'minimap-legend';
    // the small map keeps its legend to one line (the kill feed sits right under it); the big map spells it out
    legend.innerHTML = minimapLegend();
    this.root.appendChild(legend);
    this.relief = this.makeRelief();
    this.terr = document.createElement('canvas');
    this.terr.width = this.terr.height = map.grid;
  }

  setTeam(t: number): void {
    this.myTeam = t;
  }

  /** base-camp: where my team's warehouse building stands (null: none) */
  setWarehouse(w: { x: number; z: number } | null): void {
    this.warehouse = w;
  }

  toggleBig(): void {
    this.big = !this.big;
    bigToggle(this.root, this.parent, this.bigHost, this.big);
  }

  /** a soft shaded relief of the height map; water blue; cells outside the Territory mask dimmed */
  private makeRelief(): HTMLCanvasElement {
    const { hf, grid, water, territory } = this.map;
    const c = document.createElement('canvas');
    c.width = c.height = grid;
    const g = c.getContext('2d')!;
    const img = g.createImageData(grid, grid);
    let lo = Infinity, hi = -Infinity;
    for (const v of hf.h) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    const n = hf.n;
    for (let j = 0; j < grid; j++) {
      for (let i = 0; i < grid; i++) {
        const h = hf.h[j * n + i];
        const t = (h - lo) / Math.max(1e-6, hi - lo);
        // light from the upper left: difference to the up-left neighbour
        const sh = Math.max(-1, Math.min(1, (h - hf.h[Math.max(0, j - 1) * n + Math.max(0, i - 1)]) * 0.9));
        let r = 120 + 70 * t, gg = 132 + 50 * t, b = 96 + 30 * t;
        r += sh * 40; gg += sh * 40; b += sh * 34;
        const k = j * grid + i;
        if (water[k]) [r, gg, b] = [70, 120, 150];
        if (!territory[k]) [r, gg, b] = [r * 0.55, gg * 0.55, b * 0.6];
        img.data.set([r, gg, b, 255], k * 4);
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  /** redraws the territory layer when the grid changes (version from WarState) */
  setTerritory(grid: Uint8Array, version: number): void {
    if (version === this.terrVersion) return;
    this.terrVersion = version;
    const n = this.map.grid;
    const g = this.terr.getContext('2d')!;
    const img = g.createImageData(n, n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const v = grid[k];
        if (!v || !this.map.territory[k]) continue;
        // contested cells: a diagonal hatch of both colours
        const rgb = v === 3 ? TERR_RGB[(i + j) % 4 < 2 ? 1 : 2] : TERR_RGB[v];
        img.data.set([...rgb, v === 3 ? 190 : 120], k * 4);
      }
    }
    g.putImageData(img, 0, 0);
    this.lastDraw = 0;
  }

  /** draws at most ~8 times a second (~20 while a radio ping pulses) */
  update(now: number, v: MiniView): void {
    // a radio ping pulses: draw more often while one shows
    if (now - this.lastDraw < (v.pings?.length ? 45 : 120)) return;
    this.lastDraw = now;
    const ctx = this.ctx, W = this.canvas.width, S = this.size;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.relief, 0, 0, W, W);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.terr, 0, 0, W, W);
    // 8×8 grid and labels
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let k = 1; k < 8; k++) {
      const p = Math.round((k * W) / 8) + 0.5;
      ctx.moveTo(p, 0); ctx.lineTo(p, W);
      ctx.moveTo(0, p); ctx.lineTo(W, p);
    }
    ctx.stroke();
    // column numbers along the top, row kana down the left (a cell reads "ほ5")
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(15,18,26,0.7)';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (let k = 0; k < 8; k++) {
      const c = cellLabel(k, k);
      const col = c.slice(1), row = c.slice(0, 1);
      ctx.strokeText(col, ((k + 0.5) * W) / 8, 3);
      ctx.fillText(col, ((k + 0.5) * W) / 8, 3);
      if (k > 0) {
        ctx.strokeText(row, 13, ((k + 0.5) * W) / 8 - 10);
        ctx.fillText(row, 13, ((k + 0.5) * W) / 8 - 10);
      }
    }
    ctx.strokeText(cellLabel(0, 0).slice(0, 1), 13, W / 16 - 10 + 10);
    ctx.fillText(cellLabel(0, 0).slice(0, 1), 13, W / 16 - 10 + 10);
    ctx.textAlign = 'left';
    if (this.front) {
      if (now - this.frontAt >= FXT.front.update_ms) {
        this.frontAt = now;
        countFront(this.front, v, this.myTeam);
      }
      drawFront(ctx, this.front, W, S, now, TEAM_COLOUR[this.myTeam] ?? '#fff');
    }
    drawMarks(ctx, v, { W, S, myTeam: this.myTeam, bases: this.bases, nodes: this.nodes, big: this.big, warehouse: this.warehouse });
    ctx.strokeStyle = 'rgba(20,23,32,0.9)';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, W - 3, W - 3);
  }
}

/** The inverse of decodeRows (the server's Territory.Rows encoding); used by the screen mock. */
export function encodeRows(g: Uint8Array, grid: number): number[][] {
  const rows: number[][] = [];
  for (let j = 0; j < grid; j++) {
    const row: number[] = [];
    for (let i = 0; i < grid; i++) {
      const v = g[j * grid + i];
      if (row.length && row[row.length - 2] === v) row[row.length - 1]++;
      else row.push(v, 1);
    }
    rows.push(row);
  }
  return rows;
}
