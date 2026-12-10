// Preparation screen (GDD §5.2, §9): pick one of the offered styles and
// build the 8-slot skill set within the budget. validateLoadout is a port of
// Go combat.ValidateLoadout (same rules, same order) so the screen refuses
// exactly what the server would; the server's answer stays authoritative
// (loadout{style,skills} or error{code:"phase"|"loadout"}).
import { WEAPONS, weaponName, weaponOf } from './crafting';
import { MASTER, type SkillDef, TUNING, defaultLoadout, statusLabel, styleLabel } from './master';
import { type IconFamily, type IconSize, iconEl, preloadIcons, screenIcons, skillFamily } from './ui/icons';
import { closeX, el, gauge, kitButton } from './ui/kit';
import { skillDesc } from './skillinfo';
import { cardHover, skillCard } from './ui/skillcard';
import { kitTip } from './ui/tip';
import { type CompEntry, compositionRow, compositionText } from './ui/teamcomp';
import { pressWord } from './touch/mode';

type SkillLike = Pick<SkillDef, 'id' | 'style_ids' | 'enabled' | 'geometry' | 'required_effect' | 'build_points' | 'requires_weapon'> & {
  effects: { status_id: string }[];
};

export interface LoadoutData {
  styles: Map<string, { id: string; enabled: boolean }>;
  skills: Map<string, SkillLike>;
  offered: string[];
  slots: number;
  budget: number;
  /** crafted weapon ids the player owns (the server's word; unlocks requires_weapon skills) */
  owned: Set<string>;
}

/** The rules' inputs from the bundled master/tuning (a fresh copy; tests may add skills). */
export function loadoutData(owned: readonly string[] = []): LoadoutData {
  return {
    styles: new Map(MASTER.styles.map((s) => [s.id, s])),
    skills: new Map(MASTER.skills.map((s) => [s.id, s as SkillLike])),
    offered: [...TUNING.offered_styles],
    slots: MASTER.config.skill_slots,
    budget: MASTER.config.loadout_budget,
    owned: new Set(owned),
  };
}

export type LoadoutCode = 'style' | 'not_offered' | 'slots' | 'unknown_skill' | 'duplicate' | 'wrong_style' | 'locked' | 'budget' | 'requires';
export interface LoadoutError {
  code: LoadoutCode;
  skill?: string;
  text: string;
}

const nameOf = (d: LoadoutData, id: string) => {
  const s = d.skills.get(id) as SkillLike & { name?: string };
  return s?.name ?? id;
};

/** Sum of build_points of the known skills. */
export function loadoutPoints(skills: string[], d: LoadoutData = loadoutData()): number {
  return skills.reduce((n, id) => n + (d.skills.get(id)?.build_points ?? 0), 0);
}

/**
 * combat.ValidateLoadout: the style exists, is enabled and offered; at most
 * skill_slots skills, each known, enabled, not repeated and of the style;
 * a crafted skill (requires_weapon) only with its weapon in d.owned;
 * total build_points <= loadout_budget; every required_effect granted by a
 * geometry "self" effect of another equipped skill. null = valid.
 */
export function validateLoadout(style: string, skills: string[], d: LoadoutData = loadoutData()): LoadoutError | null {
  const st = d.styles.get(style);
  if (!st || !st.enabled) return { code: 'style', text: 'そのスタイルはありません' };
  if (!d.offered.includes(style)) return { code: 'not_offered', text: `「${styleLabel(style)}」はまだ選べません` };
  if (skills.length > d.slots) return { code: 'slots', text: `技は ${d.slots} 枠までです（${skills.length} 個あります）` };
  const seen = new Set<string>();
  const producers = new Map<string, string[]>();
  let points = 0;
  for (const id of skills) {
    const sk = d.skills.get(id);
    if (!sk || !sk.enabled) return { code: 'unknown_skill', skill: id, text: `使えない技が入っています（${id}）` };
    if (seen.has(id)) return { code: 'duplicate', skill: id, text: `「${nameOf(d, id)}」が 2 回入っています` };
    seen.add(id);
    if (!sk.style_ids.includes(style)) return { code: 'wrong_style', skill: id, text: `「${nameOf(d, id)}」は「${styleLabel(style)}」の技ではありません` };
    const w = sk.requires_weapon;
    if (w && !d.owned.has(w)) return { code: 'locked', skill: id, text: `「${nameOf(d, id)}」は「${weaponName(w)}」を作ると使えます` };
    points += sk.build_points;
    if (sk.geometry === 'self') for (const ef of sk.effects) producers.set(ef.status_id, [...(producers.get(ef.status_id) ?? []), id]);
  }
  if (points > d.budget) return { code: 'budget', text: `構成点が ${points - d.budget} 点多すぎます（${points} / ${d.budget}）` };
  for (const id of skills) {
    const req = d.skills.get(id)!.required_effect;
    if (!req) continue;
    if (!(producers.get(req) ?? []).some((p) => p !== id)) {
      const hint = [...d.skills.values()].find((s) => s.geometry === 'self' && s.style_ids.includes(style) && s.enabled && s.id !== id && s.effects.some((e) => e.status_id === req));
      return { code: 'requires', skill: id, text: `「${nameOf(d, id)}」には「${statusLabel(req)}」を付ける技${hint ? `（${nameOf(d, hint.id)} など）` : ''}が要ります` };
    }
  }
  return null;
}

// ---------------------------------------------------------------- screen

/** the one-glyph mark of a weapon element on a crafted skill's badge (colours in kit.css .el-<element>) */
export const ELEMENT_GLYPH: Record<string, string> = { fire: '炎', ice: '氷', thunder: '雷', poison: '毒' };

export const GEOMETRY_TEXT: Record<string, string> = {
  self: '自己強化', cone: '近接・扇', circle: '周囲', line: '直線', projectile: '射撃', arc: '曲射', ground: '地点', dash: '突進',
};

export interface PrepEvents {
  /** send loadout{style, skills} */
  submit(style: string, skills: string[]): void;
  /** the screen opened or closed (pause input / pointer lock) */
  onToggle?(open: boolean): void;
  /** the touch 無線 button (a PC holds Tab): opens or closes the team radio's wheel over this screen */
  onRadio?(): void;
}

/**
 * the practice range's second set for a style: the basic attack, then the style's skills the default set leaves out
 * (crafted ones included), up to `slots` — with the default set every skill of the style is one of two clicks away
 */
export function restLoadout(style: string, slots = MASTER.config.skill_slots): string[] {
  const def = defaultLoadout(style);
  const pool = MASTER.skills.filter((s) => s.enabled && s.style_ids.includes(style));
  const basic = pool.find((s) => s.id.startsWith('basic_'));
  const rest = pool.filter((s) => !def.includes(s.id) && s !== basic).map((s) => s.id);
  return [...(basic ? [basic.id] : []), ...rest].slice(0, slots);
}

/** the practice range's rules: every crafted weapon owned, no build-point budget (server rangeLoadout) */
export function rangeData(): LoadoutData {
  return { ...loadoutData(WEAPONS.map((w) => w.id)), budget: Infinity };
}

/** a style's role line from master ("盾・拘束"), or '' */
export const styleRole = (id: string): string => (MASTER.styles.find((s) => s.id === id) as { role?: string } | undefined)?.role ?? '';

/**
 * The preparation screen (a kit modal): the offered styles as emblem cards, the style's skill pool with
 * icons, the 8 equipped slots (icon, key 1–8, the name under it), the budget gauge and the reason.
 */
export class PrepScreen {
  readonly root: HTMLElement;
  style: string;
  skills: string[];
  private pending = false;
  /**
   * the server accepted our 決定 in a match before the start: the set is locked (styles, pool, slots ignore clicks), the
   * button reads 「✓ 決定済み」 and the status line says what happens next, until 変更する (or the war starts: release())
   */
  confirmed = false;
  /** 変更する was pressed after a 決定: the server still holds the last decided set until 決定 again */
  private changing = false;
  /** what happens next, from setClock (「開戦まで 23 秒」, the queue's head count) */
  private next = '';
  private data = loadoutData();
  private stylesEl: HTMLElement;
  private poolEl: HTMLElement;
  private slotsEl: HTMLElement;
  private budgetEl: HTMLElement;
  private budgetFill: HTMLElement;
  private reasonEl: HTMLElement;
  private okBtn: HTMLButtonElement;
  private okLbl: HTMLElement;
  private changeBtn: HTMLButtonElement;
  private resetBtn: HTMLButtonElement;
  private box: HTMLElement;
  private statusEl: HTMLElement;
  private statusLine: HTMLElement;
  private clockEl: HTMLElement;
  /** M15: the full card of the skill last hovered (or long-pressed on a phone) */
  private infoEl: HTMLElement;
  private infoSkill: string | null = null;
  /** what the info box shows now: a skill id, or '' for the hint */
  private infoShown: string | null = null;
  /** icon elements reused across renders (a click re-renders; a reused icon keeps its loaded image, no flicker) */
  private icons = new Map<string, HTMLElement>();
  open = false;
  /** the practice range: any time, every skill, no budget (setRange) */
  range = false;
  /** base-camp: opened at the home base during a war — 決定 changes the style now (server restyle.go; setRestyle) */
  restyle = false;
  private defaultNote = '';
  private titleEl!: HTMLElement;
  private noteEl!: HTMLElement;
  private budgetBox!: HTMLElement;
  private restBtn!: HTMLButtonElement;
  /** my team's composition (setTeam): 「味方の編成」 under the note, bots included; hidden in the practice range */
  private teamEl: HTMLElement;
  private team: CompEntry[] = [];
  private teamShown = '';

  constructor(parent: HTMLElement, style: string, skills: string[], private readonly ev: PrepEvents) {
    this.style = style;
    this.skills = [...skills];
    this.root = el('div', 'k-modal prep', parent);
    const box = (this.box = el('div', 'k-panel prep-box', this.root));
    const head = el('div', 'k-title prep-head', box);
    const body = el('div', 'k-body', box);
    this.titleEl = el('span', 'prep-title', head, '出撃準備');
    this.clockEl = el('span', 'prep-clock', head);
    if (ev.onRadio) {
      // a phone has no Tab: the team radio from this screen too (kit.css shows it on a touch screen only)
      const radio = el('button', 'k-btn k-ghost prep-radio', head, '無線');
      radio.type = 'button';
      radio.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        ev.onRadio?.();
      });
    }
    closeX(head, () => this.toggle(false));
    this.noteEl = el('p', 'prep-note', body, `スタイルを 1 つ選び、技を ${loadoutData().slots} 枠まで組んでください。構成点の合計は ${loadoutData().budget} 点まで。開戦後は自軍の本拠地（倉庫のそば）でだけ変えられます。`);
    this.defaultNote = this.noteEl.textContent ?? '';
    this.teamEl = el('div', 'prep-team', body);
    this.teamEl.hidden = true;
    this.stylesEl = el('div', 'prep-styles', body);
    const cols = el('div', 'prep-cols', body);
    const left = el('div', 'prep-pool-wrap', cols);
    el('h3', '', left, `技の一覧（${pressWord()}で追加）`);
    this.poolEl = el('div', 'prep-pool k-scroll', left);
    const right = el('div', 'prep-slots-wrap', cols);
    el('h3', '', right, `装備（${pressWord()}で外す）`);
    this.slotsEl = el('div', 'prep-slots', right);
    const bud = (this.budgetBox = el('div', 'prep-budget', right));
    this.budgetEl = el('div', 'prep-budget-text', bud);
    this.budgetFill = gauge(bud, 'prep-gauge', '').fill;
    this.infoEl = el('div', 'prep-info', right);
    // the foot: the reason (or, decided, the status line) and the buttons; on a phone it stays at the sheet's bottom
    const foot = el('div', 'prep-foot', body);
    this.reasonEl = el('div', 'prep-reason', foot);
    this.statusEl = el('div', 'prep-status', foot);
    this.statusLine = el('span', 'st', this.statusEl);
    el('small', '', this.statusEl, '編成はロック中です。変えるときは「変更する」（開戦まで変えられます）');
    const btns = el('div', 'prep-btns', foot);
    this.resetBtn = kitButton(btns, '既定の構成に戻す', 'ghost');
    this.resetBtn.onclick = () => this.setSkills(defaultLoadout(this.style));
    this.restBtn = kitButton(btns, '残りの技', 'ghost');
    this.restBtn.classList.add('prep-rest');
    this.restBtn.hidden = true;
    this.restBtn.onclick = () => this.setSkills(restLoadout(this.style, this.data.slots));
    const close = kitButton(btns, '閉じる（P）', 'ghost');
    close.classList.add('prep-close'); // a phone has the ✕ (kit.css hides this one there)
    close.onclick = () => this.toggle(false);
    this.changeBtn = kitButton(btns, '変更する', 'ghost');
    this.changeBtn.classList.add('prep-change');
    this.changeBtn.onclick = () => this.unlock();
    this.okBtn = kitButton(btns, 'この構成で決定', 'primary');
    this.okBtn.classList.add('prep-ok');
    this.okLbl = this.okBtn.children[0] as HTMLElement; // kitButton's .k-lbl
    this.okBtn.onclick = () => this.submit();
    this.render();
  }

  /**
   * the practice range: every crafted skill unlocked, no budget, applied at once at any time (「この構成で試す」),
   * a second preset 「残りの技」 (restLoadout)
   */
  setRange(): void {
    if (this.range) return;
    this.range = true;
    this.data = rangeData();
    this.titleEl.textContent = '職業と技を選ぶ（練習場）';
    this.noteEl.textContent = `職業を 1 つ選び、技を ${this.data.slots} 枠まで組んでください。練習場では工房の技もすべて使え、構成点の上限もありません。「残りの技」で、既定の構成に入っていない技をまとめて試せます。`;
    this.budgetBox.hidden = true;
    this.restBtn.hidden = false;
    this.teamEl.hidden = true;
    this.render();
  }

  /**
   * base-camp: on — the screen was opened at the home base during a war: 決定 changes the style at once (full HP and Pw,
   * statuses cleared; refused in combat, mounted, summoned or within the cooldown); off — the 出撃準備 screen again
   */
  setRestyle(on: boolean, cooldownS = 20, peaceS = 5): void {
    if (this.range || on === this.restyle) return;
    this.restyle = on;
    this.confirmed = false;
    this.changing = false;
    this.titleEl.textContent = on ? '職業を変える（本拠地）' : '出撃準備';
    this.noteEl.textContent = on
      ? `職業と技を選び直せます。変えると HP と Pw は新しい職業で満タンになり、状態異常は消えます。戦闘中（${peaceS} 秒以内に攻撃した・された）、騎乗中、召喚中は変えられず、一度変えると ${cooldownS} 秒は変えられません。`
      : this.defaultNote;
    this.render();
  }

  /**
   * my team's composition now (every player of my team, bots included; the server never sends the enemy's styles
   * before the war starts): a row of style icons with counts, redrawn when it changes
   */
  setTeam(entries: CompEntry[]): void {
    this.team = entries;
    if (this.open) this.renderTeam();
  }

  /** the 「味方の編成」 row (nothing to redraw when the counts are the same) */
  private renderTeam(): void {
    const key = compositionText(this.team);
    this.teamEl.hidden = this.range || this.team.length === 0;
    if (key === this.teamShown || this.teamEl.hidden) return;
    this.teamShown = key;
    this.teamEl.replaceChildren(el('span', 'prep-team-h', undefined, `味方の編成（${this.team.reduce((n, e) => n + e.n, 0)} 人）`));
    compositionRow(this.teamEl, this.team, 0, 'prep-team-row');
  }

  toggle(open = !this.open): void {
    if (open === this.open) return;
    this.open = open;
    this.root.classList.toggle('on', open);
    if (open) {
      this.preload();
      this.render();
    }
    this.ev.onToggle?.(open);
  }

  /**
   * the crafted weapons the server says we own (match welcome, twelcome, crafted): unlocks their
   * skills in the pool; un-owned crafted skills stay listed but locked
   */
  setOwned(weapons: readonly string[]): void {
    if (this.range) return; // the range owns everything
    this.data = loadoutData(weapons);
    this.render();
  }

  /**
   * the remaining preparation time (or the queue head count) shown in the header; next = what happens next for the
   * decided state's status line (「開戦まで 23 秒」), the header text when not given
   */
  setClock(text: string, next = text): void {
    if (this.clockEl.textContent !== text) this.clockEl.textContent = text;
    if (next !== this.next) {
      this.next = next;
      if (this.open && this.confirmed) this.renderFoot();
    }
  }

  /** the decided state's status line: this set goes into the war, and what happens next */
  statusText(): string {
    return `この構成で出撃します。${this.next}`;
  }

  /**
   * the server accepted a loadout (also the welcome's). confirm: an answer to our 決定 in a match before the start —
   * the screen stays open, decided and locked. Returns whether it is now decided (else the caller closes it as before).
   */
  accepted(style: string, skills: string[], confirm = false): boolean {
    const restyle = style !== this.style;
    const same = !restyle && skills.length === this.skills.length && skills.every((s, i) => s === this.skills[i]);
    this.style = style;
    this.skills = [...skills];
    if (this.pending && confirm) {
      this.confirmed = true;
      this.changing = false;
    } else if (!same) this.confirmed = false; // a different set from the server (a rejoin's welcome): not the one we decided
    this.pending = false;
    if (restyle && this.open) this.preload();
    this.render();
    return this.confirmed;
  }

  /** the server refused (error phase/loadout): keep the screen, editable, allow another try */
  refused(): void {
    this.pending = false;
    this.confirmed = false;
    this.render();
  }

  /** 変更する: editable again (allowed until the start); 決定 again re-decides */
  unlock(): void {
    if (!this.confirmed) return;
    this.confirmed = false;
    this.changing = true;
    this.render();
  }

  /** the war started (or a new one is queued): the decided state ends */
  release(): void {
    if (!this.confirmed && !this.changing) return;
    this.confirmed = false;
    this.changing = false;
    this.render();
  }

  /** decided or waiting for the server: the set takes no clicks */
  get locked(): boolean {
    return this.confirmed || this.pending;
  }

  /** warm the cache for this screen's icons (never awaited: the text labels show meanwhile) */
  private preload(): void {
    void preloadIcons(screenIcons('prep', { style: this.style, loadout: this.skills }));
  }

  private icon(family: IconFamily, id: string, size: IconSize, fallback: string): HTMLElement {
    const key = `${family}/${id}/${size}`;
    let e = this.icons.get(key);
    if (!e) this.icons.set(key, (e = iconEl(family, id, size, fallback)));
    return e;
  }

  private submit(): void {
    if (this.locked || validateLoadout(this.style, this.skills, this.data)) return;
    this.pending = true;
    this.ev.submit(this.style, [...this.skills]);
    this.render();
  }

  private setStyle(id: string): void {
    if (this.locked || id === this.style) return;
    this.style = id;
    this.skills = [...defaultLoadout(id)];
    this.preload();
    this.render();
  }

  private setSkills(s: string[]): void {
    if (this.locked) return;
    this.skills = [...s];
    this.render();
  }

  private render(): void {
    // closed: nothing to draw, and no icon is requested before the screen opens (toggle(true) renders)
    if (!this.open) return;
    this.renderTeam();
    const d = this.data;
    this.stylesEl.replaceChildren(
      ...d.offered.map((id) => {
        const b = el('button', `prep-style${id === this.style ? ' on' : ''}`);
        b.type = 'button';
        el('span', 'k-slot', b).appendChild(this.icon('styles', id, 64, styleLabel(id).slice(0, 2)));
        const tx = el('span', 'tx', b);
        el('span', 'nm', tx, styleLabel(id));
        const role = styleRole(id);
        if (role) el('small', '', tx, role);
        b.onclick = () => this.setStyle(id);
        return b;
      }),
    );
    const pool = MASTER.skills.filter((s) => s.enabled && s.style_ids.includes(this.style));
    this.poolEl.replaceChildren(
      ...pool.map((s) => {
        const on = this.skills.includes(s.id);
        const weapon = weaponOf(s.id);
        const locked = !!weapon && !d.owned.has(weapon.id);
        const r = el('button', `k-row prep-skill${on ? ' on' : ''}${weapon ? (locked ? ' locked' : ' crafted') : ''}`);
        r.type = 'button';
        r.dataset.skill = s.id;
        r.appendChild(this.icon(skillFamily(s.id), s.id, 64, ''));
        if (weapon) {
          // the element badge on the icon's corner: one glyph per element of the weapon
          const badge = el('span', 'badge', r);
          for (const e of weapon.elements) el('span', `el-${e}`, badge, ELEMENT_GLYPH[e] ?? '');
          kitTip(badge, weapon.name, true);
          if (locked) {
            r.disabled = true;
            kitTip(r, `「${weapon.name}」を工房で作ると使えます`);
          }
        }
        const nm = el('span', 'nm', r, s.name);
        if (s.required_effect) el('span', 'req', nm, `要:${statusLabel(s.required_effect)}`);
        if (weapon) el('span', 'wp', nm, locked ? `工房で「${weapon.name}」を作ると解放` : weapon.name);
        el('span', 'desc', nm, skillDesc(s.id));
        const hold = cardHover(r, () => this.showInfo(s.id), () => {});
        el('span', 'geo', r, GEOMETRY_TEXT[s.geometry] ?? s.geometry);
        el('span', 'pw', r, `Pw ${s.pw_cost}`);
        el('span', 'pt', r, `${s.build_points} 点`);
        r.onclick = () => {
          if (hold.swallow() || locked) return;
          if (on) this.setSkills(this.skills.filter((x) => x !== s.id));
          else if (this.skills.length < d.slots) this.setSkills([...this.skills, s.id]);
        };
        return r;
      }),
    );
    const err = validateLoadout(this.style, this.skills, d);
    this.slotsEl.replaceChildren(
      ...Array.from({ length: d.slots }, (_, i) => {
        const id = this.skills[i];
        const sk = id ? MASTER.skills.find((s) => s.id === id) : undefined;
        const r = el('button', `k-slot prep-slot${id ? '' : ' empty'}${err?.skill === id && id ? ' bad' : ''}`);
        r.type = 'button';
        if (id) r.appendChild(this.icon(skillFamily(id), id, 128, sk ? sk.name : id));
        else el('span', 'k-ic', r).appendChild(el('span', 'k-ic-fb', undefined, '— 空き —'));
        el('span', 'k-key', r, String(i + 1));
        if (sk) el('span', 'pt', r, `${sk.build_points} 点`);
        el('span', 'nm', r, sk ? sk.name : '');
        if (id) {
          const hold = cardHover(r, () => this.showInfo(id), () => {});
          r.onclick = () => {
            if (!hold.swallow()) this.setSkills(this.skills.filter((_, k) => k !== i));
          };
        }
        return r;
      }),
    );
    this.renderInfo();
    this.box.classList.toggle('locked', this.confirmed);
    this.box.classList.toggle('busy', this.pending);
    const pts = loadoutPoints(this.skills, d);
    this.budgetEl.textContent = `構成点 ${pts} / ${d.budget}（残り ${d.budget - pts}）`;
    this.budgetFill.style.width = `${Math.min(100, (100 * pts) / d.budget)}%`;
    this.budgetFill.classList.toggle('over', pts > d.budget);
    this.renderFoot(err);
  }

  /** M15: show the full card of skill id in the info box */
  private showInfo(id: string): void {
    if (id === this.infoSkill) return;
    this.infoSkill = id;
    this.renderInfo();
    // a phone's sheet scrolls: bring the card into view (a PC shows it beside the pool already)
    if (this.root.ownerDocument?.documentElement?.dataset?.input === 'touch') this.infoEl.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }

  /** the info box: the card of the skill last pointed at (of this style), else how to see one */
  private renderInfo(): void {
    const sk = this.infoSkill ? MASTER.skills.find((s) => s.id === this.infoSkill) : undefined;
    if (sk && sk.style_ids.includes(this.style)) {
      if (this.infoShown !== sk.id) this.infoEl.replaceChildren(skillCard(sk));
      this.infoShown = sk.id;
      return;
    }
    this.infoSkill = null;
    if (this.infoShown === '') return;
    this.infoShown = '';
    const touch = this.root.ownerDocument?.documentElement?.dataset?.input === 'touch';
    this.infoEl.replaceChildren(el('div', 'prep-info-hint', undefined, touch ? '技を長押しすると、ここに説明が出ます' : '技にマウスを乗せると、ここに説明が出ます'));
  }

  /** the reason or status line and the buttons (the decided state, sending, editable) */
  private renderFoot(err = validateLoadout(this.style, this.skills, this.data)): void {
    const done = this.confirmed;
    this.reasonEl.textContent = err
      ? `組めません: ${err.text}`
      : this.pending
        ? 'サーバーの確認を待っています…'
        : this.changing
          ? '変更中: もう一度「この構成で決定」を押すと反映されます（押さなければ決定済みの構成で出撃します）'
          : this.range
            ? 'この構成で試せます'
            : this.restyle
              ? 'この構成に変えられます'
              : 'この構成で出撃できます';
    this.reasonEl.classList.toggle('bad', !!err);
    this.reasonEl.hidden = done;
    this.statusEl.hidden = !done;
    if (done) {
      const t = this.statusText();
      if (this.statusLine.textContent !== t) this.statusLine.textContent = t;
    }
    this.okLbl.textContent = done ? '✓ 決定済み' : this.pending ? '送信中…' : this.range ? 'この構成で試す' : this.restyle ? 'この職業に変える' : 'この構成で決定';
    this.okBtn.classList.toggle('done', done);
    this.okBtn.classList.toggle('sending', this.pending);
    this.okBtn.disabled = !!err || this.pending;
    this.okBtn.setAttribute('aria-disabled', String(done || this.pending || !!err));
    this.changeBtn.hidden = !done;
    this.resetBtn.disabled = this.pending;
    this.resetBtn.hidden = done; // nothing to reset in a decided set (変更する first)
    this.restBtn.disabled = this.pending;
  }
}
