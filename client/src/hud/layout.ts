// The match HUD's six anchored regions (spec "Layout"): top left/centre/right and bottom left/centre/right.
// Each region is a flex column pinned to its corner or edge and scaled by --ui-scale around that corner,
// so other window sizes and aspects keep every part in place (no letterbox) and the centre stays clear.
import { el, uiScale } from '../ui/kit';

export interface HudRegions { tl: HTMLElement; tc: HTMLElement; tr: HTMLElement; bl: HTMLElement; bc: HTMLElement; br: HTMLElement }

const KEYS = ['tl', 'tc', 'tr', 'bl', 'bc', 'br'] as const;

/** the six `.hud-region.r-<k>` elements, appended to root (CSS in kit.css "match HUD") */
export function hudRegions(root: HTMLElement): HudRegions {
  const out = {} as HudRegions;
  for (const k of KEYS) out[k] = el('div', `hud-region r-${k}`, root);
  return out;
}

const applied = new WeakMap<HTMLElement, number>();

/**
 * The HUD scale on a touch screen: phones are far smaller than the 1280×720 the PC layout is drawn for,
 * and the PC floor of 0.75 would cover a 844×390 screen; text stays readable down to 0.6. Steps of 0.05.
 */
export function touchUiScale(w: number, h: number): number {
  const s = Math.floor(Math.min(w / 1200, h / 560) * 20) / 20;
  return Math.max(0.6, Math.min(1.25, s));
}

/** set --ui-scale on root for a w×h window (only when the step changed); touch: the touch HUD's scale */
export function applyUiScale(root: HTMLElement, w: number, h: number, touch = false): void {
  const s = touch ? touchUiScale(w, h) : uiScale(w, h);
  if (applied.get(root) === s) return;
  applied.set(root, s);
  root.style.setProperty('--ui-scale', String(s));
}
