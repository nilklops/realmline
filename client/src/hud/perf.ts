// The performance overlay (spec "Graphics quality", "transport"): fps, frame time p50/p95 over the last 5 s,
// ping and the transport (WT / WS), so a phone player can report numbers. On with ?perf, with the stored
// setting (ryoiki.perf = 1), or from the war's ≡ menu / the town's settings. A frame costs two array pushes;
// the text is written at most twice a second, and only while shown.
import { QUALITY_LABEL, type Quality } from '../quality';

export const PERF_WINDOW_MS = 5000;
export const PERF_KEY = 'ryoiki.perf';
/** the overlay's text is rewritten this often (ms) */
const WRITE_MS = 500;

/** frame intervals over the last PERF_WINDOW_MS */
export class FrameWindow {
  private ends: number[] = [];
  private durs: number[] = [];
  private head = 0;
  private last = NaN;

  /** a frame at `now` (performance.now); the first one only starts the clock */
  frame(now: number): void {
    if (Number.isFinite(this.last)) {
      this.ends.push(now);
      this.durs.push(now - this.last);
    }
    this.last = now;
    const cut = now - PERF_WINDOW_MS;
    while (this.head < this.ends.length && this.ends[this.head] <= cut) this.head++;
    if (this.head > 512) {
      this.ends = this.ends.slice(this.head);
      this.durs = this.durs.slice(this.head);
      this.head = 0;
    }
  }

  /** frames counted, frames per second over their span, nearest-rank p50 / p95 of their intervals (ms) */
  stats(): { n: number; fps: number; p50: number; p95: number } {
    const n = this.ends.length - this.head;
    if (n <= 0) return { n: 0, fps: 0, p50: 0, p95: 0 };
    const d = this.durs.slice(this.head).sort((a, b) => a - b);
    const span = this.ends[this.ends.length - 1] - (this.ends[this.head] - this.durs[this.head]);
    const rank = (p: number) => d[Math.max(0, Math.ceil(p * n) - 1)];
    return { n, fps: span > 0 ? (n * 1000) / span : 0, p50: rank(0.5), p95: rank(0.95) };
  }
}

/**
 * Ping as the input round trip: an input record sent → the first snapshot acknowledging it (it includes the
 * server's tick and the wait for its next snapshot, so it reads a little higher than a bare network ping).
 * The median of the last 15 samples.
 */
export class PingMeter {
  private readonly sentAt = new Map<number, number>();
  private readonly samples: number[] = [];
  private lastAck = -1;

  /** a new session: its input numbers start again */
  reset(): void {
    this.sentAt.clear();
    this.samples.length = 0;
    this.lastAck = -1;
  }

  sent(seq: number, now: number): void {
    this.sentAt.set(seq, now);
    if (this.sentAt.size > 256) this.sentAt.delete(this.sentAt.keys().next().value!);
  }

  acked(ack: number, now: number): void {
    if (ack <= this.lastAck) return;
    this.lastAck = ack;
    const t = this.sentAt.get(ack);
    for (const k of this.sentAt.keys()) if (k <= ack) this.sentAt.delete(k);
    if (t === undefined) return;
    this.samples.push(now - t);
    if (this.samples.length > 15) this.samples.shift();
  }

  /** the median round trip (ms), null before the first */
  ms(): number | null {
    if (!this.samples.length) return null;
    const s = [...this.samples].sort((a, b) => a - b);
    return s[Math.floor((s.length - 1) / 2)];
  }
}

/** ?perf in the page's query, or the stored setting */
export function perfWanted(search: string, read: (k: string) => string | null = (k) => localStorage.getItem(k)): boolean {
  if (new URLSearchParams(search).has('perf')) return true;
  try {
    return read(PERF_KEY) === '1';
  } catch {
    return false;
  }
}

export function savePerf(on: boolean, write: (k: string, v: string) => void = (k, v) => localStorage.setItem(k, v)): void {
  try {
    write(PERF_KEY, on ? '1' : '0');
  } catch {
    /* private mode: not remembered */
  }
}

export interface PerfSource {
  ping: PingMeter;
  transport: () => 'WT' | 'WS';
  /** the quality preset shown after the transport (absent: not shown) */
  quality?: () => Quality;
  /**
   * the bottom (px, in the parent's box) of the HUD it must stay under, or null when that is hidden. The war's
   * top-left region (buff chips + economy line) grows downward past the CSS top, so the overlay follows it.
   */
  under?: () => number | null;
}

/** the CSS top (kit.css .perf-ov): clear of the ≡ button */
export const PERF_TOP_PX = 52;

export class PerfOverlay {
  readonly frames = new FrameWindow();
  private readonly root: HTMLElement;
  private shown = false;
  private wroteAt = -Infinity;

  constructor(parent: HTMLElement, private readonly src: PerfSource) {
    this.root = parent.ownerDocument.createElement('div');
    this.root.className = 'perf-ov';
    parent.appendChild(this.root);
  }

  get on(): boolean {
    return this.shown;
  }

  /** show / hide (no argument: flip) */
  toggle(on = !this.shown): void {
    this.shown = on;
    this.root.classList.toggle('on', on);
    this.wroteAt = -Infinity;
  }

  /** once per drawn frame */
  frame(now: number): void {
    this.frames.frame(now);
    if (!this.shown || now - this.wroteAt < WRITE_MS) return;
    this.wroteAt = now;
    if (this.src.under) {
      const b = this.src.under();
      this.root.style.top = b === null ? '' : `${Math.max(PERF_TOP_PX, Math.ceil(b) + 4)}px`;
    }
    const s = this.frames.stats(), ping = this.src.ping.ms();
    const q = this.src.quality ? `　画質${QUALITY_LABEL[this.src.quality()]}` : '';
    this.root.textContent = `${Math.round(s.fps)} fps　${s.p50.toFixed(1)} / ${s.p95.toFixed(1)} ms　ping ${ping === null ? '—' : `${Math.round(ping)} ms`}　${this.src.transport()}${q}`;
  }

  dispose(): void {
    this.root.remove();
  }
}
