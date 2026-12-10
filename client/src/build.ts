// Build mode (GDD §4.3, §9; B key): choose a type, a ghost of the footprint
// follows the aim point, R turns it by 90°, left click sends build{req, type,
// x, z, rot}. The checks the server makes (build.Site.Place) are predicted
// here where they are cheap, in the server's order, so the ghost turns red
// with the reason in Japanese; the server's reqResult stays authoritative.
// For territory/frontier towers the gain in controlled area is previewed by
// the same cell-centre rule as war.Territory.
import * as THREE from 'three/webgpu';
import { BUILD_TYPES, MASTER, TUNING, building, buildingStats } from './master';
import type { BuildingJSON } from './protocol';
import { BuildPreview, type GainInput, type PreviewModels, costRow, heldText, territoryRadius } from './buildpreview';
import { iconEl } from './ui/icons';
import { el, keyLabel, kitButton, panel } from './ui/kit';

export { territoryRadius };

/** the page shows the touch HUD (<html data-input="touch">) */
const touchPage = (): boolean => typeof document !== 'undefined' && document.documentElement?.getAttribute?.('data-input') === 'touch';

/** Japanese reasons for every code a build request can be answered with (server/warglue.go errCode). */
export const BUILD_ERROR_TEXT: Record<string, string> = {
  phase: '交戦中にしか建てられません',
  rule: 'ここには建てられません（設置条件を満たしていません）',
  dead: '戦闘不能のあいだは建てられません',
  range: `建てる場所が遠すぎます（${Number(MASTER.config.construction_range_m)} m 以内）`,
  mask: 'この地面には建てられません',
  slope: '斜面が急すぎます',
  occupied: 'ほかの建物に近すぎます',
  cap: 'この種類は陣営の上限に達しています',
  per_player: 'この種類は 1 人 1 回までです',
  funds: '結晶が足りません',
  request_id: '要求の番号が正しくありません',
  busy: '要求が多すぎます。少し待ってください',
};

/** the cap failure: a type that cannot be rebuilt is spent for the whole war */
export const buildCapText = (type: string): string => (building(type)?.rebuildable === false ? 'この戦争ではもう建てられません' : BUILD_ERROR_TEXT.cap);

export const buildErrorText = (code: string): string => BUILD_ERROR_TEXT[code] ?? `建てられませんでした（${code}）`;

/** the placement_rule failure, spelled out per rule */
export const RULE_TEXT: Record<string, string> = {
  own_exclusive: '自軍だけが支配している場所に建ててください',
  own_including_overlap: '自軍の支配域の中に建ててください',
  base_only: '自軍本拠地の周りにしか建てられません',
  any: '',
};

export const TYPE_HELP: Record<string, string> = {
  territory_tower: '支配域を大きく広げる',
  frontier_tower: '前線に小さな支配域を作る',
  guard_tower: '近くの敵を自動で撃つ',
  wall: '通り道をふさぐ',
  scaffold: '高い所への足場',
  siege_foundry: '攻城獣を呼べるようになる',
  spirit_gate: '戦霊を呼べるようになる（本拠地の近くだけ・再建不可）',
};

export interface Rect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** build.Site.footprint: width×depth from tuning footprints, centred; odd rot swaps them. */
export function footprint(type: string, x: number, z: number, rot: number): Rect {
  let [w, d] = TUNING.footprints[type] ?? [1, 1];
  if (rot % 2 === 1) [w, d] = [d, w];
  return { minX: x - w / 2, minZ: z - d / 2, maxX: x + w / 2, maxZ: z + d / 2 };
}

const eps = 1e-9;

/** build.Site.cells: the mask cells the rectangle overlaps with positive area */
function cells(r: Rect, cell: number): [number, number, number, number] {
  return [Math.floor(r.minX / cell + eps), Math.floor(r.minZ / cell + eps), Math.ceil(r.maxX / cell - eps) - 1, Math.ceil(r.maxZ / cell - eps) - 1];
}

/** build.Site.slope: max of the corner-plane gradient and (max − min) / diagonal */
export function slopeTan(r: Rect, heightAt: (x: number, z: number) => number): number {
  const h00 = heightAt(r.minX, r.minZ), h10 = heightAt(r.maxX, r.minZ);
  const h01 = heightAt(r.minX, r.maxZ), h11 = heightAt(r.maxX, r.maxZ);
  const w = r.maxX - r.minX, d = r.maxZ - r.minZ;
  const gu = (h10 - h00 + (h11 - h01)) / (2 * w);
  const gv = (h01 - h00 + (h11 - h10)) / (2 * d);
  const lo = Math.min(h00, h10, h01, h11), hi = Math.max(h00, h10, h01, h11);
  return Math.max(Math.hypot(gu, gv), (hi - lo) / Math.hypot(w, d));
}

export interface BuildCtx {
  mode: string;
  phase: string;
  team: number;
  myId: number;
  alive: boolean;
  feet: [number, number, number];
  held: number;
  size: number;
  cell: number;
  grid: number;
  heightAt(x: number, z: number): number;
  buildable(i: number, j: number): boolean;
  /** territory owners of the cell containing (x, z): [A holds, B holds] */
  owner(x: number, z: number): [boolean, boolean];
  bases: [number, number][];
  baseRadius: number;
  /** the standing buildings we know of (all of ours, enemy ones we can see) */
  buildings: BuildingJSON[];
  /** this war: my placements by type, my team's placements by type */
  placedByMe: Record<string, number>;
  placedByTeam: Record<string, number>;
}

const overlaps = (a: Rect, b: Rect, cell: number): boolean => {
  const [ai0, aj0, ai1, aj1] = cells(a, cell);
  const [bi0, bj0, bi1, bj1] = cells(b, cell);
  if (ai0 <= bi1 && bi0 <= ai1 && aj0 <= bj1 && bj0 <= aj1) return true;
  const gx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const gz = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(gx, gz) < TUNING.min_spacing_m - eps;
};

/** The first server check (build.Site.place order) the request would fail, or null. */
export function predictBuild(c: BuildCtx, type: string, x: number, z: number, rot: number): string | null {
  if (c.phase !== 'active') return 'phase';
  const def = building(type), st = buildingStats(type, c.mode);
  if (!def || !st || !def.enabled || !(BUILD_TYPES as readonly string[]).includes(type) || rot < 0 || rot > 3 || (c.team !== 0 && c.team !== 1)) return 'rule';
  if (!c.alive) return 'dead';
  if (!Number.isFinite(x) || !Number.isFinite(z)) return 'range';
  const gy = c.heightAt(x, z);
  if (Math.hypot(c.feet[0] - x, c.feet[1] - gy, c.feet[2] - z) > MASTER.config.construction_range_m + eps) return 'range';
  const fr = footprint(type, x, z, rot);
  if (fr.minX < 0 || fr.minZ < 0 || fr.maxX > c.size || fr.maxZ > c.size) return 'mask';
  const [i0, j0, i1, j1] = cells(fr, c.cell);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (!c.buildable(i, j)) return 'mask';
  if (slopeTan(fr, c.heightAt) > Math.tan((MASTER.config.build_max_slope_deg * Math.PI) / 180) + eps) return 'slope';
  for (const o of c.buildings) if (overlaps(fr, footprint(o.type, o.x, o.z, o.rot), c.cell)) return 'occupied';
  const standing = c.buildings.filter((b) => b.team === c.team && b.type === type).length;
  const count = def.rebuildable ? standing : Math.max(standing, c.placedByTeam[type] ?? 0);
  if (count >= st.cap) return 'cap';
  if (def.max_per_player_per_war && (c.placedByMe[type] ?? 0) >= def.max_per_player_per_war) return 'per_player';
  if (!ruleOK(c, def.placement_rule, x, z)) return 'rule';
  if (c.held < st.cost) return 'funds';
  return null;
}

function ruleOK(c: BuildCtx, rule: string, x: number, z: number): boolean {
  const [a, b] = c.owner(x, z);
  const own = c.team === 0 ? a : b, enemy = c.team === 0 ? b : a;
  switch (rule) {
    case 'own_exclusive':
      return own && !enemy;
    case 'own_including_overlap':
      return own;
    case 'base_only': {
      const bp = c.bases[c.team];
      return !!bp && Math.hypot(x - bp[0], z - bp[1]) <= c.baseRadius + eps;
    }
    case 'any':
      return true;
  }
  return false;
}

export interface AreaPreview {
  before: { a: number; b: number };
  after: { a: number; b: number };
  total: number;
  /** own controlled share (%) before and after, and the gain in points */
  ownBefore: number;
  ownAfter: number;
  gain: number;
}

/**
 * The controlled share after adding a circle for `team` (war.Territory.fill:
 * a cell belongs to the circle when its centre is within r; bounding cells
 * from GridOf, clamped to the grid). terr = decoded territory grid (v 0..3),
 * mask = Territory mask; counts are cells held by one side only, in mask.
 */
export function areaPreview(terr: Uint8Array, mask: Uint8Array, grid: number, size: number, team: number, c: { x: number; z: number; r: number }): AreaPreview {
  const cell = size / grid;
  const gridOf = (v: number) => Math.max(0, Math.min(grid - 1, Math.floor(v / cell)));
  const bit = team === 0 ? 1 : 2;
  const add = new Uint8Array(grid * grid);
  const i0 = gridOf(c.x - c.r), j0 = gridOf(c.z - c.r), i1 = gridOf(c.x + c.r), j1 = gridOf(c.z + c.r);
  const r2 = c.r * c.r;
  for (let j = j0; j <= j1; j++) {
    const dz = (j + 0.5) * cell - c.z;
    for (let i = i0; i <= i1; i++) {
      const dx = (i + 0.5) * cell - c.x;
      if (dx * dx + dz * dz <= r2) add[j * grid + i] = bit;
    }
  }
  let a0 = 0, b0 = 0, a1 = 0, b1 = 0, total = 0;
  for (let k = 0; k < grid * grid; k++) {
    if (!mask[k]) continue;
    total++;
    const v = terr[k], w = v | add[k];
    if (v === 1) a0++;
    else if (v === 2) b0++;
    if (w === 1) a1++;
    else if (w === 2) b1++;
  }
  const pct = (n: number) => (total ? (100 * n) / total : 0);
  const ownBefore = pct(team === 0 ? a0 : b0), ownAfter = pct(team === 0 ? a1 : b1);
  return { before: { a: a0, b: b0 }, after: { a: a1, b: b1 }, total, ownBefore, ownAfter, gain: ownAfter - ownBefore };
}

// ---------------------------------------------------------------- touch: confirm buttons while placing

/** the keys the touch confirm buttons stand in for (left click places: 建てる) */
export const BUILD_CONFIRM_KEYS = { KeyR: '回転', Escape: 'やめる' } as const;

/**
 * Touch placing (spec "Build placement"): the ghost follows the aim as on a PC; 建てる is the left click
 * (the scene's onClick), 回転 the R key, やめる the Esc key. Shown only while build mode is on.
 */
export class BuildConfirm {
  readonly root: HTMLElement;
  private shown = false;

  constructor(parent: HTMLElement, act: { place(): void; rotate(): void; cancel(): void }) {
    this.root = el('div', 'build-confirm', parent);
    kitButton(this.root, '建てる').addEventListener('click', () => act.place());
    kitButton(this.root, BUILD_CONFIRM_KEYS.KeyR, 'ghost').addEventListener('click', () => act.rotate());
    kitButton(this.root, BUILD_CONFIRM_KEYS.Escape, 'ghost').addEventListener('click', () => act.cancel());
  }

  show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.root.classList.toggle('on', on);
  }
}

// ---------------------------------------------------------------- build mode UI + ghost

export interface BuildRequest {
  type: string;
  x: number;
  z: number;
  rot: number;
}

export class BuildMode {
  active = false;
  typeIdx = 0;
  rot = 0;
  /** the preview on the ground (own screen only: nothing is sent until the click) */
  readonly preview: BuildPreview;
  readonly group: THREE.Group;
  readonly root: HTMLElement;
  private rows: HTMLElement[] = [];
  private costEls: HTMLElement[] = [];
  private icEls: HTMLElement[] = [];
  private iconsShown = false;
  private heldEl: HTMLElement;
  private reasonEl: HTMLElement;
  private areaEl: HTMLElement;
  private held = NaN;
  private reasonFor = { type: '', code: '' as string | null };
  private area = { type: '', x: NaN, z: NaN, terr: null as Uint8Array | null, text: '' };
  private readonly gainIn: GainInput = { terr: null, mask: new Uint8Array(0), grid: 0, size: 0, team: 0 };
  private readonly lastBuf: { req: BuildRequest; code: string | null } = { req: { type: '', x: 0, z: 0, rot: 0 }, code: null };
  /** the last prediction: where, and the code (null = looks fine) */
  last: { req: BuildRequest; code: string | null } | null = null;

  /** `models`: the buildings' model cache, so the preview shows the very model the world will draw */
  constructor(parent: HTMLElement, private readonly mode: string, models: PreviewModels | null = null) {
    // a framed panel (bottom right, above the action bar); the crystals held sit at the right of its title
    const p = panel(parent, 'build', '建築');
    this.root = p.root;
    this.heldEl = el('span', 'build-held', p.root.firstChild as HTMLElement);
    const list = el('div', 'build-list', p.body);
    BUILD_TYPES.forEach((t, k) => {
      const r = el('div', 'k-row build-row', list);
      keyLabel(r, String(k + 1));
      // the icon slot; its image is requested when the panel first opens (lazy per screen)
      this.icEls.push(el('span', 'k-ic build-ic', r));
      el('span', 'nm', r, building(t)?.name ?? t);
      this.costEls.push(el('span', 'cost', r, costRow(t, mode, 0).text));
      el('span', 'help', r, TYPE_HELP[t] ?? '');
      // a tap or click on a row picks the type, as its number key does (touch has no number keys here)
      r.addEventListener('mousedown', (ev) => {
        ev.stopPropagation();
        this.select(k);
      });
      this.rows.push(r);
    });
    this.reasonEl = el('div', 'build-reason', p.body);
    this.areaEl = el('div', 'build-area', p.body);
    el('div', 'build-keys', p.body, '左クリック 設置 ／ R 90°回転 ／ 1〜7 種類 ／ B・Esc 終了');
    this.preview = new BuildPreview(models);
    this.group = this.preview.group;
    this.group.visible = false;
    this.select(0);
  }

  get type(): string {
    return BUILD_TYPES[this.typeIdx];
  }

  toggle(on = !this.active): void {
    this.active = on;
    if (on && !this.iconsShown) {
      this.iconsShown = true;
      BUILD_TYPES.forEach((t, k) => this.icEls[k].replaceWith(iconEl('buildings', t, 64, '', 'build-ic')));
      this.icEls = [];
    }
    this.root.classList.toggle('on', on);
    this.group.visible = on;
    this.last = null;
  }

  select(k: number): void {
    if (k < 0 || k >= BUILD_TYPES.length) return;
    this.typeIdx = k;
    this.rows.forEach((r, i) => r.classList.toggle('on', i === k));
    this.area.type = '';
  }

  rotate(): void {
    this.rot = (this.rot + 1) % 4;
  }

  /** the crystals held, next to each cost (red where they fall short); the DOM is touched only on a change */
  private showHeld(held: number): void {
    if (held === this.held) return;
    this.held = held;
    this.heldEl.textContent = heldText(held);
    BUILD_TYPES.forEach((t, k) => {
      const c = costRow(t, this.mode, held);
      this.costEls[k].classList.toggle('short', c.short);
      this.rows[k].classList.toggle('short', c.short);
    });
  }

  /** moves the ghost to the aim point (snapped to 0.5 m) and predicts the server's answer */
  update(aim: [number, number, number], ctx: BuildCtx, terr: Uint8Array | null, mask: Uint8Array): void {
    if (!this.active) return;
    const x = Math.round(aim[0] * 2) / 2, z = Math.round(aim[2] * 2) / 2;
    const type = this.type, rot = this.rot;
    const code = predictBuild(ctx, type, x, z, rot);
    const l = this.lastBuf;
    l.req.type = type; l.req.x = x; l.req.z = z; l.req.rot = rot; l.code = code;
    this.last = l;
    this.showHeld(ctx.held);
    this.preview.update(type, ctx.team, x, z, rot, !code, ctx.feet, ctx.size, ctx.heightAt);
    // the cells a tower gains, on the ground (a war without a territory grid yet: nothing)
    const gi = this.gainIn;
    gi.terr = terr; gi.mask = mask; gi.grid = ctx.grid; gi.size = ctx.size; gi.team = ctx.team;
    this.preview.setGain(terr ? gi : null, ctx.heightAt);
    const rf = this.reasonFor;
    if (rf.type !== type || rf.code !== code) {
      rf.type = type;
      rf.code = code;
      this.reasonEl.textContent = code ? `置けません: ${code === 'rule' && building(type) ? RULE_TEXT[building(type)!.placement_rule] || BUILD_ERROR_TEXT.rule : code === 'cap' ? buildCapText(type) : buildErrorText(code)}` : `置けます（${touchPage() ? '「建てる」' : '左クリック'}）`;
      this.reasonEl.classList.toggle('bad', !!code);
    }
    // the area gain of a territory circle
    const r = territoryRadius(type, ctx.size);
    const a = this.area;
    if (r > 0) {
      if (terr && (a.type !== type || a.x !== x || a.z !== z || a.terr !== terr)) {
        a.type = type;
        a.x = x;
        a.z = z;
        a.terr = terr;
        const p = areaPreview(terr, mask, ctx.grid, ctx.size, ctx.team, { x, z, r });
        a.text = `支配域の予測: ${p.ownBefore.toFixed(1)}% → ${p.ownAfter.toFixed(1)}%（+${p.gain.toFixed(1)}）${p.gain > 0 ? '（色付きのマスが増える分）' : ''}`;
        this.areaEl.textContent = a.text;
      } else if (!terr && this.areaEl.textContent) {
        this.areaEl.textContent = '';
        a.terr = null;
      }
    } else if (a.type !== type) {
      a.type = type;
      this.areaEl.textContent = type === 'guard_tower' ? `射程 ${Number(MASTER.config.guard_tower_range_m)} m の敵を ${Number(MASTER.config.guard_tower_interval_ms) / 1000} 秒ごとに撃ちます（橙の輪）` : '';
    }
  }

  dispose(): void {
    this.preview.dispose();
    this.root.remove();
  }
}
