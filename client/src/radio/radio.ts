// Team radio (quick comms): the lines and limits of data/radio.json (the match server reads the same file), the
// wheel's angle → slice mapping, the client's copy of the server's rate limit (so a refused line says
// 「少し待ってください」 instead of vanishing), the cut-in stack's bookkeeping and the voice choice.
import radioJson from '../../../data/radio.json';
import type { KeyValue } from '../audio';

export interface RadioLine {
  id: string;
  text: string;
  short: string;
  /** the marker follows the sender (help, heal) instead of staying where the line was sent */
  follow: boolean;
}

export interface RadioData {
  min_gap_ms: number;
  window_ms: number;
  window_max: number;
  voices: { id: string; label: string }[];
  lines: RadioLine[];
}

export const RADIO = radioJson as unknown as RadioData;
/** the wheel's slices, clockwise from the top (radio.json order) */
export const RADIO_LINES: readonly RadioLine[] = RADIO.lines;
const BY_ID = new Map(RADIO_LINES.map((l) => [l.id, l]));
export const radioLine = (id: string): RadioLine | undefined => BY_ID.get(id);

/** the key that opens the wheel while held (Y answers trade offers; Tab is free in a match) */
export const RADIO_KEY = { code: 'Tab', label: 'Tab' } as const;

/** a full cut-in (a human's line) stays this long after its last sender (ms); a bot's compact one CUTIN_BOT_MS */
export const CUTIN_MS = 2600;
export const CUTIN_BOT_MS = 2000;
/** a human's world marker fades out by MARK_MS, a bot's by MARK_BOT_MS */
export const MARK_MS = 6000;
export const MARK_BOT_MS = 3500;
/** at most this many cut-ins at once: CUTIN_FULL_MAX full ones (humans), CUTIN_COMPACT_MAX compact ones (bots) */
export const CUTIN_MAX = 3;
export const CUTIN_FULL_MAX = 2;
export const CUTIN_COMPACT_MAX = 2;

/**
 * Keeping a busy war calm (2026-12-09): the same line from anyone within DUP_MS is one cut-in (「助けて ×3」) and
 * one voice; only the lines that matter to me are voiced (a human's, within VOICE_NEAR_M or my squad); at most
 * MARK_SHOW world markers, the same line's markers within MARK_MERGE_M merged into one.
 */
export const DUP_MS = 6000;
export const VOICE_NEAR_M = 80;
export const MARK_SHOW = 3;
export const MARK_MERGE_M = 8;
/** a voice line's length until its file says (ms): the gate keeps the radio busy this long */
export const VOICE_EST_MS = 1600;

// ---------------------------------------------------------------- the wheel

/** the pointer must be this far (px of accumulated movement) from the centre to pick a slice */
export const WHEEL_DEAD_PX = 28;
/** the accumulated pointer is held within this radius, so turning back toward another slice is quick */
export const WHEEL_CLAMP_PX = 120;

/**
 * The slice under a pointer offset (dx right, dy down in screen px) on a wheel of n slices, slice 0 centred at
 * the top and the rest clockwise; -1 inside the dead zone (release there cancels).
 */
export function wheelSlice(dx: number, dy: number, n: number, dead = WHEEL_DEAD_PX): number {
  if (n <= 0 || Math.hypot(dx, dy) < dead) return -1;
  // angle clockwise from up: atan2(dx, -dy) is 0 at the top and grows to the right
  let a = Math.atan2(dx, -dy);
  if (a < 0) a += Math.PI * 2;
  const step = (Math.PI * 2) / n;
  return Math.floor((a + step / 2) / step) % n;
}

/** adds a movement (dx, dy) to the wheel's pointer offset, held within clamp px of the centre */
export function wheelMove(p: { x: number; y: number }, dx: number, dy: number, clamp = WHEEL_CLAMP_PX): void {
  p.x += dx;
  p.y += dy;
  const l = Math.hypot(p.x, p.y);
  if (l > clamp) {
    p.x *= clamp / l;
    p.y *= clamp / l;
  }
}

// ---------------------------------------------------------------- rate limit

/** the server's limit (radio.go radioAllow): min_gap_ms between lines and window_max per window_ms */
export class RadioLimiter {
  private times: number[] = [];
  constructor(private readonly r: Pick<RadioData, 'min_gap_ms' | 'window_ms' | 'window_max'> = RADIO) {}

  /** whether a line may go at now (ms); records it when it may */
  take(now: number): boolean {
    const r = this.r;
    while (this.times.length && now - this.times[0] >= r.window_ms) this.times.shift();
    const last = this.times[this.times.length - 1];
    if ((last !== undefined && now - last < r.min_gap_ms) || this.times.length >= r.window_max) return false;
    this.times.push(now);
    return true;
  }
}

/** a refused line (the limit): a gentle note, not an error */
export const RADIO_WAIT_TEXT = '少し待ってください';

// ---------------------------------------------------------------- who a line is from

/** a line's sender as the calm rules see it: a human (not a bot), my squad, how far from me (m) */
export interface LineFrom {
  human: boolean;
  squad: boolean;
  distM: number;
}

/** 設定 「無線の声」: every line, only my side's humans (near or my squad; the default), none */
export type RadioVoiceMode = 'all' | 'humans' | 'off';
export const RADIO_VOICE_MODES: readonly { id: RadioVoiceMode; label: string }[] = [
  { id: 'all', label: 'すべて' },
  { id: 'humans', label: '人の味方だけ' },
  { id: 'off', label: 'なし' },
];
export const RADIO_VOICES_KEY = 'rw.radio.voices', RADIO_BOTS_KEY = 'rw.radio.bots';

export interface RadioPrefs {
  voices: RadioVoiceMode;
  /** 設定 「BOTの無線を表示」: bots' lines as compact cut-ins and short markers (off: only the minimap ping) */
  bots: boolean;
}

export function loadRadioPrefs(store: KeyValue | null): RadioPrefs {
  const v = store?.get(RADIO_VOICES_KEY);
  return {
    voices: RADIO_VOICE_MODES.some((m) => m.id === v) ? (v as RadioVoiceMode) : 'humans',
    bots: store?.get(RADIO_BOTS_KEY) !== '0',
  };
}

export function saveRadioPrefs(store: KeyValue | null, p: Partial<RadioPrefs>): void {
  if (p.voices) store?.set(RADIO_VOICES_KEY, p.voices);
  if (p.bots !== undefined) store?.set(RADIO_BOTS_KEY, p.bots ? '1' : '0');
}

/** a line that matters to me: a human's within VOICE_NEAR_M, or my squad's */
export const linePriority = (f: LineFrom): 0 | 1 => (f.human && (f.squad || f.distM <= VOICE_NEAR_M) ? 1 : 0);

/** whether a line may be voiced at all under the 「無線の声」 setting */
export function voiceWanted(f: LineFrom, mode: RadioVoiceMode): boolean {
  if (mode === 'off') return false;
  if (mode === 'all') return true;
  return linePriority(f) === 1;
}

// ---------------------------------------------------------------- one voice at a time

/**
 * The radio speaks one line at a time. While a line plays a new one is dropped (not queued), except a line that
 * matters (priority 1) replaces one that does not (a bot's, a far one). The same line is voiced once per DUP_MS,
 * whoever says it (the later ones are silent text). Pure; the controller asks it before each voice.
 */
export class VoiceGate {
  private until = 0;
  private prio = 0;
  private readonly heard = new Map<string, number>();
  constructor(readonly dupMs = DUP_MS, readonly estMs = VOICE_EST_MS) {}

  /** a line (priority 0 or 1) at now: 'play', 'replace' (stop the one playing first) or null (silent) */
  offer(line: string, prio: number, now: number): 'play' | 'replace' | null {
    const last = this.heard.get(line);
    if (last !== undefined && now - last < this.dupMs) return null;
    let r: 'play' | 'replace' = 'play';
    if (now < this.until) {
      if (prio <= this.prio) return null;
      r = 'replace';
    }
    this.until = now + this.estMs;
    this.prio = prio;
    this.heard.set(line, now);
    return r;
  }

  /** the line started at `at` really lasts ms (its file's length) */
  length(at: number, ms: number): void {
    if (ms > 0 && at + this.estMs === this.until) this.until = at + ms;
  }

  get busyUntil(): number {
    return this.until;
  }
}

// ---------------------------------------------------------------- cut-in stack

export interface CutIn {
  key: number;
  /** the newest sender */
  from: number;
  line: string;
  /** the last sender's time (the card ends CUTIN_MS / CUTIN_BOT_MS after it) */
  at: number;
  /** everyone who said it while the card showed (「助けて ×3」) */
  senders: number[];
  /** only bots said it: the compact one-line style */
  compact: boolean;
  /** bumped on each merge (the view redraws) */
  rev: number;
}

/**
 * The cut-ins on screen, newest first. The same line within DUP_MS joins the card already showing (its sender
 * the newest, ×n the senders) instead of stacking. A human's line is a full card (at most CUTIN_FULL_MAX); a bot's
 * a compact one (at most CUTIN_COMPACT_MAX), or nothing when the stack is already full (the minimap ping is
 * enough). Pure bookkeeping; the view draws `list`.
 */
export class CutInStack {
  list: CutIn[] = [];
  private seq = 0;
  constructor(readonly max = CUTIN_MAX, readonly ttl = CUTIN_MS, readonly botTtl = CUTIN_BOT_MS) {}

  private life = (c: CutIn): number => (c.compact ? this.botTtl : this.ttl);

  /** adds a line; returns its card (null: a bot's line with no room) and the cards it pushed out */
  push(from: number, line: string, now: number, human = true): { added: CutIn | null; merged: boolean; dropped: CutIn[] } {
    const dropped: CutIn[] = [];
    const drop = (pred: (c: CutIn) => boolean) => {
      for (let i = this.list.length - 1; i > 0; i--) {
        if (pred(this.list[i])) {
          dropped.push(...this.list.splice(i, 1));
          return true;
        }
      }
      return false;
    };
    const fullN = () => this.list.filter((c) => !c.compact).length;
    const same = this.list.find((c) => c.line === line && now - c.at < Math.min(DUP_MS, this.life(c)));
    if (same) {
      if (!same.senders.includes(from)) same.senders.push(from);
      same.from = from;
      same.at = now;
      same.rev++;
      this.list = [same, ...this.list.filter((c) => c !== same)];
      if (human && same.compact) {
        same.compact = false;
        if (fullN() > CUTIN_FULL_MAX) drop((c) => !c.compact);
      }
      return { added: same, merged: true, dropped };
    }
    const full = fullN();
    if (!human && (this.list.length >= this.max || this.list.length - full >= CUTIN_COMPACT_MAX)) return { added: null, merged: false, dropped };
    const added: CutIn = { key: ++this.seq, from, line, at: now, senders: [from], compact: !human, rev: 0 };
    this.list.unshift(added);
    if (human && full + 1 > CUTIN_FULL_MAX) drop((c) => !c.compact);
    while (this.list.length > this.max) if (!drop((c) => c.compact)) drop(() => true);
    return { added, merged: false, dropped };
  }

  /** drops the ended cut-ins; returns them */
  expire(now: number): CutIn[] {
    const gone = this.list.filter((c) => now - c.at >= this.life(c));
    if (gone.length) this.list = this.list.filter((c) => now - c.at < this.life(c));
    return gone;
  }
}

// ---------------------------------------------------------------- world markers

/** a marker that could show: where it is now (x, z), how far, whose */
export interface MarkCand {
  key: number;
  line: string;
  x: number;
  z: number;
  at: number;
  distM: number;
  squad: boolean;
  human: boolean;
}

/**
 * The markers to show: the same line's markers within mergeM of each other are one (the newest, ×count); then at
 * most max, my squad's first, the rest by nearness and recency (score: metres + 10 per second of age). Pure.
 */
export function pickMarks<T extends MarkCand>(cands: readonly T[], now: number, max = MARK_SHOW, mergeM = MARK_MERGE_M): (T & { count: number })[] {
  const groups: (T & { count: number })[] = [];
  for (const c of [...cands].sort((a, b) => b.at - a.at)) {
    const g = groups.find((k) => k.line === c.line && Math.hypot(k.x - c.x, k.z - c.z) <= mergeM);
    if (g) g.count++;
    else groups.push({ ...c, count: 1 });
  }
  const score = (k: MarkCand) => (k.squad ? 0 : 1e6) + k.distM + ((now - k.at) / 1000) * 10;
  return groups.sort((a, b) => score(a) - score(b)).slice(0, max);
}

// ---------------------------------------------------------------- voice

export type VoiceId = 'm1' | 'f1';
export const VOICE_KEY = 'rw.voice';
const VOICES = new Set(RADIO.voices.map((v) => v.id));

/** a voice from a player id when none was chosen (stable per id: about half of each) */
export function voiceOfId(id: number | string): VoiceId {
  let h = 0;
  if (typeof id === 'string') {
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0; // FNV-1a step
  } else h = id >>> 0;
  // a small integer hash (Murmur3's finaliser) so neighbouring ids do not alternate in lockstep
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h & 1 ? 'f1' : 'm1';
}

/** the voice a player chose in 設定 (localStorage rw.voice), or null when never chosen */
export function savedVoice(store: KeyValue | null): VoiceId | null {
  const v = store?.get(VOICE_KEY);
  return v && VOICES.has(v) ? (v as VoiceId) : null;
}

export function saveVoice(store: KeyValue | null, v: VoiceId): void {
  store?.set(VOICE_KEY, v);
}

/** my voice: the saved choice, else one from my id, saved so the lobby and every match agree from then on */
export function myVoice(store: KeyValue | null, id: number | string): VoiceId {
  const v = savedVoice(store);
  if (v) return v;
  const d = voiceOfId(id);
  saveVoice(store, d);
  return d;
}

/** the voice a line is spoken in: the sender's (sent with the line) or one from its id */
export function lineVoice(from: number, voice: unknown): VoiceId {
  return typeof voice === 'string' && VOICES.has(voice) ? (voice as VoiceId) : voiceOfId(from);
}

/** the voice file of a line */
export const voiceUrl = (voice: VoiceId, line: string, base = import.meta.env.BASE_URL): string => `${base}audio/voice/${voice}/${line}.ogg`;
