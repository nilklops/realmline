// The sprint stamina bar (sim/sprint.go): a slim strip along the top edge of the vitals panel that shows only while the stamina is
// not full (it fades out a moment after it refills), amber while it can sprint, dim red while winded (ran out:
// no sprint until it is back to tuning sprint.restart_min, the strip marks that point). It overlays the vitals
// panel instead of taking a row, so the bars and slots never jump when it appears.
import { el } from '../ui/kit';

/** how long a refilled bar stays before it fades (ms) */
export const STAMINA_LINGER_MS = 600;

export interface StaminaView {
  /** 0..1 left */
  share: number;
  winded: boolean;
}

/** the stamina left as a share, from the body's StaminaUsed (0 = full) and tuning sprint.stamina_max */
export function staminaShare(used: number, max: number): number {
  return max > 0 ? Math.max(0, Math.min(1, 1 - used / max)) : 1;
}

/** whether the bar shows: not full, or full for less than STAMINA_LINGER_MS */
export function staminaVisible(share: number, fullSince: number, now: number): boolean {
  return share < 0.999 || now - fullSince < STAMINA_LINGER_MS;
}

export class StaminaBar {
  readonly root: HTMLElement;
  private readonly fill: HTMLElement;
  private readonly mark: HTMLElement;
  private last = { w: -1, on: false, winded: false };
  /** when the bar last became full (-Infinity: never drawn down) */
  private fullSince = -Infinity;

  constructor(parent: HTMLElement, restartShare: number) {
    this.root = el('div', 'k-stam', parent);
    const trk = el('div', 'k-stam-trk', this.root);
    this.fill = el('div', 'k-stam-fill', trk);
    this.mark = el('div', 'k-stam-mark', trk);
    this.mark.style.left = `${Math.round(restartShare * 1000) / 10}%`;
  }

  update(v: StaminaView, now: number): void {
    const l = this.last;
    if (v.share < 0.999) this.fullSince = now;
    const on = staminaVisible(v.share, this.fullSince, now);
    if (on !== l.on) this.root.classList.toggle('on', (l.on = on));
    const w = Math.round(v.share * 1000) / 10;
    if (w !== l.w) this.fill.style.width = `${(l.w = w)}%`;
    if (v.winded !== l.winded) this.root.classList.toggle('winded', (l.winded = v.winded));
  }
}
