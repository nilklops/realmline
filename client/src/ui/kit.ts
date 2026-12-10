// The UI kit (spec "Kit"): one set of DOM builders shared by the match and the town, styled by kit.css —
// 9-slice voxel frames (frame image urls injected as CSS variables, since vite's base is relative), buttons
// with key labels, gauges, team flags and the HUD scale step. Every builder writes text with textContent only.
import { teamFlagSVG } from '../hud/war';

/** create `<tag class=cls>` with optional text, appended to `parent` when given */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

/** a framed panel (`.k-panel cls`) with an optional title bar; content goes in `body` */
export function panel(parent: HTMLElement, cls: string, title?: string): { root: HTMLElement; body: HTMLElement } {
  const root = el('div', cls ? `k-panel ${cls}` : 'k-panel', parent);
  if (title !== undefined) el('div', 'k-title', root, title);
  const body = el('div', 'k-body', root);
  return { root, body };
}

/** a key cap (`.k-key`) such as "B" or "1" */
export function keyLabel(parent: HTMLElement, key: string): HTMLElement {
  return el('span', 'k-key', parent, key);
}

/** a kit button (`.k-btn.k-<kind>`) with its label and an optional key cap */
export function kitButton(parent: HTMLElement, label: string, kind: 'primary' | 'ghost' = 'primary', key?: string): HTMLButtonElement {
  const b = el('button', `k-btn k-${kind}`, parent);
  b.type = 'button';
  el('span', 'k-lbl', b, label);
  if (key !== undefined) keyLabel(b, key);
  return b;
}

/**
 * the touch close button (`.k-x`, ✕, ≥ 44 px): shown only on <html data-input="touch"> (kit.css), where there is
 * no Esc; it runs the same close path as Esc / the panel's own close button
 */
export function closeX(parent: HTMLElement, onClose: () => void): HTMLButtonElement {
  const b = el('button', 'k-x', parent, '✕');
  b.type = 'button';
  b.setAttribute('aria-label', '閉じる');
  b.addEventListener('click', (ev) => {
    (ev as Event).stopPropagation?.();
    onClose();
  });
  return b;
}

/** a gauge bar (`.k-gauge.cls`): label, track with a trail (recent loss), the fill and the number */
export function gauge(parent: HTMLElement, cls: string, label: string): { root: HTMLElement; fill: HTMLElement; trail: HTMLElement; num: HTMLElement } {
  const root = el('div', `k-gauge ${cls}`, parent);
  el('span', 'k-lbl', root, label);
  const trk = el('div', 'k-trk', root);
  const trail = el('div', 'k-trail', trk);
  const fill = el('div', 'k-fill', trk);
  const num = el('span', 'k-num', trk);
  return { root, fill, trail, num };
}

/** frame image stems under ui/frames/ per kit part (`--frame-<part>`); pressed buttons and the open tab have their own */
export const FRAMES = {
  panel: 'panel', slot: 'slot', button: 'button', 'button-pressed': 'button_pressed',
  tab: 'tab', 'tab-on': 'tab_on', tooltip: 'tooltip',
} as const;

/** a team flag as a CSS image value: the flag SVG with its namespace (a data-URL SVG needs it to render) */
function flagUrl(team: number): string {
  const svg = teamFlagSVG(team, 22).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/**
 * set the kit's image variables (`--frame-<part>`, `--flag-0/1`) once at boot, on :root's style. The frame urls
 * are made absolute against the page (`page`, document.baseURI): a relative url() in a variable resolves against
 * the stylesheet that uses it, which in a build is assets/index-*.css (assets/ui/frames/… would 404).
 */
export function installKit(style: Pick<CSSStyleDeclaration, 'setProperty'>, base: string = import.meta.env.BASE_URL, page: string | undefined = globalThis.document?.baseURI): void {
  for (const [name, stem] of Object.entries(FRAMES)) {
    const rel = `${base}ui/frames/${stem}.webp`;
    style.setProperty(`--frame-${name}`, `url("${page ? new URL(rel, page).href : rel}")`);
  }
  for (const k of [0, 1]) style.setProperty(`--flag-${k}`, flagUrl(k));
}

/** a team flag (`.tflag.team<k>`), drawn by CSS from `--flag-<k>` — no markup injected next to names */
export function flagEl(parent: HTMLElement, team: number): HTMLElement {
  return el('span', `tflag team${team}`, parent);
}

/** the HUD scale for a window: min(w/1280, h/720) floored to a 0.25 step, within [0.75, 3] */
export function uiScale(w: number, h: number): number {
  const s = Math.floor(Math.min(w / 1280, h / 720) * 4) / 4;
  return Math.max(0.75, Math.min(3, s));
}
