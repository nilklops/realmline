// Ground callouts (dungeon M3): short words floating over a mechanic while it winds up — 「集まれ」 over a
// 頭割り stack, 「散れ」 over the player a chasing marker follows (「印 — 離れろ」 when it is me). Each follows a
// world point (a function: the marked player moves) until its end on the local clock; the scene projects.
// A callout over a body is lifted by a pixel offset over its anchor (the name plate's), so it sits above the
// plate and its HP bar instead of on them.
import { el } from '../ui/kit';

type V3 = [number, number, number];

interface Callout { e: HTMLElement; at: () => V3 | null; until: number; lift: number; from: number }

/** how far (CSS px) a callout over a body sits above the plate anchor: the plate (tag, name, bar) plus a gap */
export const PLATE_CLEAR_PX = 46;

/** the callout text for a mechanic: stack → gather, marker → spread (on me: get away from the others) */
export function calloutText(kind: 'stack' | 'marker', mine: boolean): string {
  if (kind === 'stack') return '集まれ';
  return mine ? '印 — 離れろ' : '散れ';
}

export class Callouts {
  private readonly root: HTMLElement;
  private items = new Map<string, Callout>();

  constructor(parent: HTMLElement) {
    this.root = el('div', 'callouts', parent);
  }

  /**
   * shows text (class cls) over at() until the local time `until` (replacing the same key); lift: px above the
   * point; from: hidden until then (local time; a memory mark's numeral shows when its mark lights)
   */
  set(key: string, text: string, cls: string, at: () => V3 | null, until: number, lift = 0, from = 0): void {
    this.remove(key);
    const e = el('div', `callout ${cls}`, this.root, text);
    e.style.display = 'none';
    this.items.set(key, { e, at, until, lift, from });
  }

  /** the callouts keyed key or `key~…` / `key-…` (a cast's parts) go */
  removeCast(key: string): void {
    for (const k of [...this.items.keys()]) if (k === key || k.startsWith(`${key}~`) || k.startsWith(`${key}-`)) this.remove(k);
  }

  /** as set, but keeps an existing callout of the key (its text and end refreshed): a label fed by each message */
  upsert(key: string, text: string, cls: string, at: () => V3 | null, until: number, lift = 0): void {
    const c = this.items.get(key);
    if (!c) return this.set(key, text, cls, at, until, lift);
    if (c.e.textContent !== text) c.e.textContent = text;
    c.at = at;
    c.until = until;
    c.lift = lift;
    c.from = 0;
  }

  has(key: string): boolean {
    return this.items.has(key);
  }

  /** the keys shown (tests) */
  keys(): string[] {
    return [...this.items.keys()];
  }

  remove(key: string): void {
    const c = this.items.get(key);
    if (!c) return;
    c.e.remove();
    this.items.delete(key);
  }

  /** places each callout (project: world → screen px, null behind the camera); drops the ended ones */
  frame(now: number, project: (x: number, y: number, z: number) => [number, number] | null, avoid: DOMRect[] = []): void {
    for (const [key, c] of this.items) {
      if (now > c.until) {
        this.remove(key);
        continue;
      }
      const p = now >= c.from ? c.at() : null;
      const sp = p && project(p[0], p[1], p[2]);
      if (!sp) {
        c.e.style.display = 'none';
        continue;
      }
      // never over a HUD panel (the boss panel's banner already says it; on a phone the boss stands under it)
      const ty = sp[1] - c.lift;
      if (avoid.some((r) => sp[0] > r.left - 40 && sp[0] < r.right + 40 && ty > r.top && ty < r.bottom + 34)) {
        c.e.style.display = 'none';
        continue;
      }
      c.e.style.display = 'block';
      // a slow bob so it reads as a call, not a label
      const bob = Math.sin(now / 160) * 3;
      c.e.style.transform = `translate(${sp[0].toFixed(1)}px, ${(sp[1] - c.lift + bob).toFixed(1)}px) translate(-50%, -100%)`;
    }
  }

  clear(): void {
    for (const k of [...this.items.keys()]) this.remove(k);
  }
}
