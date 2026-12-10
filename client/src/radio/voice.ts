// The team radio's voice lines on the audio manager's 'voice' bus: not positional (it is a radio), through a
// light band-pass so it reads as a radio over the battle, one at a time (VOICE_CAP; which lines get a voice at all
// is the controller's VoiceGate, radio.ts: a line it lets replace another stops the playing one). A line's file loads on first use and still plays if it arrives within VOICE_LATE_MS;
// a missing file is skipped (the cut-in still shows).
import type { AudioManager } from '../audiomgr';

export const VOICE_CAP = 1;
/** a line whose file was still loading plays only if it is ready within this (ms); later it would be stale */
export const VOICE_LATE_MS = 1200;

interface Playing { started: number; stop(): void }

/** the playing voices' bookkeeping: the oldest goes when a new one would pass the cap (pure; tests) */
export class VoiceSlots {
  private list: Playing[] = [];
  constructor(readonly cap = VOICE_CAP) {}

  /** adds a voice, stopping the oldest ones over the cap */
  add(p: Playing): void {
    while (this.list.length >= this.cap) this.list.shift()!.stop();
    this.list.push(p);
  }

  /** stops every voice */
  stopAll(): void {
    for (const p of this.list.splice(0)) p.stop();
  }

  remove(p: Playing): void {
    const i = this.list.indexOf(p);
    if (i >= 0) this.list.splice(i, 1);
  }

  get size(): number {
    return this.list.length;
  }
}

export class RadioVoice {
  private readonly slots = new VoiceSlots();
  private filter: AudioNode | null = null;

  constructor(private readonly mgr: AudioManager, private readonly clock: () => number = () => performance.now()) {}

  /** the band-pass in front of the voice bus (made once the context exists) */
  private input(): AudioNode | null {
    const ctx = this.mgr.ctx, bus = this.mgr.bus('voice');
    if (!ctx || !bus) return null;
    if (!this.filter) {
      try {
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 280;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 4200;
        hp.connect(lp);
        lp.connect(bus);
        this.filter = hp;
      } catch {
        this.filter = bus;
      }
    }
    return this.filter;
  }

  /** stops the line playing (a more important one replaces it) */
  stop(): void {
    this.slots.stopAll();
  }

  /** speaks url (a radio line); its length in ms, 0 when there is no audio or the file is missing */
  async play(url: string): Promise<number> {
    const asked = this.clock();
    if (!this.mgr.ctx || this.mgr.muted) return 0;
    const buf = this.mgr.buffer(url) ?? (await this.mgr.load(url));
    if (!buf || this.clock() - asked > VOICE_LATE_MS) return 0;
    const ctx = this.mgr.ctx, out = this.input();
    if (!ctx || !out || this.mgr.muted) return 0;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(out);
    const p: Playing = {
      started: ctx.currentTime,
      stop: () => {
        try { src.stop(); } catch { /* ended */ }
      },
    };
    src.onended = () => this.slots.remove(p);
    this.slots.add(p);
    src.start();
    return buf.duration * 1000;
  }

  /** warms the cache (the context must exist): the first line then plays at once */
  preload(urls: string[]): void {
    if (!this.mgr.ctx) return;
    for (const u of urls) if (this.mgr.buffer(u) === undefined) void this.mgr.load(u);
  }
}
