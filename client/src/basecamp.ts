// The home base camp (base-camp): each team's warehouse building (倉庫) by its base, and what the player
// does there. The server places the building (mapdata/warehouse.go) and sends it in welcome.mapInfo:
// `warehouses` (each team's storehouse centre on the ground and the side its front faces) and `extraProps`
// (its pieces — storehouse, crates, barrels — after props.json's, in the server's Map.Props order, so their
// box ids line up). applyExtraProps puts the pieces in the client's props (collision, drawing: town/props.ts
// draws kind storehouse) and takes Buildable off the cells round them as the server does.
//
// At the camp (inReach: warehouse_range_m of the base point or of the storehouse, as econ.Ledger.AtWarehouse)
// a small world-space menu floats over the storehouse: 「V 倉庫」, 「P 職業を変える」 and 「設定」 (tappable on a
// phone, keys on a PC). restyleBlock mirrors the server's restyle rules (server/restyle.go) for the menu's
// label; the server's answer stays authoritative.
import { el } from './ui/kit';
import type { MapData, Prop, V3 } from './terrain';

export interface WarehouseInfo { team: number; x: number; y: number; z: number; face: string }
export interface ExtraProp { kind: string; min: number[]; max: number[]; face?: string; look?: string }
export interface CampInfo { warehouses?: WarehouseInfo[]; extraProps?: ExtraProp[]; keepBuildM?: number }

/** how high over the storehouse's ground the menu floats (m): over its roof */
export const CAMP_MENU_LIFT_M = 4.6;

/**
 * Appends the server's placed props to the map (before the sim gets its boxes and the scene draws them) and clears
 * Buildable (and the walk-through decor) on every cell whose centre is within keepBuildM of one (mapdata.ClearBuildable).
 */
export function applyExtraProps(map: MapData, info: CampInfo): void {
  const extra = info.extraProps ?? [];
  if (!extra.length) return;
  const k = info.keepBuildM ?? 0;
  const g = map.grid, cell = map.hf.size / g;
  for (const p of extra) {
    const o: Prop = { kind: p.kind, min: p.min.map(Math.fround) as V3, max: p.max.map(Math.fround) as V3 };
    if (p.face) o.face = p.face;
    if (p.look) o.look = p.look;
    map.hf.props.push(o);
    const x0 = o.min[0] - k, z0 = o.min[2] - k, x1 = o.max[0] + k, z1 = o.max[2] + k;
    const i0 = Math.max(0, Math.floor(x0 / cell)), i1 = Math.min(g - 1, Math.floor(x1 / cell));
    const j0 = Math.max(0, Math.floor(z0 / cell)), j1 = Math.min(g - 1, Math.floor(z1 / cell));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * cell, z = (j + 0.5) * cell;
        if (x > x0 && x < x1 && z > z0 && z < z1) {
          map.buildable[j * g + i] = 0;
          if (map.decor) map.decor[j * g + i] = 0;
        }
      }
  }
  map.hf.propsChanged();
}

/** team's warehouse building, if the map has one */
export function warehouseOf(info: CampInfo, team: number): WarehouseInfo | null {
  return info.warehouses?.find((w) => w.team === team) ?? null;
}

/**
 * econ.Ledger.AtWarehouse: feet within range (3D) of the base point (on its ground) or of the warehouse building
 * (the ground under its storehouse centre)
 */
export function inReach(feet: readonly number[], base: readonly number[] | undefined, baseY: number, wh: WarehouseInfo | null, range: number): boolean {
  if (base && Math.hypot(feet[0] - base[0], feet[1] - baseY, feet[2] - base[1]) <= range) return true;
  return !!wh && Math.hypot(feet[0] - wh.x, feet[1] - wh.y, feet[2] - wh.z) <= range;
}

export interface RestyleCtx {
  /** the war is under way (a change before it is the prep screen's own) */
  active: boolean;
  dead: boolean;
  summoned: boolean;
  mounted: boolean;
  atCamp: boolean;
  /** local ms of my last enemy damage dealt or taken (0: none) */
  combatAt: number;
  /** local ms before which the server refuses another change (my last accepted change + cooldown) */
  readyAt: number;
  now: number;
  peaceMs: number;
}

/** why the server would refuse a style change now (server/restyle.go restyleRefusal), or null */
export function restyleBlock(c: RestyleCtx): string | null {
  if (!c.active) return null;
  if (c.summoned) return '召喚中は変えられません';
  if (c.dead) return '倒れている間は変えられません';
  if (c.mounted) return '馬から降りてください';
  if (!c.atCamp) return '自軍の本拠地（倉庫のそば）でだけ変えられます';
  if (c.combatAt && c.now - c.combatAt < c.peaceMs) return `戦闘中（あと ${Math.ceil((c.peaceMs - (c.now - c.combatAt)) / 1000)} 秒）`;
  if (c.now < c.readyAt) return `あと ${Math.ceil((c.readyAt - c.now) / 1000)} 秒`;
  return null;
}

/** the once-per-session hint at the first war (sessionStorage; tests may pass their own store) */
export const CAMP_HINT_KEY = 'rw.campHint';
export const CAMP_HINT_TEXT = '本拠地の倉庫で結晶を預けられます';
export function takeCampHint(store: Pick<Storage, 'getItem' | 'setItem'> | null = typeof sessionStorage === 'undefined' ? null : sessionStorage): boolean {
  try {
    if (!store || store.getItem(CAMP_HINT_KEY)) return false;
    store.setItem(CAMP_HINT_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

export interface CampActions {
  warehouse(): void;
  restyle(): void;
  settings(): void;
}

/**
 * The world-space menu over my storehouse while I am in reach: 「V 倉庫」「P 職業を変える」「設定」. Each entry is a button
 * (a tap or a click with the pointer free); the keys say the same on a PC. The 職業 entry shows why it is closed now.
 */
export class CampMenu {
  readonly root: HTMLElement;
  private readonly restyleBtn: HTMLButtonElement;
  private readonly restyleSub: HTMLElement;
  private readonly title: HTMLElement;
  shown = false;

  constructor(parent: HTMLElement, act: CampActions, touch: () => boolean) {
    this.root = el('div', 'camp-menu', parent);
    this.root.style.display = 'none';
    this.title = el('div', 'camp-title', this.root, '本拠地の倉庫');
    const row = el('div', 'camp-row', this.root);
    const btn = (key: string, label: string, f: () => void) => {
      const b = el('button', 'camp-btn', row);
      b.type = 'button';
      const k = el('span', 'camp-key', b, key);
      k.dataset.key = key;
      el('span', 'camp-lbl', b, label);
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        f();
      });
      return b;
    };
    btn('V', '倉庫', () => act.warehouse());
    this.restyleBtn = btn('P', '職業を変える', () => act.restyle());
    this.restyleSub = el('small', 'camp-sub', this.restyleBtn);
    btn('Esc', '設定', () => act.settings());
    this.root.classList.toggle('touch', touch());
  }

  /** places the menu at screen point sp (null: hidden) with the 職業 entry's reason (null: open) */
  frame(sp: [number, number] | null, block: string | null, touch: boolean): void {
    const on = !!sp;
    if (on !== this.shown) {
      this.shown = on;
      this.root.style.display = on ? 'block' : 'none';
    }
    if (!sp) return;
    this.root.classList.toggle('touch', touch);
    this.root.style.transform = `translate(${sp[0].toFixed(1)}px, ${sp[1].toFixed(1)}px) translate(-50%, -100%)`;
    const sub = block ?? '';
    if (this.restyleSub.textContent !== sub) this.restyleSub.textContent = sub;
    this.restyleBtn.classList.toggle('off', !!block);
  }

  /** the title line (tests / the screenshot) */
  get titleText(): string {
    return this.title.textContent ?? '';
  }
}
