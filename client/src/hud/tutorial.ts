// The tutorial's objective panel and target marker (spec 2026-12-09-tutorial-stage-design.md §1, §4). The match
// server's director sends `tut` messages (server/tutorial.go); this shows them: the chapter with its step dots,
// the instruction, a counter, 「できた！」 when a step completes, and the end. A step with a place to go gets a
// screen marker with the distance (on the screen edge with an arrow when the place is off screen); the scene
// draws the light pillar. The panel's buttons and J send the ops back (skip, goto a chapter, quit).
import { el } from '../ui/kit';
import { kitConfirm } from '../ui/dialog';

/**
 * the steps whose server text (server/tutorial.go) names keys or the mouse, as a touch player does them (the
 * stick, the camera side, the touch HUD's buttons); the others read the same on a phone
 */
export const TOUCH_TEXT: Record<string, string> = {
  move: '画面の左側を押したまま指を動かすと歩きます。光の柱まで歩きましょう。',
  look: '画面の右側を指でなぞると、まわりを見わたせます。ぐるりと見回してみましょう。',
  jump: '右下の「ジャンプ」でジャンプします。一度とんでみましょう。',
  step: '右下の「ステップ」で、横へすばやく跳びます（左へ歩きながら押すと左へ）。敵の技をよけるときに使います。',
  crouch: '右下の「しゃがむ」を押している間、しゃがみます。しゃがんでみましょう。',
  bridge: '谷には橋がかかっています。左側の指を輪の外まで前へ倒すと、全力で走れます（スタミナを使います）。橋を渡って、向こう岸の光まで行きましょう。',
  aim: '画面の真ん中の印が狙いです。的に合わせて、技の枠 1（通常攻撃）を押して 2 回当てましょう。',
  skills: '右下の技の枠 2〜8 を押すと、その技を出します。ちがう技を 3 つ、的に当てましょう。',
  dodge: '敵の技が来る場所には、赤い印が出ます。印が出たら、歩くか「ステップ」で外へよけましょう。',
  front: 'ミニマップ（≡ の「地図」で大きく）の交差した剣は、いま戦いが起きている場所です。剣のしるしへ向かいましょう。',
  mine: '結晶の鉱脈のそばで「採掘」を押すと、しゃがんで結晶を掘ります。結晶を 2 つ掘りましょう。',
  build: '結晶で建物を建てます。「建築」を押し、1 の「領域塔」を選んで、光の近くに置きましょう。建つと自軍の領地（地面の色）が広がり、敵の戦力が時間で減ります。',
  horse: '「馬」で馬を呼びます。乗ったら画面の左側を押して走ります。馬に乗って、光まで行きましょう（降りるときも「馬」）。',
  summon: '本拠地の近くで「召喚」を押すと、結晶で「召喚」できます。「召喚」で霊騎兵を呼びましょう。',
  unsummon: 'もう一度「召喚」を押すと、召喚が解けます。もとの姿に戻りましょう。',
  item: '「回復薬」で HP、「魔力薬」で Pw の回復品を使います。HP が減っています。「回復薬」で回復しましょう。',
};

/** the step's instruction for this input: the touch wording when there is one, else the server's */
export function stepText(m: Pick<TutMsg, 'step' | 'text'>, touch: boolean): string {
  return (touch && TOUCH_TEXT[m.step]) || m.text;
}

/** S→C tut (server/tutorial.go tutMsg) */
export interface TutMsg {
  t: 'tut';
  ch: number; // 1-based
  chs: string[];
  step: string;
  idx: number; // 0-based step in the chapter
  n: number;
  text: string;
  sub?: string;
  count?: [number, number];
  target?: [number, number, number];
  show?: boolean;
  cleared?: string;
  done?: boolean;
  quit?: boolean;
}

export type TutOp = { op: 'skip' } | { op: 'goto'; ch: number } | { op: 'quit' };

/** how long 「できた！」 stays (ms) */
export const CLEARED_MS = 1400;
/** the marker's distance from the screen edge (px) */
export const EDGE_PX = 56;

/** 「2 / 5　戦い方」 */
export function chapterLine(m: Pick<TutMsg, 'ch' | 'chs'>): string {
  return `${m.ch} / ${m.chs.length}　${m.chs[m.ch - 1] ?? ''}`;
}

/** the step dots: done, the current one, to do */
export function stepDots(idx: number, n: number): ('done' | 'cur' | 'todo')[] {
  return Array.from({ length: n }, (_, i) => (i < idx ? 'done' : i === idx ? 'cur' : 'todo'));
}

/** 「18 m」 (whole metres; under 1 m nothing) */
export function distanceText(d: number): string {
  return d < 1 ? '' : `${Math.round(d)} m`;
}

/**
 * where the screen marker goes: the projected point (NDC x, y; behind: the point is behind the camera) on a
 * w × h screen. On screen: there, no arrow. Off screen or behind: on the edge (margin px in) along the ray from
 * the centre, with the arrow's angle (radians, 0 = right, clockwise as screen y grows down).
 */
export function markerPlace(nx: number, ny: number, behind: boolean, w: number, h: number, margin = EDGE_PX): { x: number; y: number; edge: boolean; ang: number } {
  let x = nx, y = ny;
  if (behind) {
    // behind the camera the projection is mirrored: flip it, and push it off screen so it sits on the edge
    x = -x;
    y = -y;
    if (Math.abs(x) < 1e-3 && Math.abs(y) < 1e-3) y = -1;
    const k = 1 / Math.max(Math.abs(x), Math.abs(y));
    x *= k * 2;
    y *= k * 2;
  }
  const px = ((x + 1) / 2) * w, py = ((1 - y) / 2) * h;
  const inside = !behind && px >= margin && px <= w - margin && py >= margin && py <= h - margin;
  if (inside) return { x: px, y: py, edge: false, ang: 0 };
  const cx = w / 2, cy = h / 2, dx = px - cx, dy = py - cy;
  const hx = Math.max(1, cx - margin), hy = Math.max(1, cy - margin);
  const k = Math.min(hx / Math.max(Math.abs(dx), 1e-6), hy / Math.max(Math.abs(dy), 1e-6));
  return { x: cx + dx * k, y: cy + dy * k, edge: true, ang: Math.atan2(dy, dx) };
}

export class TutorialHud {
  readonly root: HTMLElement;
  /** the quit confirm is open */
  private asking = false;
  private readonly chEl: HTMLElement;
  private readonly dotsEl: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly clearedEl: HTMLElement;
  private readonly menuEl: HTMLElement;
  private readonly marker: HTMLElement;
  private readonly markerDist: HTMLElement;
  private readonly markerArrow: HTMLElement;
  /** the last message (null: not a tutorial) */
  msg: TutMsg | null = null;
  private clearedUntil = 0;
  private lastStep = '';

  constructor(parent: HTMLElement, markerParent: HTMLElement, private readonly send: (op: TutOp) => void, private readonly onEnd?: (how: 'done' | 'quit') => void) {
    this.root = el('div', 'k-panel tut-panel', parent);
    this.root.style.display = 'none';
    const head = el('div', 'tut-head', this.root);
    this.chEl = el('div', 'tut-ch', head);
    this.dotsEl = el('div', 'tut-dots', head);
    this.textEl = el('div', 'tut-text', this.root);
    this.subEl = el('div', 'tut-sub', this.root);
    this.countEl = el('div', 'tut-count', this.root);
    this.clearedEl = el('div', 'tut-cleared', this.root, 'できた！');
    const keys = el('div', 'tut-keys', this.root);
    const skip = el('button', 'tut-btn tut-skip', keys);
    skip.type = 'button';
    el('span', 'k-key', skip, 'J');
    skip.append('この手順をとばす');
    skip.onclick = () => this.skip();
    const chs = el('button', 'tut-btn tut-chs', keys, '章を選ぶ');
    chs.type = 'button';
    chs.onclick = () => this.toggleMenu();
    const quit = el('button', 'tut-btn tut-quit', keys, 'やめる');
    quit.type = 'button';
    quit.onclick = () => this.quit();
    this.menuEl = el('div', 'tut-menu', this.root);
    this.menuEl.style.display = 'none';
    this.marker = el('div', 'tut-marker', markerParent);
    this.marker.style.display = 'none';
    el('div', 'tut-marker-gem', this.marker);
    this.markerDist = el('div', 'tut-marker-d', this.marker);
    this.markerArrow = el('div', 'tut-marker-arrow', this.marker);
  }

  /** whether a tutorial runs (a tut message came) */
  get on(): boolean {
    return this.msg !== null;
  }

  /** the step's place to go, when it shows one (the light pillar and the marker) */
  get target(): [number, number, number] | null {
    const m = this.msg;
    return m && m.target && m.show && !m.done && !m.quit ? m.target : null;
  }

  /** a tut message */
  set(m: TutMsg, now: number): void {
    const was = this.msg;
    this.msg = m;
    this.root.style.display = '';
    if (m.cleared && was && was.step !== m.step && m.cleared === was.step) this.clearedUntil = now + CLEARED_MS;
    this.chEl.textContent = chapterLine(m);
    this.dotsEl.replaceChildren();
    for (const d of stepDots(m.idx, m.n)) el('span', `tut-dot ${d}`, this.dotsEl);
    this.textEl.textContent = stepText(m, this.root.ownerDocument?.documentElement?.getAttribute?.('data-input') === 'touch');
    this.subEl.textContent = m.sub ?? '';
    this.subEl.style.display = m.sub ? '' : 'none';
    this.countEl.textContent = m.count ? `${m.count[0]} / ${m.count[1]}` : '';
    this.countEl.style.display = m.count ? '' : 'none';
    const over = !!(m.done || m.quit);
    this.root.classList.toggle('over', over);
    // the final fight is neither skipped nor left for another chapter (the server refuses both): only やめる
    this.root.classList.toggle('final', m.step === 'final');
    if (m.step !== this.lastStep) {
      this.lastStep = m.step;
      this.root.classList.remove('enter');
      void this.root.offsetWidth; // restart the slide-in
      this.root.classList.add('enter');
    }
    if (over && !(was?.done || was?.quit)) this.onEnd?.(m.quit ? 'quit' : 'done');
    if (this.menuEl.style.display !== 'none') this.fillMenu();
  }

  /** J: skip this step */
  skip(): void {
    if (this.msg && !this.msg.done && !this.msg.quit && this.msg.step !== 'final') this.send({ op: 'skip' });
  }

  /** asks first (the kit confirm, never the browser's); a second press while it is open does nothing */
  async quit(): Promise<void> {
    if (!this.msg || this.msg.done || this.msg.quit || this.asking) return;
    this.asking = true;
    try {
      const yes = await kitConfirm(this.root.ownerDocument.body, { text: 'チュートリアルをやめますか？（ロビーに戻ります）', ok: 'やめる', cancel: '続ける', danger: true });
      if (!yes || !this.msg || this.msg.done || this.msg.quit) return;
    } finally {
      this.asking = false;
    }
    this.send({ op: 'quit' });
  }

  goto(ch: number): void {
    this.menuEl.style.display = 'none';
    if (this.msg && !this.msg.done && !this.msg.quit) this.send({ op: 'goto', ch });
  }

  toggleMenu(open?: boolean): void {
    const on = open ?? this.menuEl.style.display === 'none';
    this.menuEl.style.display = on ? '' : 'none';
    if (on) this.fillMenu();
  }

  private fillMenu(): void {
    this.menuEl.replaceChildren();
    for (const [i, t] of (this.msg?.chs ?? []).entries()) {
      const b = el('button', `tut-btn tut-goto${this.msg?.ch === i + 1 ? ' cur' : ''}`, this.menuEl, `${i + 1}　${t}`);
      b.type = 'button';
      b.dataset.ch = String(i + 1);
      b.onclick = () => this.goto(i + 1);
    }
  }

  /**
   * per frame: 「できた！」 and the marker. ndc: the target's projection (x, y in −1..1 and whether it is behind
   * the camera; null: no target), dist: metres from the player, w × h: the screen
   */
  frame(now: number, ndc: { x: number; y: number; behind: boolean } | null, dist: number, w: number, h: number): void {
    this.clearedEl.style.display = now < this.clearedUntil ? '' : 'none';
    if (!ndc || !this.target) {
      this.marker.style.display = 'none';
      return;
    }
    const p = markerPlace(ndc.x, ndc.y, ndc.behind, w, h);
    this.marker.style.display = '';
    this.marker.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
    this.marker.classList.toggle('edge', p.edge);
    this.markerArrow.style.transform = `rotate(${p.ang.toFixed(3)}rad)`;
    this.markerDist.textContent = distanceText(dist);
  }

  dispose(): void {
    this.root.remove();
    this.marker.remove();
  }
}
