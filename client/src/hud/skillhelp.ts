// M15: which skill is selected and what it does, in battle (spec 2026-12-06-skill-readability-m15-design.md).
//   - the selected skill's key and name in a label above the bars, with a pop and its one-liner that fades out
//     (the reason it cannot be used now beside the name);
//   - every slot's name under it (PC; CSS hides them in the phone's 2×4 grid);
//   - the compact skill card over a slot on mouse hover (PC), on a long press (touch), and on a tap of the label
//     (touch and PC: the selected skill's card, without casting).
// CombatHud owns one; it calls setSlots on every loadout (summon skills too) and update every frame. DOM writes
// happen only when a shown value changed.
import type { SkillDef } from '../master';
import { skillDesc } from '../skillinfo';
import { HOLD_MS, skillCard } from '../ui/skillcard';
import { el } from '../ui/kit';
import { kitTip } from '../ui/tip';

export interface HelpSlot { e: HTMLElement; sk: SkillDef | undefined }

/** a touch screen (html data-input="touch"): no hover cards */
const isTouch = (e: HTMLElement): boolean => e.ownerDocument?.documentElement?.dataset?.input === 'touch';

export class SkillHelp {
  /** the label above the bars (.mh-skname) */
  readonly label: HTMLElement;
  private readonly keyEl: HTMLElement;
  private readonly nameEl: HTMLElement;
  private readonly whyEl: HTMLElement;
  private readonly descEl: HTMLElement;
  /** the floating card (.sk-float) in the HUD root */
  readonly float: HTMLElement;
  private slots: HelpSlot[] = [];
  /** what the label shows: slot index and skill id ('' = none), and the reason text */
  private shownKey = '';
  private shownWhy = '';
  /** the card on screen: its slot (-1 = the label's) and why it is up */
  card: { slot: number; by: 'hover' | 'hold' | 'tap' } | null = null;
  private selected = -1;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;

  /** the label is appended to col (the bar's column, above the vitals); the card goes in root */
  constructor(private readonly root: HTMLElement, col: HTMLElement, private readonly slotsPanel: () => HTMLElement) {
    this.label = el('div', 'mh-skname', col);
    const top = el('div', 'skn-top', this.label);
    this.keyEl = el('span', 'skn-key', top);
    this.nameEl = el('span', 'skn-nm', top);
    this.whyEl = el('span', 'skn-why', top);
    this.descEl = el('div', 'skn-desc', this.label);
    kitTip(this.label, '押すと技の説明');
    // a tap or click on the label: the selected skill's card (no cast; the HUD under it never sees the press)
    this.label.addEventListener('pointerdown', (ev) => {
      (ev as Event).stopPropagation?.();
      (ev as Event).preventDefault?.();
      if (this.card?.by === 'tap') this.hide();
      else this.show(this.selected, 'tap');
    });
    this.label.addEventListener('mousedown', (ev) => (ev as Event).stopPropagation?.());
    this.float = el('div', 'sk-float', root);
    const doc = root.ownerDocument as Document | undefined;
    // a lifted finger ends a long-press card a moment later; a touch anywhere else closes a tapped one
    doc?.addEventListener?.('pointerup', () => this.endHold());
    doc?.addEventListener?.('pointercancel', () => this.endHold());
  }

  /** the slots of a new loadout: names under them, hover and long-press cards. Closes any card. */
  setSlots(slots: HelpSlot[]): void {
    this.hide();
    this.slots = slots;
    this.shownKey = '';
    slots.forEach(({ e, sk }, i) => {
      if (!sk) return;
      el('span', 'snm', e, sk.name);
      e.addEventListener('mouseenter', () => {
        if (!isTouch(e)) this.show(i, 'hover');
      });
      e.addEventListener('mouseleave', () => {
        if (this.card?.by === 'hover') this.hide();
      });
      e.addEventListener('pointerdown', (ev) => {
        if ((ev as PointerEvent).pointerType === 'mouse') return;
        this.clearHold();
        this.holdTimer = setTimeout(() => {
          this.holdTimer = null;
          this.show(i, 'hold');
        }, HOLD_MS);
      });
      e.addEventListener('contextmenu', (ev) => (ev as Event).preventDefault?.());
    });
  }

  /** per frame: the selected slot and the reason it cannot be used now (null = usable) */
  update(selected: number, why: string | null): void {
    const sk = this.slots[selected]?.sk;
    const key = sk ? `${selected}:${sk.id}` : '';
    if (key !== this.shownKey) {
      this.shownKey = key;
      this.selected = selected;
      if (this.card && this.card.by !== 'hover') this.hide();
      this.keyEl.textContent = sk ? String(selected + 1) : '';
      this.nameEl.textContent = sk ? sk.name : '';
      this.descEl.textContent = sk ? skillDesc(sk.id) : '';
      this.label.style.display = sk ? '' : 'none';
      // restart the pop and the one-liner's fade
      this.label.classList.remove('pop');
      void (this.label as HTMLElement).offsetWidth;
      if (sk) this.label.classList.add('pop');
    }
    const w = sk ? (why ?? '') : '';
    if (w !== this.shownWhy) this.whyEl.textContent = this.shownWhy = w;
  }

  /** shows the compact card of slot i (-1 or the selected: anchored on the label when by = 'tap') */
  show(i: number, by: 'hover' | 'hold' | 'tap'): void {
    const sk = this.slots[i]?.sk;
    if (!sk) return;
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    this.card = { slot: i, by };
    this.float.replaceChildren(skillCard(sk, { compact: true, key: String(i + 1) }));
    this.float.classList.add('on');
    this.place(by === 'tap' ? this.label : this.slots[i].e);
  }

  hide(): void {
    this.clearHold();
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    this.card = null;
    this.float.classList.remove('on');
    this.float.replaceChildren();
  }

  private clearHold(): void {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  /** a finger lifted: a long-press card stays a little so it can be read, then goes */
  private endHold(): void {
    this.clearHold();
    if (this.card?.by !== 'hold') return;
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(), 2500);
  }

  /** above the slot bar (or the label), centred on the anchor, kept inside the HUD */
  private place(anchor: HTMLElement): void {
    const r = this.root.getBoundingClientRect?.();
    const a = anchor.getBoundingClientRect?.();
    if (!r || !a) return;
    const top = anchor === this.label ? a.top : Math.min(a.top, this.slotsPanel().getBoundingClientRect?.().top ?? a.top);
    const w = this.float.offsetWidth || 280;
    const left = Math.max(6, Math.min(r.width - w - 6, a.left + a.width / 2 - w / 2 - r.left));
    this.float.style.left = `${Math.round(left)}px`;
    this.float.style.bottom = `${Math.round(r.bottom - top + 8)}px`;
    this.float.style.top = 'auto';
  }
}
