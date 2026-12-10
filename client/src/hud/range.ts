// The practice range's panel (spec 2026-12-09-practice-range-design.md §1). The match server's range director
// sends `range` messages (server/practicerange.go); this shows them: the current style with the button that opens
// the style and skill screen, the Pw toggle, the dummy reset, the damage meter (total, DPS over 10 s, hits, the
// last cast's skill and how many targets it hit, the best so far) and the way out. Its buttons send the ops back.
import { MASTER, styleLabel } from '../master';
import { el } from '../ui/kit';
import { kitConfirm } from '../ui/dialog';

/** S→C range (server/practicerange.go rangeMsg) */
export interface RangeMsg {
  t: 'range';
  style: string;
  pw: boolean;
  meter: { total: number; dps: number; hits: number; last?: string; targets: number; best: number };
  quit?: boolean;
}

export type RangeOp = { op: 'pw'; on: boolean } | { op: 'reset' } | { op: 'meter' } | { op: 'quit' };

/** 12,345 */
export const num = (n: number): string => Math.round(n).toLocaleString('en-US');

/** the skill's name (its id when unknown) */
export function skillName(id: string): string {
  return MASTER.skills.find((s) => s.id === id)?.name ?? id;
}

/** the meter's lines: [label, value] */
export function meterLines(m: RangeMsg['meter']): [string, string][] {
  return [
    ['合計ダメージ', num(m.total)],
    ['DPS（10 秒）', num(m.dps)],
    ['命中', `${num(m.hits)} 回`],
    ['直前の技', m.last ? `${skillName(m.last)}　${m.targets} 体に命中` : '—'],
    ['一度に当てた最多', `${m.best} 体`],
  ];
}

export class RangeHud {
  readonly root: HTMLElement;
  /** the quit confirm is open */
  private asking = false;
  private readonly styleEl: HTMLElement;
  private readonly pwBtn: HTMLButtonElement;
  private readonly meterEl: HTMLElement;
  private readonly cells: HTMLElement[] = [];
  /** the last message (null: not the range) */
  msg: RangeMsg | null = null;

  constructor(parent: HTMLElement, private readonly send: (op: RangeOp) => void, private readonly openPicker: () => void) {
    this.root = el('div', 'k-panel rng-panel', parent);
    this.root.style.display = 'none';
    const head = el('div', 'rng-head', this.root);
    el('div', 'rng-title', head, '練習場');
    this.styleEl = el('div', 'rng-style', head);
    const pick = el('button', 'tut-btn rng-pick', this.root);
    pick.type = 'button';
    el('span', 'k-key', pick, 'P');
    pick.append('職業と技を選ぶ');
    pick.onclick = () => this.openPicker();
    const opts = el('div', 'tut-keys rng-opts', this.root);
    this.pwBtn = el('button', 'tut-btn rng-toggle rng-pw', opts);
    this.pwBtn.type = 'button';
    this.pwBtn.onclick = () => this.togglePw();
    const reset = el('button', 'tut-btn rng-reset', opts, 'カカシを戻す');
    reset.type = 'button';
    reset.onclick = () => this.send({ op: 'reset' });
    this.meterEl = el('div', 'rng-meter', this.root);
    for (const [label] of meterLines({ total: 0, dps: 0, hits: 0, targets: 0, best: 0 })) {
      el('span', 'rng-k', this.meterEl, label);
      this.cells.push(el('span', 'rng-v', this.meterEl));
    }
    const foot = el('div', 'tut-keys rng-foot', this.root);
    const clear = el('button', 'tut-btn rng-clear', foot, '計測をリセット');
    clear.type = 'button';
    clear.onclick = () => this.send({ op: 'meter' });
    const quit = el('button', 'tut-btn tut-quit rng-quit', foot, '練習場を出る');
    quit.type = 'button';
    quit.onclick = () => this.quit();
    this.renderPw(false);
  }

  /** whether this is the range (a range message came) */
  get on(): boolean {
    return this.msg !== null;
  }

  set(m: RangeMsg): void {
    this.msg = m;
    this.root.style.display = '';
    this.styleEl.textContent = styleLabel(m.style);
    this.renderPw(m.pw);
    meterLines(m.meter).forEach(([, v], i) => {
      if (this.cells[i].textContent !== v) this.cells[i].textContent = v;
    });
    this.root.classList.toggle('over', !!m.quit);
  }

  togglePw(): void {
    if (this.msg && !this.msg.quit) this.send({ op: 'pw', on: !this.msg.pw });
  }

  /** asks first (the kit confirm, never the browser's); a second press while it is open does nothing */
  async quit(): Promise<void> {
    if (!this.msg || this.msg.quit || this.asking) return;
    this.asking = true;
    try {
      const yes = await kitConfirm(this.root.ownerDocument.body, { text: '練習場を出ますか？（ロビーに戻ります）', ok: '出る', cancel: '続ける', danger: true });
      if (!yes || !this.msg || this.msg.quit) return;
    } finally {
      this.asking = false;
    }
    this.send({ op: 'quit' });
  }

  private renderPw(on: boolean): void {
    this.pwBtn.classList.toggle('on', on);
    this.pwBtn.textContent = on ? 'Pw 無限：オン' : 'Pw 無限：オフ';
    this.pwBtn.setAttribute('aria-pressed', String(on));
  }

  dispose(): void {
    this.root.remove();
  }
}
