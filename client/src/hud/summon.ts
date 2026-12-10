// The summon menu (T): each summon with its cost, how many more the team may
// field, and why it cannot be summoned now. The reasons are predicted in the
// server's order (server/summon.go Game.summon) so the menu names the same
// one the server would answer.
import { footprint } from '../build';
import { MASTER, SUMMON_TYPES, TUNING, modeDef, summonStats } from '../master';
import type { BuildingJSON } from '../protocol';
import { iconEl } from '../ui/icons';
import { el, keyLabel, panel } from '../ui/kit';

/** what the menu needs to know about us and the war */
export interface SummonView {
  phase: string;
  alive: boolean;
  summoned: boolean;
  stealth: boolean;
  /** not idle or jumping, or in item stiffness */
  busy: boolean;
  team: number;
  mode: string;
  held: number;
  feet: [number, number, number];
  /** our base centre (x, z) */
  base: [number, number];
  buildings: BuildingJSON[];
  /** the summon id of every summoned player of our team (ourselves included) */
  teamSummons: string[];
}

export interface SummonOption {
  id: string;
  name: string;
  cost: number;
  /** how many more of this summon the team may field now (team total and type cap, the smaller) */
  capLeft: number;
  /** the server's refusal code this request would get, or null */
  why: string | null;
}

/** the summon's facility from our feet: 'base' → place, a building → facility or place, or null (in reach) */
function facilityBlock(building: string, v: SummonView): string | null {
  if (building === 'base') {
    const r = modeDef(v.mode)?.base_radius_m ?? 0;
    return Math.hypot(v.feet[0] - v.base[0], v.feet[2] - v.base[1]) > r ? 'place' : null;
  }
  let found = false;
  for (const b of v.buildings) {
    if (b.team !== v.team || b.type !== building || !b.done) continue;
    found = true;
    const f = footprint(b.type, b.x, b.z, b.rot);
    const dx = Math.max(0, f.minX - v.feet[0], v.feet[0] - f.maxX);
    const dz = Math.max(0, f.minZ - v.feet[2], v.feet[2] - f.maxZ);
    if (Math.hypot(dx, dz) <= TUNING.summon_facility_range_m) return null;
  }
  return found ? 'place' : 'facility';
}

/** Each summon type with the first refusal the server would give (summon.go order), or null. */
export function summonOptions(v: SummonView): SummonOption[] {
  const totalCap = modeDef(v.mode)?.summon_total_cap ?? 0;
  const total = v.teamSummons.length;
  return SUMMON_TYPES.map((id) => {
    const st = summonStats(id, v.mode);
    const name = MASTER.summons.find((s) => s.id === id)?.name ?? id;
    if (!st) return { id, name, cost: 0, capLeft: 0, why: 'type' };
    const same = v.teamSummons.filter((s) => s === id).length;
    const capLeft = Math.max(0, Math.min(totalCap - total, st.typeCap > 0 ? st.typeCap - same : Infinity));
    let why: string | null = null;
    if (v.phase !== 'active') why = 'phase';
    else if (!v.alive) why = 'dead';
    else if (v.summoned) why = 'summoned';
    else if (v.stealth) why = 'stealth';
    else if (v.busy) why = 'busy';
    else why = facilityBlock(st.building, v);
    if (!why && capLeft <= 0) why = 'cap';
    if (!why && v.held < st.cost) why = 'funds';
    return { id, name, cost: st.cost, capLeft, why };
  });
}

/** Whether we may build or trade (warehouse included) now: always on foot
 * (summon undefined); summoned only if the summon's master can_build /
 * can_trade say so (server summonAllows). */
export function summonAllows(summon: string | undefined, what: 'build' | 'trade'): boolean {
  if (!summon) return true;
  const s = MASTER.summons.find((x) => x.id === summon);
  return !!(what === 'build' ? s?.can_build : s?.can_trade);
}

/** What a body's form change (its player message: summon = the new summon,
 * undefined = back on foot) shows. A body that comes back on foot because it
 * died shows no light column and no banner. Starting a summon, and dying,
 * end our item regens (server StopRegens / ItemTick), so the F/G slot
 * prediction forgets them. */
export function formChange(summon: string | undefined, dead: boolean): { flash: 'summon' | 'back' | null; banner: boolean; clearRegens: boolean } {
  if (summon) return { flash: 'summon', banner: true, clearRegens: true };
  return dead ? { flash: null, banner: false, clearRegens: true } : { flash: 'back', banner: true, clearRegens: false };
}

/** reqResult codes of summon/unsummon (server/warglue.go), and `summoned` for what a summon may not do */
export const SUMMON_ERROR_TEXT: Record<string, string> = {
  type: 'その召喚は使えません',
  phase: '交戦中にだけ召喚できます',
  dead: '戦闘不能のあいだは召喚できません',
  summoned: '召喚中はできません',
  stealth: '潜伏中は召喚できません',
  busy: '動作中は召喚できません',
  facility: '必要な施設が完成していません',
  place: '施設から遠すぎます',
  cap: '陣営の召喚の枠がいっぱいです',
  funds: '結晶が足りません',
  not_summoned: '召喚していません',
};

/** short slot labels for the menu rows */
const WHY_SHORT: Record<string, string> = {
  type: '使えません',
  phase: '交戦中のみ',
  dead: '戦闘不能',
  summoned: '召喚中',
  stealth: '潜伏中',
  busy: '動作中',
  facility: '施設がない',
  place: '施設から遠い',
  cap: '枠がいっぱい',
  funds: '結晶不足',
};

const FACILITY_TEXT: Record<string, string> = { base: '本拠地の範囲で' };

/** The T menu: a framed panel (bottom right, above the action bar) listing the summons; the scene feeds it
 * options every frame while open. */
export class SummonMenu {
  readonly root: HTMLElement;
  private head: HTMLElement;
  private list: HTMLElement;
  private key = '';
  open = false;

  constructor(parent: HTMLElement, private readonly onPick: (i: number) => void) {
    const p = panel(parent, 'summon-menu', '召喚');
    this.root = p.root;
    this.head = el('div', 'sm-head', p.body);
    this.list = el('div', 'sm-list', p.body);
    el('div', 'sm-foot', p.body, '1〜3 で召喚 ／ T・Esc で閉じる ／ 召喚中に T で解除');
  }

  /** shows (or refreshes) the menu; `used` / `cap` is the team's summon count */
  show(opts: SummonOption[], used = 0, cap = 0, held = 0): void {
    this.open = true;
    this.root.classList.add('on');
    const key = JSON.stringify([opts, used, cap, held]);
    if (key === this.key) return;
    this.key = key;
    this.head.textContent = `陣営の召喚 ${used} / ${cap}　所持結晶 ${held}`;
    this.list.replaceChildren(
      ...opts.map((o, i) => {
        const row = el('div', `k-row sm-row${o.why ? ' blocked' : ''}`);
        row.dataset.summon = o.id;
        keyLabel(row, String(i + 1));
        row.appendChild(iconEl('summons', o.id, 64, '', 'sm-ic'));
        const nm = el('span', 'sm-name', row, o.name);
        const b = MASTER.summons.find((s) => s.id === o.id)?.required_building ?? '';
        el('span', 'sm-where', nm, FACILITY_TEXT[b] ?? `${MASTER.buildings.find((x) => x.id === b)?.name ?? b}の近くで`);
        el('span', 'sm-cost', row, `結晶 ${o.cost}`);
        el('span', 'sm-cap', row, `残り ${o.capLeft}`);
        el('span', 'sm-why', row, o.why ? (WHY_SHORT[o.why] ?? o.why) : '召喚できます');
        row.addEventListener('mousedown', (ev) => {
          ev.stopPropagation();
          this.onPick(i);
        });
        return row;
      }),
    );
  }

  hide(): void {
    this.open = false;
    this.root.classList.remove('on');
  }
}
