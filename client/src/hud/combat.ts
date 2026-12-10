// Combat HUD (GDD §9; spec "Layout", "Slot states"): the six anchored HUD regions; bottom centre holds the
// style emblem, HP and Pw and the 8 skill slots (icon, key, Pw cost, the reason a slot cannot be used now,
// the real cast-lock sweep and a ready flash); top left the own status chips. Also damage numbers, name
// plates, the toast and the help box. DOM writes happen only when a shown value changed.
import { type SkillDef, TUNING, anySkill, statusLabel } from '../master';
import { StaminaBar } from './stamina';
import { St } from '../protocol';
import { type IconFamily, iconEl, skillFamily } from '../ui/icons';
import { el, gauge, keyLabel } from '../ui/kit';
import { type CastLockView, READY_FLASH_MS } from './castlock';
import { type PlateBox, type PlateShow, PlateScratch, declutterPlates, plateSize, textPx, trailStep } from './feedback';
import { type HudRegions, applyUiScale, hudRegions } from './layout';
import type { MessageLog } from './msglog';
import { helpLines, keyRows } from './keys';
import type { RadioPrefs } from '../radio/radio';
import type { TransportPref } from '../transport';
import { SettingsPanel } from './settings';
import { type HorseView, horseShown } from './horse';
import { SkillHelp } from './skillhelp';
import { kitTip } from '../ui/tip';

export interface SelfView {
  hp: number;
  maxHp: number;
  pw: number;
  maxPw: number;
  state: number;
  statuses: Set<string>;
  /** a 呼び水 primer waits (self modFlags ModPrimed): the next spell with an element is changed by it */
  primed?: boolean;
}

/** The Pw a cast of sk needs now: a waiting primer halves a fire spell's cost, rounded up (combat primedSkill:
 * (cost + 1) / 2 in integers); every other skill its own cost. */
export function pwNeeded(sk: SkillDef, primed: boolean | undefined): number {
  return primed && sk.element === 'fire' ? Math.ceil(sk.pw_cost / 2) : sk.pw_cost;
}

/** How the primer marks a slot: 'primer' on the 呼び水 slot while it waits, 'fire' / 'ice' / 'lightning' on a
 * spell it will change, '' otherwise (or no primer). */
export function primeMark(sk: SkillDef | undefined, primed: boolean | undefined): string {
  if (!sk || !primed) return '';
  if (sk.prime) return 'primer';
  return sk.element === 'fire' || sk.element === 'ice' || sk.element === 'lightning' ? sk.element : '';
}

/** Why a slot cannot be used now, or null. Exported for tests. */
export function slotBlock(sk: SkillDef | undefined, me: SelfView): string | null {
  if (!sk) return '空き';
  if (me.state === St.Dead) return '戦闘不能';
  if (me.state === St.Stun || me.state === St.Down || me.statuses.has('stun') || me.statuses.has('knockdown')) return '行動不能';
  if (me.statuses.has('disarm') && !sk.id.startsWith('basic_')) return '封'; // 封 leaves the basic attack
  if (me.pw < pwNeeded(sk, me.primed)) return 'Pw不足';
  if (sk.required_effect && !me.statuses.has(sk.required_effect)) return `要:${statusLabel(sk.required_effect)}`;
  return null;
}

/** What a slot shows now: the reason it cannot be used (null = usable), Pw short (cost in red), the cast lock
 * (every slot dims while the game refuses casts) and the cast slot's sweep (share of the lock still to run). */
export function slotView(sk: SkillDef | undefined, me: SelfView, lock: CastLockView): { why: string | null; nopw: boolean; locked: boolean; sweep: number } {
  const why = slotBlock(sk, me);
  return { why, nopw: why === 'Pw不足', locked: lock.locked, sweep: lock.locked && sk && lock.skill === sk.id ? lock.left : 0 };
}

/** whose emblem sits at the left of the bar: our style, or the summon we are riding */
export type SlotOwner = { family: Extract<IconFamily, 'styles' | 'summons'>; id: string; label: string };

/** Whether a press of sk should predict its stance and telegraph locally:
 * only when the server should start a cast. Re-pressing the running channel
 * (channelSkill = its id) only stops it (no cast, no castFail). */
export function predictsCast(sk: SkillDef, me: SelfView, channelSkill?: string): boolean {
  return channelSkill !== sk.id && !slotBlock(sk, me);
}

/** The skill in each of the slotCount slots (infantry or summon skills); undefined = an empty slot. */
export function slotSkills(loadout: string[], slotCount: number, mode: string): (SkillDef | undefined)[] {
  return Array.from({ length: slotCount }, (_, i) => (loadout[i] ? anySkill(loadout[i], mode) : undefined));
}

export const CAST_FAIL_TEXT: Record<string, string> = {
  slot: 'その枠には技がありません',
  no_pw: 'Pw が足りません',
  range: '射程の外です',
  need_effect: '必要な効果がかかっていません',
  state: '今は技を出せません',
  not_equipped: '装備していない技です',
  bad_aim: '照準が正しくありません',
  los: '射線が通っていません',
  item_lock: '回復品の使用硬直中です',
  mounted: '馬から降りました（もう一度押すと技）',
  dismount: '降りた直後です',
};


/** a plate's elements and last written state; as a PlateBox it joins the frame's declutter (layoutPlates) */
interface Plate extends PlateBox {
  e: HTMLElement; fill: HTMLElement; trail: HTMLElement; name: HTMLElement; focus: boolean; target: boolean; trailW: number; bot: boolean; mode: PlateShow;
  /** the name's width at 12 px and the lines over it (the BOT tag), for plateSize */
  nameW: number; lines: number;
  /** display as last written; in this frame's declutter; removed */
  shown: boolean; laid: boolean; gone: boolean;
}

/** a name plate's elements: a small "BOT" tag before the name for a bot (filled seat), the name, the HP track */
export function buildPlate(parent: HTMLElement, name: string, team: number, cls: string, bot: boolean): Plate {
  const e = el('div', `plate team${team}${cls ? ' ' + cls : ''}`, parent);
  e.dataset.team = String(team);
  if (bot) el('span', 'ptag', e, 'BOT');
  const nm = el('div', 'pname', e, name);
  const track = el('div', 'track', e);
  const trail = el('div', 'trail', track);
  const fill = el('div', 'fill', track);
  return {
    e, fill, trail, name: nm, focus: false, target: false, trailW: -1, bot, mode: 'full',
    nameW: textPx(name, 12), lines: bot ? 1 : 0, shown: true, laid: false, gone: false,
    sx: 0, sy: 0, w: 0, h: 0, bw: 0, bh: 0, prio: 0, want: 'full', keep: false, outY: 0, outMode: 'full',
  };
}

/** a float() number, to update while it shows */
export type FloatHandle = object;

interface Float {
  e: HTMLElement;
  x: number;
  y: number;
  z: number;
  t0: number;
}

/** one skill slot's elements and the state last written to them */
interface Slot {
  e: HTMLElement;
  why: HTMLElement;
  sweep: HTMLElement;
  /** the Pw cost label (null: empty slot) and the cost written to it */
  cost: HTMLElement | null;
  costText: string;
  sk: SkillDef | undefined;
  cls: string;
  whyText: string;
  title: string;
  sweepDeg: number;
}

export class CombatHud {
  readonly root: HTMLElement;
  readonly regions: HudRegions;
  private hpFill: HTMLElement;
  private pwFill: HTMLElement;
  private hpText: HTMLElement;
  private pwText: HTMLElement;
  private chips: HTMLElement;
  private chipKey = '';
  private stealthTag: HTMLElement;
  private stealthOn = false;
  private slots: Slot[] = [];
  private floatsEl: HTMLElement;
  private floats: Float[] = [];
  private platesEl: HTMLElement;
  private plates = new Map<number, Plate>();
  /** this frame's plates for the declutter (layoutPlates), its scratch, and a size out-param */
  private laid: Plate[] = [];
  private readonly plateScratch = new PlateScratch();
  private readonly sz = new Float32Array(2);
  private hpTrailEl: HTMLElement;
  /** the sprint stamina strip (the scene updates it every frame) */
  readonly stamina: StaminaBar;
  private horseBar: HTMLElement;
  private horseFill: HTMLElement;
  private horseText: HTMLElement;
  private horseTag: HTMLElement;
  private horseLast = { w: -1, num: '', tag: '', cls: '\0', on: false };
  private hpBar: HTMLElement;
  /** own HP bar: the drawn share, the white lost chunk behind it, when it last dropped, the flash end */
  private hpShare = 1;
  private hpTrail = 1;
  private hpDropAt = -Infinity;
  private hpFlashUntil = 0;
  private lastUpdate = 0;
  /** the vitals as last written (widths in 0.1 %, texts) */
  private shown = { hpW: -1, trailW: -1, pwW: -1, hp: '', pw: '' };
  /** the cast lock of the last update, the skill it was for, and the slot flashing ready until flashUntil */
  private wasLocked = false;
  private lockSkill: string | null = null;
  private flashSlot = -1;
  private flashUntil = 0;
  private toastEl: HTMLElement;
  private toastUntil = 0;
  private centerEl: HTMLElement;
  private bar: HTMLElement;
  private emblem: HTMLElement;
  private styleEl: HTMLElement;
  private aimEl: HTMLElement;
  readonly crosshair: HTMLElement;
  /** M15: the selected skill's label, slot names and skill cards */
  readonly skillHelp: SkillHelp;
  /** the match's message log: every toast is also logged there */
  log: MessageLog | null = null;

  constructor(parent: HTMLElement, loadout: string[], slotCount: number, who: SlotOwner, onSlotClick: (i: number) => void, private readonly mode = 'war_5') {
    this.root = el('div', 'hud', parent);
    this.platesEl = el('div', 'plates', this.root);
    this.floatsEl = el('div', 'floats', this.root);
    this.crosshair = el('div', 'crosshair', this.root);
    this.regions = hudRegions(this.root);

    this.chips = el('div', 'chips', this.regions.tl);

    // bottom centre: emblem with the style (or summon) name under it, then the column of bars and slots
    this.bar = el('div', 'mh-bar', this.regions.bc);
    const left = el('div', 'mh-left', this.bar);
    this.emblem = el('div', 'k-slot mh-emblem', left);
    this.styleEl = el('div', 'mh-style', left);
    const col = el('div', 'mh-col', this.bar);
    this.aimEl = el('div', 'mh-aim', col);
    this.stealthTag = el('div', 'stealth-tag', col, statusLabel('stealth'));
    el('div', 'mh-summoned', col, '召喚の技');
    // M15: the selected skill's name and one-liner above the bars, and the skill cards
    this.skillHelp = new SkillHelp(this.root, col, () => this.slotsEl);
    const vitals = el('div', 'k-panel mh-vitals', col);
    const hp = gauge(vitals, 'hp', 'HP');
    this.hpBar = hp.root;
    this.hpTrailEl = hp.trail;
    this.hpFill = hp.fill;
    this.hpText = hp.num;
    const pw = gauge(vitals, 'pw', 'Pw');
    this.pwFill = pw.fill;
    this.pwText = pw.num;
    // M14: the horse (shown in PvP only, once setHorse gets a view)
    const hg = gauge(vitals, 'horse', '馬');
    this.horseBar = hg.root;
    this.horseFill = hg.fill;
    this.horseText = hg.num;
    this.horseTag = el('span', 'k-horse-tag', hg.root);
    this.horseBar.style.display = 'none';
    // the sprint stamina: a slim strip over the top edge of the vitals, only while not full (hud/stamina.ts)
    this.stamina = new StaminaBar(vitals, TUNING.sprint.restart_min / TUNING.sprint.stamina_max);
    this.slotsEl = el('div', 'k-panel mh-slots', col);

    this.onSlotClick = onSlotClick;
    this.setLoadout(loadout, slotCount, who);
    this.toastEl = el('div', 'k-toast toast', this.root);
    this.centerEl = el('div', 'center-msg', this.root);
    // H / Esc / ⚙: the settings screen (sound, camera shake, the key table); its ⚙ button under the minimap
    this.settings = new SettingsPanel(this.root, this.regions.tr, {
      onVolume: (v) => this.onVolume?.(v),
      onMusicVolume: (v) => this.onMusicVolume?.(v),
      onShake: (v) => this.onShake?.(v),
      onHoldRepeat: (on) => this.onHoldRepeat?.(on),
      onVoiceVolume: (v) => this.onVoiceVolume?.(v),
      onVoice: (v) => this.onVoice?.(v),
      onRadioVoices: (v) => this.onRadioPrefs?.({ voices: v }),
      onRadioBots: (on) => this.onRadioPrefs?.({ bots: on }),
      onTransport: (v) => this.onTransport?.(v),
      onToggle: (open) => this.onSettings?.(open),
    });
    const lines = helpLines();
    this.settings.setKeys(keyRows());
    this.settings.setTouch(lines.touch);
  }

  /** the settings screen (hud/settings.ts) */
  readonly settings: SettingsPanel;
  /** the settings screen opened or closed */
  onSettings: ((open: boolean) => void) | null = null;
  /** the 押しっぱなしで連続攻撃 box changed */
  onHoldRepeat: ((on: boolean) => void) | null = null;
  /** the 揺れ slider moved (0..1) */
  onShake: ((v: number) => void) | null = null;

  /** shows the 揺れ setting (0..1) */
  setShake(v: number): void {
    this.settings.setShake(v);
  }

  /** the music slider moved (0..1) */
  onMusicVolume: ((v: number) => void) | null = null;

  /** shows the music volume (0..1: 0 = off) and the mute state */
  setMusicVolume(v: number, muted: boolean): void {
    this.settings.setMusicVolume(v, muted);
  }

  /** the radio's ボイス音量 slider moved (0..1) and its 男声 / 女声 choice */
  onVoiceVolume: ((v: number) => void) | null = null;
  onVoice: ((v: 'm1' | 'f1') => void) | null = null;
  /** 通信方式 changed (main.ts: the page's TransportPicker, the lobby's too; from the next connection) */
  onTransport: ((v: TransportPref) => void) | null = null;
  /** the radio's 無線の声 / BOTの無線を表示 changed */
  onRadioPrefs: ((p: Partial<RadioPrefs>) => void) | null = null;

  /** the volume slider moved (0..1) */
  onVolume: ((v: number) => void) | null = null;

  /** shows the volume (0..1) and mute state */
  setVolume(v: number, muted: boolean): void {
    this.settings.setVolume(v, muted);
  }

  /** I was hit: the HP bar flashes */
  hpFlash(now: number): void {
    this.hpFlashUntil = now + 220;
    this.hpBar.classList.add('flash');
  }

  /** the HUD scale for a new window size (the regions scale around their corners); touch: the touch HUD's */
  resize(w: number, h: number, touch = false): void {
    applyUiScale(this.root, w, h, touch);
  }

  /** the skill bar (the touch HUD moves it into its 2×4 grid) */
  slotsEl: HTMLElement;
  private onSlotClick: (i: number) => void;

  /** H: opens or closes the settings screen */
  toggleHelp(): void {
    this.settings.toggle();
  }

  /**
   * (re)builds the 8 slots and the emblem (welcome, accepted loadout, rejoin, summon and back).
   * `summoned`: the slots hold a summon's skills (the empty ones say so) and the bar is marked.
   * A lock sweep or ready flash of the old slots never carries over.
   */
  setLoadout(loadout: string[], slotCount: number, who: SlotOwner, summoned = false): void {
    this.emblem.replaceChildren(iconEl(who.family, who.id, 128, who.label));
    kitTip(this.emblem, who.label, true);
    this.styleEl.textContent = who.label;
    this.bar.classList.toggle('summoned', summoned);
    this.slots = [];
    this.wasLocked = false;
    this.lockSkill = null;
    this.flashSlot = -1;
    this.flashUntil = 0;
    this.slotsEl.replaceChildren();
    const defs = slotSkills(loadout, slotCount, this.mode);
    for (let i = 0; i < slotCount; i++) {
      const sk = defs[i];
      const e = el('div', sk ? 'k-slot' : 'k-slot empty', this.slotsEl);
      e.dataset.slot = String(i);
      if (sk) e.appendChild(iconEl(skillFamily(sk.id), sk.id, 128, sk.name));
      const sweep = el('div', 'sweep', e);
      keyLabel(e, String(i + 1));
      const cost = sk ? el('span', 'cost', e, `${sk.pw_cost}`) : null;
      const why = el('span', 'why', e);
      kitTip(e, sk ? sk.name : '空き');
      e.style.pointerEvents = 'auto';
      e.addEventListener('mousedown', (ev) => {
        ev.stopPropagation();
        this.onSlotClick(i);
      });
      this.slots.push({ e, why, sweep, cost, costText: sk ? `${sk.pw_cost}` : '', sk, cls: e.className, whyText: '', title: e.dataset.tip ?? '', sweepDeg: 0 });
    }
    this.skillHelp.setSlots(this.slots);
  }

  setAimMode(locked: boolean, text: string): void {
    this.aimEl.textContent = text;
    this.crosshair.style.display = locked ? 'block' : 'none';
  }

  /** M14: the own horse (null: no horses here, the gauge is hidden) */
  setHorse(v: HorseView | null): void {
    const l = this.horseLast;
    if (!v) {
      if (l.on) this.horseBar.style.display = 'none';
      l.on = false;
      return;
    }
    if (!l.on) this.horseBar.style.display = '';
    l.on = true;
    const h = horseShown(v), w = Math.round(1000 * h.share) / 10;
    if (w !== l.w) this.horseFill.style.width = `${(l.w = w)}%`;
    if (h.num !== l.num) this.horseText.textContent = l.num = h.num;
    if (h.tag !== l.tag) this.horseTag.textContent = l.tag = h.tag;
    if (h.cls !== l.cls) {
      this.horseBar.className = `k-gauge horse${h.cls ? ' ' + h.cls : ''}`;
      l.cls = h.cls;
    }
  }

  update(me: SelfView, selected: number, lock: CastLockView, now = 0): void {
    const share = Math.max(0, Math.min(1, me.hp / Math.max(1, me.maxHp)));
    if (share < this.hpShare - 1e-6) {
      this.hpTrail = Math.max(this.hpTrail, this.hpShare);
      this.hpDropAt = now;
    }
    this.hpShare = share;
    this.hpTrail = trailStep(this.hpTrail, share, now - this.hpDropAt, Math.min(0.1, Math.max(0, now - this.lastUpdate) / 1000));
    this.lastUpdate = now;
    if (this.hpFlashUntil && now > this.hpFlashUntil) {
      this.hpFlashUntil = 0;
      this.hpBar.classList.remove('flash');
    }
    const v = this.shown;
    const pct = (x: number) => Math.round(1000 * x) / 10;
    const trailW = pct(this.hpTrail), hpW = pct(share), pwW = pct(me.pw / Math.max(1, me.maxPw));
    if (trailW !== v.trailW) this.hpTrailEl.style.width = `${(v.trailW = trailW)}%`;
    if (hpW !== v.hpW) this.hpFill.style.width = `${(v.hpW = hpW)}%`;
    if (pwW !== v.pwW) this.pwFill.style.width = `${(v.pwW = pwW)}%`;
    const hpT = `${me.hp} / ${me.maxHp}`, pwT = `${me.pw} / ${me.maxPw}`;
    if (hpT !== v.hp) this.hpText.textContent = v.hp = hpT;
    if (pwT !== v.pw) this.pwText.textContent = v.pw = pwT;

    // the ready flash: the slot of the skill whose lock just ended
    if (lock.locked) {
      if (!this.wasLocked) this.lockSkill = null;
      if (lock.skill) this.lockSkill = lock.skill;
      this.flashUntil = 0;
    } else if (this.wasLocked && this.lockSkill) {
      this.flashSlot = this.slots.findIndex((s) => s.sk?.id === this.lockSkill);
      this.flashUntil = now + READY_FLASH_MS;
    }
    this.wasLocked = lock.locked;
    const flashing = this.flashUntil > now ? this.flashSlot : -1;

    this.slots.forEach((s, i) => {
      const sv = slotView(s.sk, me, lock);
      let cls = s.sk ? 'k-slot' : 'k-slot empty';
      if (i === selected) cls += ' selected';
      if (sv.why && !sv.nopw) cls += ' blocked';
      if (sv.nopw) cls += ' nopw';
      if (sv.locked) cls += ' locked';
      // the 呼び水 primer: a glow on its own slot while it waits, and on the spells it will change (by element)
      const pm = primeMark(s.sk, me.primed);
      if (pm) cls += pm === 'primer' ? ' primer' : ` primed el-${pm}`;
      // ready only when the game would take the key: a lock cut by a stun or death (行動不能, 戦闘不能) does not flash
      if (i === flashing) {
        if (sv.why === null) cls += ' flash';
        else this.flashUntil = 0;
      }
      if (cls !== s.cls) s.e.className = s.cls = cls;
      if (s.cost && s.sk) {
        const ct = `${pwNeeded(s.sk, me.primed)}`;
        if (ct !== s.costText) s.cost.textContent = s.costText = ct;
      }
      const whyText = s.sk ? (sv.why ?? '') : '';
      if (whyText !== s.whyText) s.why.textContent = s.whyText = whyText;
      const title = sv.why ?? s.sk?.name ?? '';
      if (title !== s.title) kitTip(s.e, (s.title = title));
      const deg = Math.round(sv.sweep * 360);
      if (deg !== s.sweepDeg) s.sweep.style.setProperty('--sweep', `${(s.sweepDeg = deg)}deg`);
    });
    const selSk = this.slots[selected]?.sk;
    this.skillHelp.update(selected, selSk ? slotBlock(selSk, me) : null);
    const stealth = me.statuses.has('stealth');
    if (stealth !== this.stealthOn) this.stealthTag.classList.toggle('on', (this.stealthOn = stealth));
    const key = [...me.statuses].sort().join(',');
    if (key !== this.chipKey) {
      this.chipKey = key;
      this.chips.replaceChildren(
        ...[...me.statuses].sort().map((id) => {
          const c = iconEl('statuses', id, 64, statusLabel(id), `chip st-${id}`);
          kitTip(c, statusLabel(id));
          return c;
        }),
      );
    }
  }

  /** a floating number or word at a world point, projected by project(); `now` later than the frame's: it waits hidden.
   * reuse: a number still showing is updated in place (its text, place, class) and pops again */
  float(text: string, x: number, y: number, z: number, cls: string, now: number, reuse?: FloatHandle | null): FloatHandle {
    const f = reuse && this.floats.includes(reuse as Float) ? (reuse as Float) : null;
    if (f) {
      if (f.e.textContent !== text) f.e.textContent = text;
      const c = `float ${cls}`;
      if (f.e.className !== c) f.e.className = c;
      f.x = x;
      f.y = y;
      f.z = z;
      f.t0 = Math.max(f.t0, now - 120); // pops again, without restarting the rise from the bottom
      return f;
    }
    const e = el('div', `float ${cls}`, this.floatsEl, text);
    e.style.display = 'none'; // until frame() places it
    const n: Float = { e, x, y, z, t0: now };
    this.floats.push(n);
    if (this.floats.length > 40) this.floats.shift()!.e.remove();
    return n;
  }

  toast(text: string, now: number, ms = 1600): void {
    this.log?.add(now, 'system', text);
    this.toastEl.textContent = text;
    this.toastEl.classList.add('on');
    this.toastUntil = now + ms;
  }

  clearToast(): void {
    this.toastEl.classList.remove('on');
    this.toastUntil = 0;
  }

  center(text: string): void {
    this.centerEl.textContent = text;
    this.centerEl.classList.toggle('on', text !== '');
  }

  /**
   * bot: the actor is a bot (player.bot): its plate carries a "BOT" tag. prio (platePrio; >= 0): the plate joins
   * this frame's declutter: its place and mode are written by layoutPlates (call it once the frame's plates are in);
   * keep: the declutter never hides it (my target, a focus).
   */
  plate(id: number, name: string, team: number, hp: number, maxHp: number, sx: number, sy: number, visible: boolean, cls = '', bot = false, prio = -1, keep = false): void {
    let p = this.plates.get(id);
    if (p && (p.e.dataset.team !== String(team) || p.bot !== bot)) {
      this.removePlate(id);
      p = undefined;
    }
    if (!p) {
      p = buildPlate(this.platesEl, name, team, cls, bot);
      this.plates.set(id, p);
    }
    if (!visible || prio < 0) this.show(p, visible);
    if (!visible) return;
    if (p.name.textContent !== name) {
      p.name.textContent = name;
      p.nameW = textPx(name, 12);
    }
    p.fill.style.width = `${(100 * hp) / Math.max(1, maxHp)}%`;
    if (prio >= 0) {
      p.sx = sx;
      p.sy = sy;
      p.prio = prio;
      p.keep = keep;
      if (!p.laid) {
        p.laid = true;
        this.laid.push(p);
      }
      return;
    }
    p.e.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -100%)`;
  }

  private show(p: Plate, on: boolean): void {
    if (p.shown === on) return;
    p.shown = on;
    p.e.style.display = on ? 'block' : 'none';
  }

  /** writes a plate's mode classes when it changed */
  private applyMode(p: Plate, mode: PlateShow): void {
    if (p.mode === mode) return;
    p.mode = mode;
    p.e.classList.toggle('noname', mode === 'bar');
    p.e.classList.toggle('dot', mode === 'dot');
  }

  /**
   * The frame's declutter (feedback.ts declutterPlates) over the plates given a prio since the last call: by
   * priority, at most plate_full_max named, an overlapping plate nudged up, else a bar, else hidden. Writes their
   * place, mode and display; allocation-free.
   */
  layoutPlates(): number {
    const L = this.laid, sz = this.sz;
    let n = 0;
    for (let i = 0; i < L.length; i++) {
      const p = L[i];
      p.laid = false;
      if (p.gone) continue;
      plateSize(p.nameW, p.lines, 'full', p.focus, p.target, sz);
      p.w = sz[0];
      p.h = sz[1];
      plateSize(p.nameW, p.lines, 'bar', p.focus, p.target, sz);
      p.bw = sz[0];
      p.bh = sz[1];
      L[n++] = p;
    }
    L.length = n;
    const full = declutterPlates(L, n, this.plateScratch);
    for (let i = 0; i < n; i++) {
      const p = L[i];
      if (p.outMode === 'none') {
        this.show(p, false);
        continue;
      }
      this.show(p, true);
      this.applyMode(p, p.outMode);
      p.e.style.transform = `translate(${p.sx}px, ${p.outY}px) translate(-50%, -100%)`;
    }
    L.length = 0;
    return full;
  }

  /**
   * an enemy plate's hit feedback: focus (I hit it lately: a bigger bar with the white lost chunk at trail,
   * a share of max HP) and target (under my aim: the name stands out). Writes only what changed.
   */
  plateMark(id: number, focus: boolean, trail: number, target: boolean): void {
    const p = this.plates.get(id);
    if (!p) return;
    if (p.focus !== focus) {
      p.focus = focus;
      p.e.classList.toggle('focus', focus);
    }
    if (p.target !== target) {
      p.target = target;
      p.e.classList.toggle('target', target);
    }
    const w = focus ? Math.round(trail * 200) / 2 : 0;
    if (w !== p.trailW) {
      p.trailW = w;
      p.trail.style.width = `${w}%`;
    }
  }

  /** full (name and bar), bar (no name) or dot (far ally: a small team dot); writes only on a change */
  plateMode(id: number, mode: PlateShow): void {
    const p = this.plates.get(id);
    if (!p) return;
    // in this frame's declutter: the mode asked for (layoutPlates writes the one it gets)
    if (p.laid && (mode === 'full' || mode === 'bar')) p.want = mode;
    else this.applyMode(p, mode);
  }

  removePlate(id: number): void {
    const p = this.plates.get(id);
    if (!p) return;
    p.gone = true;
    p.e.remove();
    this.plates.delete(id);
  }

  /** moves the floating texts; project maps a world point to screen pixels (null = behind) */
  frame(now: number, project: (x: number, y: number, z: number) => [number, number] | null): void {
    for (let i = this.floats.length - 1; i >= 0; i--) {
      const f = this.floats[i];
      const age = (now - f.t0) / 1000;
      if (age > 1.1) {
        f.e.remove();
        this.floats.splice(i, 1);
        continue;
      }
      const s = age < 0 ? null : project(f.x, f.y + 2.9 + age * 1.2, f.z);
      if (!s) {
        f.e.style.display = 'none';
        continue;
      }
      f.e.style.display = 'block';
      f.e.style.transform = `translate(${s[0]}px, ${s[1]}px) translate(-50%, -50%) scale(${1 + Math.max(0, 0.25 - age) * 2})`;
      f.e.style.opacity = String(Math.min(1, 1.6 - age * 1.4));
    }
    if (this.toastUntil && now > this.toastUntil) {
      this.toastEl.classList.remove('on');
      this.toastUntil = 0;
    }
  }
}
