// Economy HUD (GDD §4, §7.2, §9): the economy line top left under the status chips (crystals carried, item
// budget left, the team warehouse); the F/G recovery items on the action bar (bottom right) with the reason a
// use is blocked; above the skill bar the mining gauge (X toggle or C held at a node) and the interaction
// prompt; the trade offer (top right) and the trade (Z) and warehouse (V) dialogs as kit modals. Error codes
// from reqResult/itemResult/tradeAnswer are shown as Japanese toasts.
import { MASTER, item, miningMs } from '../master';
import { St } from '../protocol';
import { el, kitButton, panel } from '../ui/kit';
import type { ActionBar } from './actionbar';
import { MINE_KEY, MINE_REFUSE_TEXT } from './minetoggle';
import type { HudRegions } from './layout';
import { TEAM_NAME } from './war';

/** reqResult / tradeAnswer codes for trade and warehouse (server/warglue.go errCode) */
export const ECON_ERROR_TEXT: Record<string, string> = {
  request_id: '要求の番号が正しくありません',
  amount: '個数が正しくありません',
  dead: '戦闘不能のあいだはできません',
  team: '同じ陣営の相手にしか渡せません',
  target: '相手が見つかりません',
  range: '相手（倉庫）から離れすぎています',
  not_enough: '結晶が足りません',
  cap: `上限を超えます（所持 ${Number(MASTER.config.personal_crystal_cap)}・倉庫 ${Number(MASTER.config.warehouse_cap)}）`,
  no_offer: '受け取れる申し出がありません',
  cooldown: `引き出しは ${Number(MASTER.config.warehouse_transfer_interval_ms) / 1000} 秒に 1 回までです`,
  phase: '戦争中にしか使えません',
  busy: '要求が多すぎます。少し待ってください',
  declined: '相手が受け取りを断りました',
};

/** itemResult codes */
export const ITEM_ERROR_TEXT: Record<string, string> = {
  item: 'その回復品は使えません',
  dead: '戦闘不能のあいだは使えません',
  busy: '攻撃中・行動不能のあいだは使えません',
  stiff: '使ったばかりです（使用硬直）',
  budget: '回復予算が足りません',
  slot_busy: '同じ系統の持続回復がまだ続いています',
  phase: '戦争中にしか使えません',
  summoned: '召喚中は使えません',
};

/** The HP items F cycles through and the Pw items G cycles through (master items, enabled). */
/** what the interaction prompt (bottom centre) knows */
export interface HintView {
  dead: boolean;
  building: boolean;
  crouch: boolean;
  nearNode: boolean;
  /** the node in range has run dry */
  nodeDry?: boolean;
  /** within warehouse range of our base during the war */
  warehouse: boolean;
  /** an ally within trade range and crystals in hand */
  trade: boolean;
  /** summoned: undefined on foot; else whether the summon may trade (master can_trade) */
  summonCanTrade?: boolean;
}

/** The prompt for what can be done here, or '' (none the server would refuse: a summon never mines). */
export function interactionHint(v: HintView): string {
  if (v.building || v.dead || v.crouch) return '';
  const summoned = v.summonCanTrade !== undefined;
  const trade = !summoned || v.summonCanTrade;
  if (v.nearNode && !summoned) return v.nodeDry ? MINE_REFUSE_TEXT.dry : `${MINE_KEY.label} 採掘（もう一度 ${MINE_KEY.label} で止める・C 長押しでも掘れます）`;
  if (v.warehouse && trade) return 'V 倉庫の出し入れ';
  if (v.trade && trade) return 'Z 味方に結晶を渡す';
  return '';
}

export const ITEM_KEYS: Record<'F' | 'G', string[]> = {
  F: MASTER.items.filter((i) => i.enabled && i.resource === 'HP').map((i) => i.id),
  G: MASTER.items.filter((i) => i.enabled && i.resource === 'PW').map((i) => i.id),
};

export interface ItemView {
  budget: number;
  lockUntil: number;
  now: number;
  state: number;
  /** local time a regen of each kind (HP/PW) still runs until */
  regenUntil: { HP: number; PW: number };
  /** summoned: a summon's body takes no items */
  summoned?: boolean;
}

/** short labels for the F/G slots, keyed like the server's itemResult codes */
export const ITEM_BLOCK_SHORT: Record<string, string> = {
  item: '使えません',
  dead: '戦闘不能',
  budget: '予算不足',
  stiff: '使用硬直',
  busy: '行動中',
  slot_busy: '持続回復中',
  phase: '戦争中のみ',
  summoned: '召喚中',
};

/**
 * Why the item cannot be used now: the server's itemResult code, predicted
 * (server/warglue.go order), or null. Long text: ITEM_ERROR_TEXT; slot label: ITEM_BLOCK_SHORT.
 */
export function itemBlock(id: string, v: ItemView): string | null {
  const it = item(id);
  if (v.summoned) return 'summoned'; // the server refuses before looking at the item
  if (!it || !it.enabled) return 'item';
  if (v.state === St.Dead) return 'dead';
  if (v.budget < it.cost) return 'budget';
  if (v.now < v.lockUntil) return 'stiff';
  if ((v.state >= St.Startup && v.state <= St.Recovery) || v.state === St.Hitstun || v.state === St.Stun || v.state === St.Down) return 'busy';
  if (it.tick_interval_ms > 0 && v.now < v.regenUntil[it.resource]) return 'slot_busy';
  return null;
}

/** how long a regen item keeps its slot busy (ms): ceil(total / tick) ticks of tick_interval_ms */
export const regenMs = (id: string): number => {
  const it = item(id);
  return it && it.tick_interval_ms > 0 ? Math.ceil(it.total / it.tick_amount) * it.tick_interval_ms : 0;
};

export interface MiningInput {
  crouch: boolean;
  moving: boolean;
  alive: boolean;
  nearNode: boolean;
  held: number;
}

/**
 * The mining gauge: the server mines one crystal per miningMs(held) of
 * uninterrupted crouching at a node. The client runs the same cycle: it
 * starts when mining starts (crouch still at a node), restarts after each
 * full interval (a crystal lands) and on a hit; standing up, moving or
 * leaving the node stops it. A held change from a trade or the warehouse
 * only changes the interval, it does not restart the cycle.
 * null = not mining. needMs -1 = at the self-mine cap.
 */
export class MiningTracker {
  private t0 = -1;
  constructor(private readonly mode: string) {}

  update(now: number, s: MiningInput): { progress: number; needMs: number } | null {
    if (!s.crouch || s.moving || !s.alive || !s.nearNode) {
      this.t0 = -1;
      return null;
    }
    if (this.t0 < 0) this.t0 = now;
    const need = miningMs(s.held, this.mode);
    if (need < 0) {
      this.t0 = now;
      return { progress: 0, needMs: -1 };
    }
    if (now - this.t0 >= need) this.t0 = now; // a crystal landed: the next one
    return { progress: Math.min(1, (now - this.t0) / need), needMs: need };
  }

  /** a hit interrupts mining (server: Ledger.Interrupt) */
  interrupt(now: number): void {
    if (this.t0 >= 0) this.t0 = now;
  }
}

/** the mining chip's texts: elapsed / interval seconds, the node's reserve, how to stop */
export function miningChip(m: { progress: number; needMs: number }, o: { toggled: boolean; left: number | null }): { label: string; text: string; left: string; stop: string } {
  const text = m.needMs < 0 ? `自力では ${MASTER.config.self_mine_cap} 個までです` : `${((m.needMs * m.progress) / 1000).toFixed(1)} / ${(m.needMs / 1000).toFixed(1)} 秒`;
  return { label: '採掘中…', text, left: o.left === null ? '' : `鉱脈 残り ${o.left}`, stop: o.toggled ? `${MINE_KEY.label} で停止` : 'C を離すと停止' };
}

export interface Ally {
  id: number;
  name: string;
  dist: number;
}

export interface EconEvents {
  trade(to: number, n: number): void;
  answer(req: string, from: number, accept: boolean): void;
  warehouse(n: number, deposit: boolean): void;
  /** a dialog that needs the cursor opened or closed */
  onModal(open: boolean): void;
}

export class EconHud {
  readonly root: HTMLElement;
  private heldEl: HTMLElement;
  private budgetEl: HTMLElement;
  private whEl: HTMLElement;
  private mineEl: HTMLElement;
  private mineFill: HTMLElement;
  private mineText: HTMLElement;
  private mineLeft: HTMLElement;
  private mineStop: HTMLElement;
  private hintEl: HTMLElement;
  private offerEl: HTMLElement;
  private modal: HTMLElement;
  modalOpen: 'trade' | 'warehouse' | null = null;
  /** the selected item per key */
  readonly pick: Record<'F' | 'G', string> = { F: ITEM_KEYS.F.includes('regen') ? 'regen' : ITEM_KEYS.F[0], G: ITEM_KEYS.G[0] };
  held = 0;
  budget = 0;
  stock = 0;
  budgetMax: number;
  /** the rules' budget (変異 may raise budgetMax over it) */
  readonly baseBudgetMax: number;

  /** `bar`: the action bar whose F/G buttons show the picked items */
  constructor(regions: HudRegions, private team: number, budgetMax: number, private readonly ev: EconEvents, private readonly bar: ActionBar) {
    this.budgetMax = this.baseBudgetMax = budgetMax;
    const line = el('div', 'k-panel econ-line', regions.tl);
    this.root = line;
    const row = (label: string, gem = false) => {
      const r = el('div', 'econ-row', line);
      if (gem) el('span', 'gem', r, '◆');
      el('span', 'lb', r, label);
      return el('span', 'v', r);
    };
    this.heldEl = row('結晶', true);
    this.budgetEl = row('回復予算');
    this.whEl = row(`倉庫（${TEAM_NAME[team]}）`);
    el('div', 'act-tip', bar.root, 'Shift+F / Shift+G で回復品を切替');
    // above the skill bar (CSS orders them before it): the mining gauge, then the prompt above that
    this.mineEl = el('div', 'mining', regions.bc);
    el('span', 'lb', this.mineEl, '採掘中…');
    this.mineFill = el('div', 'fill', el('div', 'track', this.mineEl));
    this.mineText = el('span', 'tx', this.mineEl);
    this.mineLeft = el('span', 'left', this.mineEl);
    this.mineStop = el('span', 'stop', this.mineEl);
    this.hintEl = el('div', 'econ-hint', regions.bc);
    this.offerEl = el('div', 'k-panel offer', regions.tr);
    this.modal = el('div', 'k-modal econ-modal', regions.tl.parentElement as HTMLElement);
    this.set({ held: 0, budget: budgetMax, warehouse: 0 });
  }

  /** the war economy shows (false in a PvE mode: the economy line, the prompts and trade offers stay hidden; the F/G items stay) */
  private shown = true;
  showEconomy(on: boolean): void {
    this.shown = on;
    this.root.style.display = on ? '' : 'none';
    this.offerEl.style.display = on ? '' : 'none';
    if (!on) this.hintEl.textContent = '';
  }

  setTeam(t: number): void {
    this.team = t;
    (this.whEl.previousSibling as HTMLElement).textContent = `倉庫（${TEAM_NAME[t]}）`;
  }

  set(e: { held: number; budget: number; warehouse: number }): void {
    this.held = e.held;
    this.budget = e.budget;
    this.stock = e.warehouse;
    this.heldEl.textContent = `${e.held} / ${MASTER.config.personal_crystal_cap}`;
    this.budgetEl.textContent = `${e.budget} / ${this.budgetMax}`;
    this.whEl.textContent = `${e.warehouse} / ${MASTER.config.warehouse_cap}`;
  }

  /** 変異 (渇きの祠): the budget's max under the run's rules */
  setBudgetMax(n: number): void {
    this.budgetMax = n;
    this.budgetEl.textContent = `${this.budget} / ${n}`;
  }

  cycle(k: 'F' | 'G'): void {
    const list = ITEM_KEYS[k];
    this.pick[k] = list[(list.indexOf(this.pick[k]) + 1) % list.length];
  }

  /** the F/G buttons: the picked item's icon, name and cost, and the blocking reason (greyed) */
  items(v: ItemView): void {
    for (const k of ['F', 'G'] as const) {
      const pick = this.pick[k];
      const it = item(pick);
      const code = itemBlock(pick, v);
      this.bar.set(k, { icon: { family: 'items', id: pick }, label: `${it?.name ?? '—'} ${it?.cost ?? ''}`, why: (code && ITEM_BLOCK_SHORT[code]) ?? null, on: false });
    }
  }

  /** the mining chip: null hides it; `toggled` = the X toggle keeps crouch; `left` = the node's reserve if known */
  mining(m: { progress: number; needMs: number } | null, o: { toggled: boolean; left: number | null } = { toggled: false, left: null }): void {
    this.mineEl.classList.toggle('on', !!m);
    if (!m) return;
    const c = miningChip(m, o);
    this.mineFill.style.width = m.needMs < 0 ? '0%' : `${(m.progress * 100).toFixed(1)}%`;
    if (this.mineText.textContent !== c.text) this.mineText.textContent = c.text;
    if (this.mineLeft.textContent !== c.left) this.mineLeft.textContent = c.left;
    if (this.mineStop.textContent !== c.stop) this.mineStop.textContent = c.stop;
  }

  hint(text: string): void {
    if (!this.shown) text = '';
    if (this.hintEl.textContent !== text) this.hintEl.textContent = text;
    this.hintEl.classList.toggle('on', text !== '');
  }

  /** the newest pending offer to us, with Y/N */
  offer(o: { req: string; from: number; n: number; name: string } | null): void {
    if (!this.shown) o = null;
    this.offerEl.classList.toggle('on', !!o);
    if (!o) return;
    const key = `${o.req}:${o.from}`;
    if (this.offerEl.dataset.key === key) return;
    this.offerEl.dataset.key = key;
    this.offerEl.replaceChildren();
    el('div', 'tx', this.offerEl, `${o.name} が結晶 ${o.n} 個を渡そうとしています`);
    const b = el('div', 'btns', this.offerEl);
    const yes = kitButton(b, '受け取る（Y）');
    const no = kitButton(b, '断る（N）', 'ghost');
    yes.onclick = () => this.ev.answer(o.req, o.from, true);
    no.onclick = () => this.ev.answer(o.req, o.from, false);
  }

  closeModal(): void {
    if (!this.modalOpen) return;
    this.modalOpen = null;
    this.refreshWarehouse = () => {}; // the closed dialog's elements are gone
    this.modal.classList.remove('on');
    this.modal.replaceChildren();
    this.ev.onModal(false);
  }

  private openModal(kind: 'trade' | 'warehouse', title: string): HTMLElement {
    this.refreshWarehouse = () => {};
    this.modal.replaceChildren();
    this.modalOpen = kind;
    this.modal.classList.add('on');
    const box = panel(this.modal, 'econ-dlg', title).body;
    this.ev.onModal(true);
    return box;
  }

  private numberInput(parent: HTMLElement, max: number, value: number): HTMLInputElement {
    const r = el('label', 'num-row', parent);
    el('span', '', r, '個数');
    const inp = el('input', 'k-input', r);
    inp.type = 'number';
    inp.setAttribute('autocomplete', 'off');
    inp.min = '1';
    inp.max = String(Math.max(1, max));
    inp.value = String(Math.max(1, Math.min(max, value)));
    setTimeout(() => inp.focus(), 0);
    return inp;
  }

  /** Z: pick an ally (nearest first; beyond trade_range_m disabled) and a count */
  openTrade(allies: Ally[]): void {
    const box = this.openModal('trade', '結晶を渡す');
    const range = MASTER.config.trade_range_m;
    if (!this.held) el('p', 'warn', box, '結晶を持っていません');
    if (!allies.length) el('p', 'warn', box, '近くに味方がいません');
    let chosen = allies.find((a) => a.dist <= range)?.id ?? -1;
    const list = el('div', 'ally-list', box);
    const rows = allies.map((a) => {
      const r = el('button', `k-row ally${a.dist > range ? ' far off' : ''}${a.id === chosen ? ' on' : ''}`, list);
      r.type = 'button';
      el('span', 'nm', r, a.name);
      el('span', 'd', r, a.dist > range ? `${a.dist.toFixed(1)} m（${range} m 以内に近づいてください）` : `${a.dist.toFixed(1)} m`);
      r.disabled = a.dist > range;
      r.onclick = () => {
        chosen = a.id;
        rows.forEach((x, k) => x.classList.toggle('on', allies[k].id === chosen));
      };
      return r;
    });
    const inp = this.numberInput(box, Math.min(this.held, MASTER.config.personal_crystal_cap), 1);
    el('p', 'note', box, `所持 ${this.held} 個。相手が承認すると渡ります（相手の所持は ${MASTER.config.personal_crystal_cap} 個まで）。`);
    const b = el('div', 'btns', box);
    const send = kitButton(b, '渡す（Enter）');
    const close = kitButton(b, '閉じる（Esc）', 'ghost');
    const go = () => {
      const n = Math.floor(Number(inp.value));
      if (chosen < 0 || !(n > 0)) return;
      this.ev.trade(chosen, n);
      this.closeModal();
    };
    send.onclick = go;
    send.disabled = chosen < 0 || !this.held;
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') go();
      if (e.key === 'Escape') this.closeModal();
    };
    close.onclick = () => this.closeModal();
  }

  /** V near the own base: deposit or withdraw */
  openWarehouse(): void {
    const box = this.openModal('warehouse', `倉庫（${TEAM_NAME[this.team]}）`);
    const info = el('p', 'note', box);
    const refresh = () => (info.textContent = `倉庫 ${this.stock} / ${MASTER.config.warehouse_cap} ・ 所持 ${this.held} / ${MASTER.config.personal_crystal_cap}（引き出しは 1 回 ${MASTER.config.warehouse_transfer_max} 個・1 秒に 1 回まで）`);
    refresh();
    const inp = this.numberInput(box, MASTER.config.warehouse_transfer_max, Math.max(1, this.held));
    const b = el('div', 'btns', box);
    const dep = kitButton(b, '預ける');
    const wd = kitButton(b, '引き出す');
    const close = kitButton(b, '閉じる（Esc）', 'ghost');
    const go = (deposit: boolean) => {
      const n = Math.floor(Number(inp.value));
      if (n > 0) this.ev.warehouse(n, deposit);
    };
    dep.onclick = () => go(true);
    wd.onclick = () => go(false);
    inp.onkeydown = (e) => {
      if (e.key === 'Escape') this.closeModal();
    };
    close.onclick = () => this.closeModal();
    this.refreshWarehouse = refresh;
  }

  /** updates the open warehouse dialog after an econ message */
  refreshWarehouse: () => void = () => {};
}
