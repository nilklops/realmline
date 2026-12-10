// Message log (spec "Layout", bottom left): one shared event buffer for the match. Kill lines feed the top-right
// kill feed too (through onKill; the feed keeps its own feed_max / feed_ms), and the log keeps the last LOG_MAX
// lines — kills plus the system messages the client already shows as toasts (phase changes, refusal reasons,
// building and summon results, the result headline). A line repeating the newest one within LOG_DEDUPE_MS is
// dropped, so a held blocked key does not fill the log. No new data: the match has no player chat.
import { el, flagEl, panel } from '../ui/kit';
import type { KillTag } from './feedback';

export type LogKind = 'kill' | 'system';
export interface LogLine {
  seq: number;
  at: number;
  kind: LogKind;
  text: string;
  tag?: KillTag;
  killer?: { name: string; team: number };
  victim?: { name: string; team: number };
  /** the map cell the victim fell in ("ほ5"; the feed groups others' kills by it) */
  cell?: string;
}

/**
 * the team's line when a seat changes hands (server seat{ev, name}, battle rooms): a player left and a bot plays
 * its seat, or the player came back and took it over again; null for an unknown event
 */
export function seatLine(ev: unknown, name: unknown): string | null {
  const who = typeof name === 'string' && name ? name : '味方';
  if (ev === 'bot') return `${who}が離脱、BOTが交代しました`;
  if (ev === 'back') return `${who}が戻り、BOTと交代しました`;
  return null;
}

export const LOG_MAX = 50;
export const LOG_DEDUPE_MS = 1000;

export class MessageLog {
  /** oldest first, at most LOG_MAX */
  readonly lines: LogLine[] = [];
  /** bumped on every change (the view re-renders only then) */
  version = 0;
  /** a kill line was added (the kill feed listens) */
  onKill: ((l: LogLine) => void) | null = null;
  private seq = 0;

  private push(l: Omit<LogLine, 'seq'>): LogLine {
    const line = { seq: ++this.seq, ...l };
    this.lines.push(line);
    if (this.lines.length > LOG_MAX) this.lines.splice(0, this.lines.length - LOG_MAX);
    this.version++;
    return line;
  }

  /** a system line; the same text as the newest line within LOG_DEDUPE_MS is dropped */
  add(at: number, kind: 'system', text: string): void {
    const last = this.lines[this.lines.length - 1];
    if (last && last.text === text && at - last.at < LOG_DEDUPE_MS) return;
    this.push({ at, kind, text });
  }

  /** a kill, handed to onKill (the feed); only my own kills and deaths stay in the log (a 50 対 50 would flood it:
   * others' kills are the feed's army lines) */
  kill(at: number, killer: string, victim: string, tag: KillTag, killerTeam: number, victimTeam: number, cell = ''): void {
    const l = { at, kind: 'kill' as const, text: `${killer} ⟫ ${victim}`, tag, killer: { name: killer, team: killerTeam }, victim: { name: victim, team: victimTeam }, cell: cell || undefined };
    // pushed first: an optional call skips its argument when nobody listens
    const line = tag ? this.push(l) : { seq: 0, ...l };
    this.onKill?.(line);
  }
}

/**
 * The log panel (`.k-panel.msglog`, 8 rows visible, scrollable with the wheel in cursor mode). frame() writes
 * only when the log's version changed: new rows are appended by seq, rows that fell out are removed, and the
 * list follows the newest line unless the player scrolled up. Names are text (flags by flagEl, none for an unknown team), never HTML.
 */
export class MessageLogView {
  readonly root: HTMLElement;
  private readonly list: HTMLElement;
  private readonly rows: { seq: number; e: HTMLElement }[] = [];
  private shown = -1;

  constructor(parent: HTMLElement, private readonly log: MessageLog) {
    const p = panel(parent, 'msglog');
    this.root = p.root;
    this.list = el('div', 'ml-list k-scroll', p.body);
  }

  frame(): void {
    const log = this.log;
    if (log.version === this.shown) return;
    this.shown = log.version;
    const list = this.list as HTMLElement & { scrollTop: number; scrollHeight: number; clientHeight: number };
    // follow the newest line unless the player scrolled up to read (unknown sizes count as "at the end")
    const stick = !(list.scrollHeight - list.scrollTop - list.clientHeight > 24);
    const lastSeq = this.rows.length ? this.rows[this.rows.length - 1].seq : 0;
    for (const l of log.lines) if (l.seq > lastSeq) this.rows.push({ seq: l.seq, e: this.row(l) });
    const first = log.lines.length ? log.lines[0].seq : Infinity;
    let drop = 0;
    while (drop < this.rows.length && this.rows[drop].seq < first) this.rows[drop++].e.remove();
    if (drop) this.rows.splice(0, drop);
    if (stick) list.scrollTop = 1e9;
  }

  private row(l: LogLine): HTMLElement {
    if (l.kind !== 'kill' || !l.killer || !l.victim) return el('div', 'ml-row system', this.list, l.text);
    const r = el('div', `ml-row kill${l.tag ? ' my-' + l.tag : ''}`, this.list);
    if (l.killer.team >= 0) flagEl(r, l.killer.team);
    el('span', `nm team${l.killer.team}`, r, l.killer.name);
    el('span', 'x', r, ' ⟫ ');
    if (l.victim.team >= 0) flagEl(r, l.victim.team);
    el('span', `nm team${l.victim.team}`, r, l.victim.name);
    return r;
  }
}
