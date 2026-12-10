// The game's own hover tooltip, in place of the browser's title= box. An element carries its text in data-tip
// (kitTip); one delegated listener on the document shows a small dark gold-edged box (.k-tip.k-hover) near the
// pointer after a short rest and hides it on leave, press, key or scroll. As a safety net a title= that some
// code still sets is moved into data-tip the moment the pointer reaches it, before the browser would show its own.
// A touch screen has no hover: a finger held still on such an element (TIP_LONG_PRESS_MS) shows the box above the
// finger instead, kept a moment after it lifts, and that lift is not a tap (its click is swallowed). The war's touch
// HUD is left out: holding there already means something (a cast, the F/G item switch).
import { el } from './kit';

/** the rest before the tooltip shows (ms) */
export const TIP_DELAY_MS = 350;
/** a finger held this long (ms) on an element with a tooltip shows it */
export const TIP_LONG_PRESS_MS = 500;
/** a long-press tooltip stays this long (ms) after the finger lifts */
export const TIP_TOUCH_KEEP_MS = 2500;
/** a finger that moves this far (CSS px) is scrolling or dragging, not asking for the tooltip */
const TIP_TOUCH_SLOP = 10;
/** where a hold already does something: no long-press tooltip there */
const HOLD_OWNERS = '.touch-hud';

/**
 * gives `e` a kit tooltip (empty text: none). `label`: the tooltip is the element's only name (an icon, a mark),
 * so it is also set as aria-label for screen readers.
 */
export function kitTip(e: HTMLElement, text: string, label = false): void {
  if (text) e.dataset.tip = text;
  else delete e.dataset.tip;
  if (label && text) e.setAttribute('aria-label', text);
}

interface TipNode {
  dataset: Record<string, string | undefined>;
  parentElement: TipNode | null;
  isConnected?: boolean;
  getAttribute?(k: string): string | null;
  removeAttribute?(k: string): void;
  setAttribute?(k: string, v: string): void;
  title?: string;
}

/** the element under `t` (itself or an ancestor) that has a tooltip, moving a stray title= into data-tip */
export function tipTarget(t: unknown): HTMLElement | null {
  for (let n = t as TipNode | null; n; n = n.parentElement) {
    if (!n.dataset) continue;
    const title = n.getAttribute?.('title') ?? n.title;
    if (title) {
      if (!n.dataset.tip) n.dataset.tip = title;
      if (!n.getAttribute?.('aria-label')) n.setAttribute?.('aria-label', title);
      n.removeAttribute?.('title');
      n.title = '';
    }
    if (n.dataset.tip) return n as unknown as HTMLElement;
  }
  return null;
}

const installed = new WeakSet<object>();

/** installs the one delegated tooltip listener on `doc` (once per document); returns the tooltip box */
export function installTips(doc: Document, delay = TIP_DELAY_MS): void {
  if (installed.has(doc)) return;
  installed.add(doc);
  let box: HTMLElement | null = null;
  let cur: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let px = 0, py = 0;
  /** the tooltip shows for a finger: above the touch point, not under the hand */
  let byTouch = false;
  let pressT: ReturnType<typeof setTimeout> | undefined;
  let press: { x: number; y: number } | null = null;
  let swallowClick = false;
  const hide = () => {
    clearTimeout(timer);
    timer = undefined;
    cur = null;
    if (box) box.style.display = 'none';
  };
  const place = () => {
    if (!box) return;
    const vw = doc.defaultView?.innerWidth ?? 1280, vh = doc.defaultView?.innerHeight ?? 720;
    const w = box.offsetWidth || 0, h = box.offsetHeight || 0;
    let x = px + 14, y = py + 20;
    if (byTouch) {
      x = Math.min(Math.max(4, px - w / 2), vw - w - 4);
      y = py - h - 28;
      if (y < 4) y = Math.min(py + 36, vh - h - 4);
    }
    if (x + w > vw - 4) x = Math.max(4, px - w - 8);
    if (y + h > vh - 4) y = Math.max(4, py - h - 10);
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
  };
  const show = () => {
    timer = undefined;
    if (!cur || cur.isConnected === false) return hide();
    const text = cur.dataset.tip;
    if (!text) return hide();
    if (!box || !box.isConnected) {
      box = el('div', 'k-tip k-hover', doc.body);
      box.setAttribute('role', 'tooltip');
    }
    box.textContent = text;
    box.style.display = '';
    place();
  };
  // touch: a long press shows the tooltip (after the capture pointerdown below has hidden any other)
  const endPress = () => {
    clearTimeout(pressT);
    pressT = undefined;
    press = null;
  };
  doc.addEventListener('pointerdown', (ev) => {
    const e = ev as PointerEvent;
    endPress();
    if (e.pointerType !== 'touch') return;
    const t = tipTarget(e.target);
    if (!t || (t as { closest?: (s: string) => unknown }).closest?.(HOLD_OWNERS)) return;
    press = { x: e.clientX ?? 0, y: e.clientY ?? 0 };
    pressT = setTimeout(() => {
      pressT = undefined;
      cur = t;
      byTouch = true;
      px = press?.x ?? 0;
      py = press?.y ?? 0;
      swallowClick = true;
      show();
    }, TIP_LONG_PRESS_MS);
  }, { passive: true });
  const lift = () => {
    endPress();
    if (!byTouch || !cur) return;
    clearTimeout(timer);
    timer = setTimeout(hide, TIP_TOUCH_KEEP_MS);
    // the click this lift makes comes right after it; a later tap is a tap again
    setTimeout(() => (swallowClick = false), 400);
  };
  doc.addEventListener('pointerup', lift, { passive: true });
  doc.addEventListener('pointercancel', lift, { passive: true });
  doc.addEventListener('click', (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, { capture: true });
  // the long press must not also open the browser's own menu
  doc.addEventListener('contextmenu', (e) => {
    if (press || swallowClick) e.preventDefault();
  });
  doc.addEventListener('pointerover', (ev) => {
    const e = ev as PointerEvent;
    if (e.pointerType === 'touch') return; // no hover on a touch screen: a tap is a press
    const t = tipTarget(e.target);
    if (t === cur) return;
    hide();
    if (!t) return;
    cur = t;
    byTouch = false;
    px = e.clientX ?? 0;
    py = e.clientY ?? 0;
    timer = setTimeout(show, delay);
  }, { passive: true });
  doc.addEventListener('pointermove', (ev) => {
    const e = ev as PointerEvent;
    if (press && Math.hypot((e.clientX ?? 0) - press.x, (e.clientY ?? 0) - press.y) > TIP_TOUCH_SLOP) endPress();
    if (e.pointerType === 'touch') return; // the tooltip stays where the finger asked for it
    px = e.clientX ?? px;
    py = e.clientY ?? py;
    if (cur && cur.isConnected === false) hide();
    else if (box && box.style.display !== 'none') place();
  }, { passive: true });
  doc.addEventListener('pointerout', (ev) => {
    const e = ev as PointerEvent;
    if (!cur || e.pointerType === 'touch') return; // a lifted finger leaves the element: the long-press tip stays
    // still inside the same element (moving onto one of its children)
    const to = (e.relatedTarget ?? null) as TipNode | null;
    for (let n = to; n; n = n.parentElement) if ((n as unknown) === cur) return;
    hide();
  }, { passive: true });
  for (const t of ['pointerdown', 'keydown', 'wheel'] as const) doc.addEventListener(t, hide, { passive: true, capture: true });
  doc.addEventListener('scroll', hide, { passive: true, capture: true });
}
