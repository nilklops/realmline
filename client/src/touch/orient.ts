// Landscape only on phones (spec "Phone layout"): a touch screen held upright gets a full-page hint
// 「横向きにしてください」 (on iOS, which cannot lock the orientation or go fullscreen from a page, also the advice
// to add the game to the home screen); on Android a tap (town or war) asks for fullscreen and a landscape
// lock whenever the page is not fullscreen, where the browser allows it — every refusal is ignored (the hint still covers portrait).
import { el } from '../ui/kit';

export const LANDSCAPE_TEXT = '横向きにしてください';
export const HOME_SCREEN_TEXT = 'Safari の共有ボタンから「ホーム画面に追加」すると、アドレスバーのない全画面で遊べます';

/** a touch screen taller than wide: the game asks to be turned (a PC window never is) */
export function needsLandscapeHint(w: number, h: number, touch: boolean): boolean {
  return touch && h > w;
}

/** iPhone / iPod / iPad; an iPad's Safari says Macintosh but has touch points */
export function isIOS(ua: string, maxTouchPoints = 0): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}

export function isAndroid(ua: string): boolean {
  return /Android/i.test(ua);
}

/** the full-page portrait hint (`.orient-hint`, shown with `.on`; kit.css) */
export class OrientHint {
  readonly root: HTMLElement;
  private shown = false;

  constructor(parent: HTMLElement, env: { ios: boolean; standalone: boolean }) {
    this.root = el('div', 'orient-hint', parent);
    const box = el('div', 'k-panel oh-box', this.root);
    el('div', 'oh-icon', box, '⟳');
    el('div', 'oh-text', box, LANDSCAPE_TEXT);
    if (env.ios && !env.standalone) el('div', 'oh-sub', box, HOME_SCREEN_TEXT);
  }

  /** shows or hides the hint for a w×h page (writes on a change only) */
  update(w: number, h: number, touch: boolean): void {
    const on = needsLandscapeHint(w, h, touch);
    if (on === this.shown) return;
    this.shown = on;
    this.root.classList.toggle('on', on);
  }
}

/** the page's fullscreen target and screen.orientation, as far as this needs them */
type FullscreenTarget = { requestFullscreen?: (opts?: { navigationUI?: 'hide' }) => Promise<void> | void };
type OrientationLock = { lock?: (o: string) => Promise<void> | void };

/** fullscreen, then the landscape lock (Chrome locks only in fullscreen); any refusal or missing API is ignored */
export async function enterLandscape(target: FullscreenTarget, orientation: OrientationLock | undefined): Promise<void> {
  try {
    await target.requestFullscreen?.({ navigationUI: 'hide' });
  } catch {
    /* not allowed here: the portrait hint still covers it */
  }
  try {
    await orientation?.lock?.('landscape');
  } catch {
    /* not supported (iOS, desktop) or not fullscreen */
  }
}

type Listen = {
  addEventListener(t: string, f: (e: { pointerType?: string }) => void, o?: AddEventListenerOptions): void;
  removeEventListener(t: string, f: (e: { pointerType?: string }) => void, o?: EventListenerOptions): void;
};

/**
 * Android: the end of any touch on `on` while the page is not fullscreen enters fullscreen + landscape, so the
 * town and the war both go fullscreen on the first tap, and a tap brings it back after the player left it (back
 * gesture) or the browser dropped it. Returns a function that stops it. pointerup, not pointerdown: a touch's
 * pointerdown is no user activation, its pointerup is (fullscreen needs one).
 */
export function landscapeOnTouch(on: Listen, isFullscreen: () => boolean, target: FullscreenTarget, orientation: OrientationLock | undefined): () => void {
  const f = (e: { pointerType?: string }) => {
    if (e.pointerType !== 'touch' || isFullscreen()) return;
    void enterLandscape(target, orientation);
  };
  on.addEventListener('pointerup', f, { capture: true });
  return () => on.removeEventListener('pointerup', f, { capture: true });
}

/**
 * the page's portrait hint: mounted on body, updated on resize / rotation and on the first touch (an auto
 * setting turns touch on then); touch() says whether the page is in touch mode now
 */
export function installOrientHint(doc: Document, win: Window, touch: () => boolean): OrientHint {
  const nav = win.navigator as Navigator & { standalone?: boolean };
  const standalone = nav.standalone === true || (typeof win.matchMedia === 'function' && win.matchMedia('(display-mode: standalone)').matches);
  const hint = new OrientHint(doc.body, { ios: isIOS(nav.userAgent, nav.maxTouchPoints), standalone });
  const update = () => hint.update(win.innerWidth, win.innerHeight, touch());
  win.addEventListener('resize', update);
  win.addEventListener('orientationchange', update);
  win.addEventListener('pointerdown', () => setTimeout(update, 0), { passive: true });
  update();
  return hint;
}
