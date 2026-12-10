// The rooms page's own screens: the title, the main
// menu and the loading screen, plus the pieces they share — the typeset logo and the art backdrop with its slight
// parallax. Pure DOM builders (textContent only); main.ts decides which one shows (view.ts screenFor).
import { styleLabel } from '../master';
import { tutorialCard } from '../tutorial/flag';
import { el } from '../ui/kit';
import { ART, artFor, loadingArt } from './art';
import { type ModeInfo, warOptions } from './view';
import { pressWord } from '../touch/mode';

/** the game's name, typeset in the self-hosted logo font (rooms.css @font-face RwLogo: Cinzel) */
export const GAME_NAME = 'Realmline';
/** its reading under the name (@font-face RwLogoKana: Shippori Mincho B1) */
export const GAME_KANA = 'レルムライン';

/** the emblem art (when picked) behind the typeset name */
export function logo(parent: HTMLElement): HTMLElement {
  const l = el('div', 'rm-logo', parent);
  if (ART.emblem) {
    const img = el('img', 'rm-logo-emblem', l);
    img.src = ART.emblem;
    img.alt = '';
  } else el('div', 'rm-logo-crest', l);
  const words = el('div', 'rm-logo-words', l);
  el('div', 'rm-logo-text', words, GAME_NAME);
  el('div', 'rm-logo-kana', words, GAME_KANA);
  return l;
}

const reducedMotion = (): boolean => {
  const mm = (globalThis as { matchMedia?: (q: string) => { matches: boolean } }).matchMedia;
  try {
    return typeof mm === 'function' && mm('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

/** the backdrops' parallax: at most this many px each way */
export const PARALLAX_PX = 12;
/** the backdrops that move, per document (dropped once off the page) */
const parallaxDocs = new WeakMap<object, Set<HTMLElement>>();

/**
 * one pointer listener per document moves every backdrop through two CSS variables on <html>; with no backdrop on
 * the page (a war runs) it writes nothing, so the match's HUD is never restyled by the mouse
 */
function installParallax(doc: Document, b: HTMLElement): void {
  const known = parallaxDocs.get(doc);
  if (known) {
    known.add(b);
    return;
  }
  const live = new Set<HTMLElement>([b]);
  parallaxDocs.set(doc, live);
  doc.addEventListener('pointermove', (e) => {
    for (const x of live) if (!x.isConnected) live.delete(x);
    if (!live.size) return;
    const w = (globalThis as { innerWidth?: number }).innerWidth || 1;
    const h = (globalThis as { innerHeight?: number }).innerHeight || 1;
    const fx = Math.max(-1, Math.min(1, (e.clientX / w - 0.5) * 2));
    const fy = Math.max(-1, Math.min(1, (e.clientY / h - 0.5) * 2));
    const s = doc.documentElement.style;
    s.setProperty('--rm-px', `${(-fx * PARALLAX_PX).toFixed(1)}px`);
    s.setProperty('--rm-py', `${(-fy * PARALLAX_PX * 0.6).toFixed(1)}px`);
  });
}

/** the placeholder art: a dusk sky over layered hills (CSS only, shown at once and under a loading picture) */
export const BACKDROP_GRADIENT = [
  'radial-gradient(ellipse 55% 35% at 62% 58%, rgba(255, 196, 120, 0.55), rgba(255, 160, 90, 0) 70%)',
  'linear-gradient(176deg, rgba(0, 0, 0, 0) 62%, #2c3a26 62.2%, #1d2818 74%, rgba(0, 0, 0, 0) 74.2%)',
  'linear-gradient(183deg, rgba(0, 0, 0, 0) 68%, #34452b 68.2%, #202d1b 100%)',
  'linear-gradient(180deg, #2a3550 0%, #6b5a6e 38%, #d29a6a 60%, #3a3226 61%, #141820 100%)',
].join(', ');

/**
 * a full-screen background layer (`.rm-bd`, behind the screen's panels): the picture when there is one, over the
 * gradient (so the screen is never black while it loads); 'dim' darkens and blurs it for the panels on top
 */
export function backdrop(parent: HTMLElement, src: string | null, mode: 'sharp' | 'dim'): HTMLElement {
  const b = el('div', `rm-bd ${mode}`, parent);
  b.style.backgroundImage = src ? `url("${src}"), ${BACKDROP_GRADIENT}` : BACKDROP_GRADIENT;
  if (!reducedMotion()) {
    b.classList.add('px');
    installParallax(parent.ownerDocument, b);
  }
  return b;
}

/**
 * the title: the key art, the logo, 「クリックではじめる」 (「タップではじめる」 on touch) and the version; a click, a tap or any key (not a
 * browser shortcut) calls onStart once — the gesture that also unlocks the sound
 */
export function titleScreen(parent: HTMLElement, onStart: () => void, version: string = __DATA_VERSION__): HTMLElement {
  const t = el('div', 'rm-titlescr', parent);
  backdrop(t, artFor('key'), 'sharp');
  const mid = el('div', 'rm-title-mid', t);
  logo(mid);
  el('div', 'rm-title-start', mid, `${pressWord()}ではじめる`);
  el('div', 'rm-version', t, `版 ${version}`);
  const off = new AbortController();
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    off.abort();
    onStart();
  };
  t.addEventListener('click', go, { signal: off.signal });
  parent.ownerDocument.addEventListener(
    'keydown',
    (e) => {
      // a title rebuilt (render on a server message) or left: this copy is done
      if (!t.isConnected) return off.abort();
      if (e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key ?? '')) return;
      go();
    },
    { signal: off.signal },
  );
  return t;
}

// ---- the main menu ----

export interface MenuModel {
  name: string;
  style: string;
  /** the room server's welcome came (the cards that need it are disabled until then: 「接続中…」) */
  connected: boolean;
  /** a running war we were sent into: 「戦いに戻る」 tops the menu (label: the room's name) */
  rejoin?: { label: string };
  /** a first-time player: the tutorial card stands out */
  tutorialBig: boolean;
  /** the server offers the tutorial / the practice range */
  tutorial: boolean;
  range: boolean;
  /** the line after coming back (a match's back notice) */
  notice: string;
}

export interface MenuActions {
  rejoin(): void;
  war(): void;
  range(): void;
  tutorial(): void;
  settings(): void;
  rename(): void;
}

/** the gradients the cards show until their pictures land (ART.card*) */
const CARD_GRADIENT: Record<'war' | 'range' | 'tutorial', string> = {
  war: 'linear-gradient(160deg, rgba(120, 40, 30, 0.85), rgba(40, 60, 110, 0.85)), linear-gradient(0deg, #2c3a26, #6b5a6e)',
  range: 'linear-gradient(160deg, rgba(150, 120, 60, 0.85), rgba(50, 70, 40, 0.9)), linear-gradient(0deg, #2c3a26, #6b5a6e)',
  tutorial: 'linear-gradient(160deg, rgba(60, 150, 140, 0.85), rgba(30, 50, 70, 0.9)), linear-gradient(0deg, #2c3a26, #6b5a6e)',
};

/**
 * the main menu: 「戦いに戻る」 (when there is a war to go back to), then three big cards 戦争に出る / 練習場 /
 * チュートリアル, a small 設定; the header shows the name and style (the style is chosen in a room). While the
 * connection is not up, everything that needs the server is disabled and 「接続中…」 says why.
 */
export function menuScreen(parent: HTMLElement, m: MenuModel, a: MenuActions): HTMLElement {
  const root = el('div', 'rm-menu', parent);
  backdrop(root, artFor('key'), 'dim');
  const head = el('div', 'rm-menu-head', root);
  logo(head).classList.add('small');
  const who = el('div', 'rm-who rm-menu-who', head);
  el('span', 'rm-who-n', who, m.name);
  el('span', 'rm-who-style', who, styleLabel(m.style));
  const rn = el('button', 'rm-link', who, '名前を変える');
  rn.type = 'button';
  rn.onclick = () => a.rename();

  const body = el('div', 'rm-menu-body', root);
  if (m.notice) el('div', 'rm-notice', body, m.notice);
  if (!m.connected) el('div', 'rm-menu-wait', body, '接続中…');
  const guard = (f: () => void) => () => {
    if (m.connected) f();
  };
  if (m.rejoin) {
    const rj = el('button', 'k-btn k-primary rm-rejoin rm-menu-rejoin', body);
    rj.type = 'button';
    el('span', 'k-lbl', rj, '戦いに戻る');
    el('span', 'rm-rejoin-sub', rj, m.rejoin.label);
    rj.disabled = !m.connected;
    rj.onclick = guard(() => {
      rj.disabled = true;
      a.rejoin();
    });
  }
  const cards = el('div', 'rm-cards', body);
  const card = (kind: 'war' | 'range' | 'tutorial', title: string, note: string, pic: string | null, go: () => void) => {
    const c = el('button', `rm-card rm-card-${kind}`, cards);
    c.type = 'button';
    const art = el('div', 'rm-card-art', c);
    art.style.backgroundImage = pic ? `url("${pic}"), ${CARD_GRADIENT[kind]}` : CARD_GRADIENT[kind];
    const txt = el('div', 'rm-card-txt', c);
    el('div', 'rm-card-title', txt, title);
    el('div', 'rm-card-note', txt, note);
    c.disabled = !m.connected;
    c.onclick = guard(go);
    return c;
  };
  card('war', '戦争に出る', '部屋を選んで、仲間と陣取り戦争へ', artFor('cardWar'), a.war);
  if (m.range) card('range', '練習場', 'すべての職業と技をカカシでためす', artFor('cardRange'), a.range);
  if (m.tutorial) {
    const t = tutorialCard(!m.tutorialBig);
    const c = card('tutorial', 'チュートリアル', t.note || '動き方から戦争の勝ち方まで、ひとりで練習', artFor('cardTutorial'), a.tutorial);
    if (m.tutorialBig) {
      c.classList.add('rm-card-hot');
      el('div', 'rm-card-ribbon', c, 'はじめての方へ');
    }
  }
  const small = el('div', 'rm-menu-small', body);
  const st = el('button', 'k-btn k-ghost rm-menu-settings', small);
  st.type = 'button';
  el('span', 'k-lbl', st, '⚙ 設定');
  st.onclick = () => a.settings();
  return root;
}

// ---- the loading screen ----

const LOADING_TITLE: Record<'war' | 'range' | 'tutorial', string> = {
  war: '戦場へ向かっています…',
  range: '練習場を準備しています…',
  tutorial: 'チュートリアルを準備しています…',
};

/** the loading screen's fade out (ms) */
export const LOADING_FADE_MS = 250;

/**
 * the screen over everything while a war, the range or the tutorial loads: a loading picture (or the key art /
 * the gradient), what is loading and one tip; close() fades it out and removes it (once)
 */
export function loadingScreen(parent: HTMLElement, kind: 'war' | 'range' | 'tutorial', tip: string): { close(): void } {
  const l = el('div', `rm-loading rm-enter k-${kind}`, parent);
  backdrop(l, loadingArt(), 'sharp');
  const box = el('div', 'rm-loading-box', l);
  el('div', 'rm-loading-title', box, LOADING_TITLE[kind]);
  el('div', 'rm-loading-bar', box);
  const tl = el('div', 'rm-loading-tip', box);
  el('span', 'rm-loading-tipk', tl, 'ヒント');
  el('span', 'rm-loading-tipt', tl, tip);
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      l.classList.add('out');
      setTimeout(() => l.remove(), LOADING_FADE_MS);
    },
  };
}

/**
 * The room's 「試合時間」 choice: one segmented button per length the mode offers (the mode's own length marked
 * 「標準」), value on. A click calls onPick (the create form keeps it, the room sends it to the server); disabled for
 * members other than the owner, who see the owner's choice. A mode with no choice shows its length alone.
 */
export function warSelector(parent: HTMLElement, md: ModeInfo | undefined, value: number, disabled: boolean, onPick: (min: number) => void): HTMLElement {
  const box = el('div', 'rm-war', parent);
  el('span', 'rm-war-head', box, '試合時間');
  const seg = el('div', 'rm-seg rm-warseg', box);
  for (const o of warOptions(md)) {
    const b = el('button', o.value === value ? 'rm-segb on' : 'rm-segb', seg, o.label);
    b.type = 'button';
    b.dataset.war = String(o.value);
    b.disabled = disabled;
    if (o.std) {
      el('span', 'rm-war-std', b, '標準');
      b.title = 'この人数の標準の長さ';
    }
    b.onclick = () => {
      if (disabled) return;
      for (const c of seg.children) c.classList.toggle('on', (c as HTMLElement).dataset.war === String(o.value));
      onPick(o.value);
    };
  }
  return box;
}
