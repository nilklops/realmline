// My team's composition (「戦闘前にどの職業が何人いるかも見えたほうが、戦術の幅が広がる」 — own side only): how many
// of each style, as a compact row of style icons with counts. The rooms' room screen shows it for my side's human
// players (bots as 「おまかせ ×N」: their style is decided at the match start); the match's 出撃準備 screen shows it
// for my whole team, bots included, updated live. The server sends a style only to its own team before the war
// starts, so the enemy's composition is never known here.
import { kitTip } from './tip';
import { TUNING, styleLabel } from '../master';
import { iconEl } from './icons';
import { el } from './kit';

export interface CompEntry {
  style: string;
  n: number;
}

/**
 * the count of each style among `styles` (unknown or empty entries skipped), in the offered styles' order (any
 * other style after them, by name)
 */
export function composition(styles: readonly (string | undefined)[], order: readonly string[] = TUNING.offered_styles): CompEntry[] {
  const n = new Map<string, number>();
  for (const s of styles) if (s) n.set(s, (n.get(s) ?? 0) + 1);
  const rank = (s: string) => {
    const i = order.indexOf(s);
    return i < 0 ? order.length : i;
  };
  return [...n.entries()].map(([style, k]) => ({ style, n: k })).sort((a, b) => rank(a.style) - rank(b.style) || a.style.localeCompare(b.style));
}

/** the row's text for a screen reader and tests: 「盾衛士×3 火術士×2 おまかせ×4」 */
export function compositionText(entries: readonly CompEntry[], auto = 0): string {
  const parts = entries.map((e) => `${styleLabel(e.style)}×${e.n}`);
  if (auto > 0) parts.push(`おまかせ×${auto}`);
  return parts.join(' ');
}

/**
 * `<div class="k-comp cls">`: one chip per style (its icon, its name, ×n), then 「おまかせ ×auto」 when auto > 0;
 * an empty team shows `empty`
 */
export function compositionRow(parent: HTMLElement, entries: readonly CompEntry[], auto = 0, cls = '', empty = 'まだだれもいません'): HTMLElement {
  const row = el('div', cls ? `k-comp ${cls}` : 'k-comp', parent);
  kitTip(row, compositionText(entries, auto));
  for (const e of entries) {
    const chip = el('span', 'k-comp-chip', row);
    chip.dataset.style = e.style;
    chip.appendChild(iconEl('styles', e.style, 64, styleLabel(e.style).slice(0, 1), 'k-comp-ic'));
    el('span', 'k-comp-nm', chip, styleLabel(e.style));
    el('b', 'k-comp-n', chip, `×${e.n}`);
  }
  if (auto > 0) {
    const chip = el('span', 'k-comp-chip auto', row);
    el('span', 'k-comp-nm', chip, 'おまかせ');
    el('b', 'k-comp-n', chip, `×${auto}`);
  }
  if (entries.length === 0 && auto === 0) el('span', 'k-comp-empty', row, empty);
  return row;
}
