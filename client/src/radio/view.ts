// The team radio's DOM: the wheel (held Tab, or the touch 無線 button), the cut-ins on the right and the world
// markers over the senders. The scene feeds positions; the controller (controller.ts) decides what shows.
import { el } from '../ui/kit';
import { iconEl } from '../ui/icons';
import { distanceText, markerPlace } from '../hud/tutorial';
import { CUTIN_MAX, RADIO_KEY, RADIO_LINES, type CutIn, radioLine } from './radio';

const SVG = 'http://www.w3.org/2000/svg';

/** each line's small icon (24×24 paths; f: filled, else stroked) */
const ICONS: Record<string, { d: string; f?: boolean }> = {
  attack: { d: 'M12 2 L20 12 H15.5 V21 H8.5 V12 H4 Z', f: true },
  gather: { d: 'M6 2.5 V21.5 M6 4 H18 L15 8.2 L18 12.4 H6' },
  defend: { d: 'M12 2.5 L20 5.5 V11.5 C20 16.5 16.5 20 12 21.5 C7.5 20 4 16.5 4 11.5 V5.5 Z', f: true },
  enemy: { d: 'M12 2.5 L22.5 20.5 H1.5 Z M12 9 V14.5 M12 16.6 V17.8' },
  barrage: { d: 'M12 1.5 L14.2 8.6 L21.5 6.5 L16.6 12 L21.5 17.5 L14.2 15.4 L12 22.5 L9.8 15.4 L2.5 17.5 L7.4 12 L2.5 6.5 L9.8 8.6 Z', f: true },
  retreat: { d: 'M12 22 L4 12 H8.5 V3 H15.5 V12 H20 Z', f: true },
  help: { d: 'M12 2.5 A9.5 9.5 0 1 0 12.01 2.5 Z M12 6.5 V13.5 M12 16.2 V17.6' },
  heal: { d: 'M9 2.5 H15 V9 H21.5 V15 H15 V21.5 H9 V15 H2.5 V9 H9 Z', f: true },
  ok: { d: 'M3.5 12.5 L9.5 18.5 L20.5 5.5' },
  thanks: { d: 'M12 21 C5 15.2 2.5 12 2.5 8.4 C2.5 5.8 4.6 3.6 7.3 3.6 C9.3 3.6 11 4.8 12 6.6 C13 4.8 14.7 3.6 16.7 3.6 C19.4 3.6 21.5 5.8 21.5 8.4 C21.5 12 19 15.2 12 21 Z', f: true },
  nice: { d: 'M12 1.8 L15 8.8 L22.4 9.2 L16.7 14 L18.6 21.4 L12 17.3 L5.4 21.4 L7.3 14 L1.6 9.2 L9 8.8 Z', f: true },
  sorry: { d: 'M12 2.5 C12 2.5 5.5 10.6 5.5 15 A6.5 6.5 0 0 0 18.5 15 C18.5 10.6 12 2.5 12 2.5 Z', f: true },
};

/** a line's icon as an <svg> (currentColor) */
export function lineIcon(id: string, size = 20): SVGSVGElement {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  s.setAttribute('aria-hidden', 'true');
  s.classList.add('rd-ic');
  const ic = ICONS[id];
  if (ic) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', ic.d);
    if (ic.f) {
      p.setAttribute('fill', 'currentColor');
      p.setAttribute('stroke', 'rgba(10,12,18,0.85)');
      p.setAttribute('stroke-width', '1.2');
    } else {
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', '2.6');
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('stroke-linejoin', 'round');
    }
    s.appendChild(p);
  }
  return s;
}

// ---------------------------------------------------------------- the wheel

const W_IN = 62, W_OUT = 190, W_LABEL = 136;

/** an annular sector from a0 to a1 (radians clockwise from up) between radii r0 and r1, centred at 0,0 */
function sector(a0: number, a1: number, r0: number, r1: number): string {
  const pt = (a: number, r: number) => `${(Math.sin(a) * r).toFixed(1)} ${(-Math.cos(a) * r).toFixed(1)}`;
  return `M${pt(a0, r1)} A${r1} ${r1} 0 0 1 ${pt(a1, r1)} L${pt(a1, r0)} A${r0} ${r0} 0 0 0 ${pt(a0, r0)} Z`;
}

export class RadioWheel {
  readonly root: HTMLElement;
  private readonly wedges: SVGPathElement[] = [];
  private readonly labels: HTMLElement[] = [];
  private readonly centre: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly dot: HTMLElement;
  private sel = -1;

  /** pick(i): a slice was tapped or clicked; cancel(): the centre or outside was */
  constructor(parent: HTMLElement, pick: (i: number) => void, cancel: () => void) {
    this.root = el('div', 'rd-wheel', parent);
    this.root.setAttribute('role', 'menu');
    this.root.setAttribute('aria-label', '無線');
    const box = el('div', 'rd-box', this.root);
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', `${-W_OUT - 4} ${-W_OUT - 4} ${2 * W_OUT + 8} ${2 * W_OUT + 8}`);
    svg.classList.add('rd-svg');
    box.appendChild(svg);
    const n = RADIO_LINES.length, step = (Math.PI * 2) / n;
    RADIO_LINES.forEach((l, i) => {
      const a = i * step;
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('d', sector(a - step / 2 + 0.012, a + step / 2 - 0.012, W_IN, W_OUT));
      p.classList.add('rd-wedge');
      p.dataset.i = String(i);
      svg.appendChild(p);
      this.wedges.push(p);
      const lab = el('div', 'rd-label', box);
      lab.style.left = `calc(50% + ${(Math.sin(a) * W_LABEL).toFixed(1)}px)`;
      lab.style.top = `calc(50% + ${(-Math.cos(a) * W_LABEL).toFixed(1)}px)`;
      lab.dataset.i = String(i);
      lab.dataset.line = l.id;
      lab.appendChild(lineIcon(l.id, 22));
      el('span', 'rd-short', lab, l.short);
      this.labels.push(lab);
    });
    this.centre = el('div', 'rd-centre', box);
    this.dot = el('div', 'rd-dot', box);
    this.hint = el('div', 'rd-hint', this.centre);
    this.root.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const t = (e.target as Element | null)?.closest?.('[data-i]') as HTMLElement | SVGElement | null;
      const i = t ? Number((t as HTMLElement).dataset.i) : -1;
      if (i >= 0) pick(i);
      else cancel();
    });
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    this.select(-1, 0, 0);
  }

  get open(): boolean {
    return this.root.classList.contains('on');
  }

  show(touch: boolean): void {
    this.root.classList.add('on');
    this.root.classList.toggle('touch', touch);
    this.hint.textContent = ''; // the centre's hint follows touch (タップで送る) or the held key
    this.sel = -2; // the centre's hint is redrawn for this input (タップで送る on touch)
    this.select(-1, 0, 0);
  }

  hide(): void {
    this.root.classList.remove('on');
  }

  /** highlights slice i (-1 none) with the pointer offset (dx, dy) px */
  select(i: number, dx: number, dy: number): void {
    this.dot.style.transform = `translate(${dx.toFixed(0)}px, ${dy.toFixed(0)}px)`;
    if (i === this.sel && this.hint.textContent) return;
    this.sel = i;
    this.wedges.forEach((w, k) => w.classList.toggle('sel', k === i));
    this.labels.forEach((w, k) => w.classList.toggle('sel', k === i));
    const l = i >= 0 ? RADIO_LINES[i] : null;
    this.centre.classList.toggle('has', !!l);
    if (l) this.hint.textContent = l.text;
    else this.hint.textContent = this.root.classList.contains('touch') ? 'タップで送る' : `向けて ${RADIO_KEY.label} を離す`;
  }

  dispose(): void {
    this.root.remove();
  }
}

// ---------------------------------------------------------------- cut-ins

export interface Sender { name: string; style?: string; styleLabel: string; bot?: boolean }

export class CutInView {
  readonly root: HTMLElement;
  private readonly els = new Map<number, { e: HTMLElement; rev: number; compact: boolean }>();

  constructor(parent: HTMLElement, private readonly teamColour: string) {
    this.root = el('div', 'rd-cuts', parent);
    this.root.setAttribute('aria-live', 'polite');
  }

  /** a card's contents: full (style icon, name, line, ×n) or compact (one line: icon, name, short line, ×n) */
  private fill(e: HTMLElement, c: CutIn, s: Sender, mine: boolean): void {
    const l = radioLine(c.line), n = c.senders.length;
    e.replaceChildren();
    e.className = `rd-cut${c.compact ? ' compact' : ''}${mine ? ' mine' : ''}`;
    if (c.compact) {
      e.appendChild(lineIcon(c.line, 13));
      el('span', 'rd-cut-name', e, s.name);
      el('span', 'rd-cut-text', e, l?.short ?? c.line);
    } else {
      const ic = el('div', 'rd-cut-style', e);
      ic.appendChild(iconEl('styles', s.style ?? '', 64, s.styleLabel.slice(0, 1)));
      const body = el('div', 'rd-cut-body', e);
      const head = el('div', 'rd-cut-head', body);
      head.appendChild(lineIcon(c.line, 14));
      el('span', 'rd-cut-name', head, s.name);
      el('div', 'rd-cut-text', body, l?.text ?? c.line);
    }
    if (n > 1) el('span', 'rd-cut-n', e, `×${n}`);
  }

  /** draws the stack (newest first); who: the sender's name and style; mine: my own line */
  render(list: readonly CutIn[], who: (id: number) => Sender, mine: (id: number) => boolean): void {
    const keep = new Set(list.map((c) => c.key));
    for (const [k, it] of this.els) {
      if (keep.has(k)) continue;
      it.e.remove();
      this.els.delete(k);
    }
    list.forEach((c, i) => {
      let it = this.els.get(c.key);
      if (!it) {
        const e = document.createElement('div');
        e.style.setProperty('--rd-team', this.teamColour);
        it = { e, rev: -1, compact: c.compact };
        this.els.set(c.key, it);
      }
      if (it.rev !== c.rev) {
        // a merge (another sender said it): the newest name, ×n, a small pulse instead of a new card
        if (it.rev >= 0) {
          it.e.classList.remove('bump');
          void it.e.offsetWidth;
        }
        this.fill(it.e, c, who(c.from), mine(c.from));
        if (it.rev >= 0) it.e.classList.add('bump');
        it.rev = c.rev;
        it.compact = c.compact;
      }
      it.e.dataset.line = c.line;
      // newest on top; the older ones step back (smaller, fainter)
      if (this.root.children[i] !== it.e) this.root.insertBefore(it.e, this.root.children[i] ?? null);
      it.e.dataset.age = String(Math.min(i, CUTIN_MAX - 1));
    });
  }

  dispose(): void {
    this.root.remove();
  }
}

// ---------------------------------------------------------------- world markers

export interface MarkView { key: number; line: string; name: string; mine: boolean; bot?: boolean }

/** one marker's place this frame: projected NDC (behind: behind the camera), distance (m) and opacity */
export interface MarkPlace { x: number; y: number; behind: boolean; dist: number; alpha: number; lift?: number }

export class RadioMarkers {
  readonly root: HTMLElement;
  private readonly els = new Map<number, { e: HTMLElement; arrow: HTMLElement; dist: HTMLElement; name: HTMLElement }>();

  constructor(parent: HTMLElement, private readonly teamColour: string) {
    // over the name plates, under the rest of the HUD (a toast, the panels stay readable over a marker)
    this.root = el('div', 'rd-marks');
    const plates = parent.querySelector(':scope > .floats') ?? parent.querySelector(':scope > .plates');
    parent.insertBefore(this.root, plates?.nextSibling ?? parent.firstChild);
  }

  /** places the markers (w × h: the screen in CSS px); a marker without a place hides */
  frame(marks: readonly MarkView[], place: (m: MarkView) => MarkPlace | null, w: number, h: number): void {
    const keep = new Set<number>();
    for (const m of marks) {
      keep.add(m.key);
      let it = this.els.get(m.key);
      if (!it) {
        const e = el('div', `rd-mark${m.mine ? ' mine' : ''}${m.bot ? ' bot' : ''}`, this.root);
        e.style.setProperty('--rd-team', this.teamColour);
        e.dataset.line = m.line;
        const pin = el('div', 'rd-mark-pin', e);
        pin.appendChild(lineIcon(m.line, 18));
        const lab = el('div', 'rd-mark-lab', e);
        const name = el('span', 'rd-mark-name', lab, `${m.name}「${radioLine(m.line)?.short ?? m.line}」`);
        const dist = el('span', 'rd-mark-d', lab);
        const arrow = el('div', 'rd-mark-arrow', e);
        it = { e, arrow, dist, name };
        this.els.set(m.key, it);
      }
      // a merged marker's ×n changes
      const label = `${m.name}「${radioLine(m.line)?.short ?? m.line}」`;
      if (it.name.textContent !== label) it.name.textContent = label;
      const p = place(m);
      if (!p || p.alpha <= 0) {
        it.e.style.display = 'none';
        continue;
      }
      const at = markerPlace(p.x, p.y, p.behind, w, h, 46);
      // over a body: lifted above its name plate (on the edge the arrow points at the body itself)
      if (!at.edge && p.lift) at.y = Math.max(46, at.y - p.lift);
      it.e.style.display = '';
      it.e.style.opacity = p.alpha.toFixed(2);
      it.e.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
      it.e.classList.toggle('edge', at.edge);
      it.arrow.style.transform = `rotate(${at.ang.toFixed(3)}rad)`;
      const d = distanceText(p.dist);
      if (it.dist.textContent !== d) it.dist.textContent = d;
    }
    for (const [k, it] of this.els) {
      if (keep.has(k)) continue;
      it.e.remove();
      this.els.delete(k);
    }
  }

  dispose(): void {
    this.root.remove();
  }
}
