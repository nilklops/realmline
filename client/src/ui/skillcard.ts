// M15 skill card: a skill's name, its one-line description and the numbers that matter (Pw, power, where it
// hits, the statuses it applies with their durations), all from skillinfo.ts. The battle HUD shows the compact
// card (hover on a PC, long-press on a phone); the sortie prep picker and the armory show the full one, which
// adds the time to come out and the damage by target kind. Text only (textContent), never HTML.
import type { SkillDef } from '../master';
import { skillDesc, skillFacts } from '../skillinfo';
import { el } from './kit';
import './skillcard.css';

export interface CardOpts {
  /** the battle HUD's card: no 出るまで / target line (the note stays) */
  compact?: boolean;
  /** the key cap before the name (1–8) */
  key?: string;
  /** extra class names */
  cls?: string;
}

/** a skill card element (`.sk-card`) */
export function skillCard(sk: SkillDef, opts: CardOpts = {}): HTMLElement {
  const f = skillFacts(sk);
  const card = el('div', `sk-card${opts.compact ? ' compact' : ''}${opts.cls ? ' ' + opts.cls : ''}`);
  card.dataset.skill = sk.id;
  const head = el('div', 'sk-head', card);
  if (opts.key) el('span', 'sk-key', head, opts.key);
  el('span', 'sk-nm', head, sk.name);
  el('span', 'sk-kind', head, f.kind);
  const desc = skillDesc(sk.id);
  if (desc) el('div', 'sk-desc', card, desc);
  const nums = el('div', 'sk-nums', card);
  const num = (k: string, v: string, cls: string) => {
    const s = el('span', `sk-n ${cls}`, nums);
    el('b', '', s, k);
    s.append(v);
  };
  num('Pw', f.pw, 'pw');
  num('威力', f.power, 'pow');
  if (!opts.compact) num('', f.startup, 'su');
  const area = el('div', 'sk-row sk-area', card);
  el('b', '', area, '範囲');
  area.append(f.area);
  for (const s of f.statuses) {
    const r = el('div', `sk-row sk-st st-${s.id}`, card);
    el('span', 'sk-stn', r, s.label);
    if (s.text) el('span', 'sk-stv', r, s.text);
    if (s.hint) el('span', 'sk-sth', r, s.hint);
  }
  if (f.needs) el('div', 'sk-row sk-need', card, f.needs);
  if (f.note) el('div', 'sk-row sk-note', card, f.note);
  if (!opts.compact && f.targets) {
    const t = el('div', 'sk-row sk-tg', card);
    el('b', '', t, '相手別');
    t.append(f.targets);
  }
  return card;
}

/** a long press on a touch screen (ms) shows a card */
export const HOLD_MS = 420;
/** a pointer that moves farther than this (CSS px) is not a long press */
const HOLD_SLOP = 12;

/** when the last long press showed a card (any target): a sheet may scroll under the finger meanwhile, so the click
 * after the lift can land on another row; every cardHover swallows clicks this soon after it */
let lastHold = -Infinity;
const SWALLOW_MS = 900;
const nowMs = (): number => globalThis.performance?.now() ?? Date.now();

interface HoldPtr { pointerId: number; pointerType?: string; clientX: number; clientY: number }

/**
 * show on a mouse hover, or on a touch long press (HOLD_MS still); hide when the mouse leaves or the finger lifts.
 * `swallow()` is true once right after a long press: the click that follows the lift must not act.
 */
export function cardHover(target: HTMLElement, show: () => void, hide: () => void): { swallow(): boolean } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let at: [number, number] | null = null;
  let held = false;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    at = null;
  };
  target.addEventListener('mouseenter', () => show());
  target.addEventListener('mouseleave', () => hide());
  target.addEventListener('pointerdown', (ev) => {
    const e = ev as unknown as HoldPtr;
    if (e.pointerType === 'mouse') return;
    clear();
    held = false;
    at = [e.clientX, e.clientY];
    timer = setTimeout(() => {
      timer = null;
      held = true;
      lastHold = nowMs();
      show();
    }, HOLD_MS);
  });
  target.addEventListener('pointermove', (ev) => {
    const e = ev as unknown as HoldPtr;
    if (at && Math.hypot(e.clientX - at[0], e.clientY - at[1]) > HOLD_SLOP) clear();
  });
  const up = () => {
    clear();
    if (held) hide();
  };
  target.addEventListener('pointerup', up);
  target.addEventListener('pointercancel', up);
  // the long press must not open the browser's context menu (Android) over the card
  target.addEventListener('contextmenu', (ev) => (ev as Event).preventDefault?.());
  return {
    swallow: () => {
      const h = held || nowMs() - lastHold < SWALLOW_MS;
      held = false;
      return h;
    },
  };
}
