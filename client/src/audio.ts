// Sound effects: the generated files (public/audio/sfx/<id>_<n>.ogg, a random variant per play — not the same
// one twice in a row — with a little pitch and gain jitter, per-id voice caps) on the app AudioManager's sfx bus;
// the procedural recipes (Task 40: oscillators and one shared noise buffer) stand in while a file loads or when it
// is missing, and for a standalone Sfx (no manager). Silent until the first user gesture (autoplay policy); at most FXT.audio.voices
// sounds at once (a new one cuts the one that ends first); a master volume (remembered) and a mute toggle.
// Others' sounds are panned and attenuated by where they are relative to the camera (spatial).
import type { Element } from './elemfx';
import { FXT } from './master';
import type { AudioManager } from './audiomgr';

const AU = FXT.audio;

export const SFX_NAMES = [
  'hit0', 'hit1', 'hit2', 'kill', 'hurt', 'step', 'impact', 'death',
  'cast_fire', 'cast_ice', 'cast_thunder', 'cast_bow', 'cast_blade', 'cast_poison', 'cast_dark', 'cast_arcane',
  // M14 horses: a hoof strike (a hollow knock on the ground), the horse called (a whistle and a snort), its fall
  'hoof', 'horse_call', 'horse_fall',
  // the generated-file pass: a blocked / shield-guarded hit, element landings, a mining strike, a building done, UI
  'block', 'impact_fire', 'impact_ice', 'impact_thunder', 'mine', 'build', 'ui_click',
] as const;
export type SfxName = (typeof SFX_NAMES)[number];

/** the files of each sound: public/audio/sfx/<id>_1..n.ogg */
export const SFX_VARIANTS: Record<SfxName, number> = {
  hit0: 3, hit1: 3, hit2: 3, block: 2, hurt: 2, kill: 2, death: 2, impact: 2, step: 4, hoof: 3, horse_call: 1, horse_fall: 1,
  cast_fire: 2, cast_ice: 2, cast_thunder: 2, cast_bow: 2, cast_blade: 2, cast_poison: 2, cast_dark: 2, cast_arcane: 2,
  impact_fire: 2, impact_ice: 2, impact_thunder: 2, mine: 3, build: 2, ui_click: 1,
};
export const sfxUrl = (name: SfxName, variant: number): string => `/audio/sfx/${name}_${variant}.ogg`;

/** a variant 1..n at random, not `last` when there is another */
export function pickVariant(n: number, last: number, rand: () => number = Math.random): number {
  if (n <= 1) return 1;
  if (!(last >= 1 && last <= n)) return 1 + Math.min(n - 1, Math.floor(rand() * n));
  const k = 1 + Math.min(n - 2, Math.floor(rand() * (n - 1)));
  return k >= last ? k + 1 : k;
}

/** the landing sound of an element (barrages, shots): fire, ice and thunder have their own, the rest the generic one */
export function impactSound(e: Element | undefined): SfxName {
  return e === 'fire' ? 'impact_fire' : e === 'ice' ? 'impact_ice' : e === 'thunder' ? 'impact_thunder' : 'impact';
}

/** the cast-start sound of an element: fire whoosh, ice chime, thunder crack, bow twang, blade swish, … */
export function castSound(e: Element): SfxName {
  switch (e) {
    case 'fire': return 'cast_fire';
    case 'ice': return 'cast_ice';
    case 'thunder': return 'cast_thunder';
    case 'arrow': return 'cast_bow';
    case 'martial': return 'cast_blade';
    case 'poison': return 'cast_poison';
    case 'dark': return 'cast_dark';
    default: return 'cast_arcane';
  }
}

/**
 * Pan and gain of a sound at (dx, dz) from the listener, who looks along (fx, fz): full volume within ref_m,
 * then falling (1 − (d − ref)/(max − ref))² to silence at max_m; pan = the sideways share (−1 left … 1 right).
 * Writes into out (no allocation) and returns it.
 */
export function spatial(dx: number, dz: number, fx: number, fz: number, out: { pan: number; gain: number }): { pan: number; gain: number } {
  const d = Math.hypot(dx, dz);
  const k = Math.min(1, Math.max(0, (d - AU.ref_m) / (AU.max_m - AU.ref_m)));
  out.gain = d >= AU.max_m ? 0 : (1 - k) * (1 - k);
  const fl = Math.hypot(fx, fz) || 1;
  out.pan = d < 1e-6 ? 0 : Math.max(-1, Math.min(1, (dx * -fz + dz * fx) / fl / d)) * 0.85;
  return out;
}

/** Fixed voice slots: each holds when its sound ends and how to cut it. */
export class VoicePool {
  private readonly ends: Float64Array;
  private readonly stops: ((() => void) | null)[];

  constructor(readonly cap: number) {
    this.ends = new Float64Array(cap).fill(-Infinity);
    this.stops = new Array(cap).fill(null);
  }

  /** a slot for a sound from now to end: a free one, else the one that ends first (its sound is cut) */
  take(now: number, end: number, stop: () => void): number {
    let best = 0;
    for (let i = 0; i < this.cap; i++) {
      if (this.ends[i] <= now) { best = i; break; }
      if (this.ends[i] < this.ends[best]) best = i;
    }
    if (this.ends[best] > now) this.stops[best]?.();
    this.ends[best] = end;
    this.stops[best] = stop;
    return best;
  }

  active(now: number): number {
    let n = 0;
    for (let i = 0; i < this.cap; i++) if (this.ends[i] > now) n++;
    return n;
  }
}

/** the parts of AudioContext the recipes use (a test passes a mock) */
export interface AudioCtxLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly state: string;
  readonly destination: AudioNode;
  resume(): Promise<void>;
  createGain(): GainNode;
  createStereoPanner(): StereoPannerNode;
  createBiquadFilter(): BiquadFilterNode;
  createOscillator(): OscillatorNode;
  createBufferSource(): AudioBufferSourceNode;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
}

export interface KeyValue { get(k: string): string | null; set(k: string, v: string): void }

/** localStorage, or nothing when it is blocked */
export const browserStore: KeyValue = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode: not remembered */ } },
};

const VOL_KEY = 'rw.sfx.volume', MUTE_KEY = 'rw.sfx.muted';
/** the master gain at volume 1 */
const MASTER_MAX = 0.8;

type Src = AudioScheduledSourceNode;
/** tone(type, f0, f1, dur, peak, attack?) and noise(filter, f0, f1, q, dur, peak, attack?) after (out, srcs, t) */
type ToneArgs = [OscillatorType, number, number, number, number, number?];
type NoiseArgs = [BiquadFilterType, number, number, number, number, number, number?];

export class Sfx {
  private ctx: AudioCtxLike | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private readonly pool = new VoicePool(Math.min(16, AU.voices));
  private vol: number;
  private mute: boolean;
  /** sounds started, for the capture scripts */
  played = 0;

  /**
   * Standalone (make: its own context, its own volume and mute), or on the app's AudioManager (host): the host's
   * context and sfx bus, whose volume and mute are the host's (setVolume / toggleMute go to it).
   */
  constructor(private readonly make: () => AudioCtxLike, private readonly store: KeyValue | null = browserStore, private readonly host: AudioManager | null = null) {
    const v = Number(store?.get(VOL_KEY));
    this.vol = store?.get(VOL_KEY) != null && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : AU.volume;
    this.mute = store?.get(MUTE_KEY) === '1';
  }

  get volume(): number {
    return this.host ? this.host.sfxVolume : this.vol;
  }

  get muted(): boolean {
    return this.host ? this.host.muted : this.mute;
  }

  get ready(): boolean {
    return !!this.ctx;
  }

  /** called from a user gesture: makes (once) and resumes the context */
  unlock(): void {
    if (this.host) {
      this.host.unlock();
      if (!this.host.ctx || this.ctx) return;
      this.ctx = this.host.ctx;
      // the bus carries the volume and mute; this gain is the recipes' level at volume 1
      this.master = this.ctx.createGain();
      this.master.gain.value = MASTER_MAX;
      this.master.connect(this.host.bus('sfx')!);
      this.preload();
    } else if (!this.ctx) {
      try {
        this.ctx = this.make();
      } catch {
        return; // no Web Audio: stay silent
      }
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.applyVolume();
    }
    if (!this.noiseBuf) {
      const n = Math.floor(this.ctx.sampleRate * 0.5);
      this.noiseBuf = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      let s = 12345;
      for (let i = 0; i < n; i++) {
        s = (s * 1103515245 + 12345) >>> 0;
        d[i] = (s / 2 ** 32) * 2 - 1;
      }
    }
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
  }

  /** the game is over: the audio context is closed (a new Sfx makes its own) */
  close(): void {
    const c = this.ctx as (AudioCtxLike & { close?: () => Promise<void> }) | null;
    if (this.host) this.master?.disconnect(); // the app's context stays (the lobby's music)
    else void c?.close?.().catch(() => {});
    this.ctx = null;
    this.master = null;
  }

  /** unlocks on the first pointer or key press on target */
  listen(target: EventTarget): () => void {
    if (this.host) {
      // the app's context may be unlocked already (the lobby's gesture), or later by any gesture
      const unhook = this.host.onUnlock(() => this.unlock());
      return () => unhook();
    }
    const on = () => {
      this.unlock();
      if (this.ready) off();
    };
    const off = () => {
      target.removeEventListener('pointerdown', on);
      target.removeEventListener('keydown', on);
    };
    target.addEventListener('pointerdown', on);
    target.addEventListener('keydown', on);
    return off;
  }

  setVolume(v: number): void {
    if (this.host) return this.host.setSfxVolume(v);
    this.vol = Math.min(1, Math.max(0, v));
    this.store?.set(VOL_KEY, String(this.vol));
    this.applyVolume();
  }

  /** flips mute (the host's: everything); returns the new state */
  toggleMute(): boolean {
    if (this.host) return this.host.toggleMute();
    this.mute = !this.mute;
    this.store?.set(MUTE_KEY, this.mute ? '1' : '0');
    this.applyVolume();
    return this.mute;
  }

  private applyVolume(): void {
    if (this.master && this.ctx && !this.host) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume * MASTER_MAX, this.ctx.currentTime, 0.02);
  }

  voices(): number {
    return this.ctx ? this.pool.active(this.ctx.currentTime) : 0;
  }

  /** the last variant played per sound (no repeat back to back) */
  private readonly lastVariant = new Map<SfxName, number>();
  /** sounds played from files / by the recipe stand-in (capture scripts) */
  fromFile = 0;
  fromRecipe = 0;

  /** loads every sound's files (on the manager, once its context exists) */
  preload(): void {
    const h = this.host;
    if (!h?.ready) return;
    for (const name of SFX_NAMES) for (let v = 1; v <= SFX_VARIANTS[name]; v++) void h.load(sfxUrl(name, v));
  }

  /**
   * On the manager: one of the sound's files (a random variant, pitch ± pitch_jitter, gain ± gain_jitter_db) at
   * gain × its tuned gain, its voices capped per id; false when that variant is not loaded (still loading or missing).
   */
  private playFile(name: SfxName, gain: number, pan: number, delayS: number): boolean {
    const h = this.host!;
    const n = SFX_VARIANTS[name];
    const v = pickVariant(n, this.lastVariant.get(name) ?? 0);
    const url = sfxUrl(name, v);
    if (!h.buffer(url)) {
      if (h.buffer(url) === undefined) void h.load(url);
      return false;
    }
    const T = AU.sfx;
    const db = (Math.random() * 2 - 1) * T.gain_jitter_db;
    const ok = h.playFile(name, url, {
      gain: gain * (T.gain[name] ?? 0.5) * 10 ** (db / 20), pan, delayS, cap: T.cap[name] ?? 4,
      rate: 1 + (Math.random() * 2 - 1) * T.pitch_jitter,
    });
    if (ok) this.lastVariant.set(name, v);
    return ok;
  }

  /** starts a sound at gain (× master) and pan, delayS from now; false when locked, muted or too quiet to hear */
  play(name: SfxName, gain = 1, pan = 0, delayS = 0): boolean {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted || this.volume <= 0 || gain < 0.02) return false;
    if (this.host && this.playFile(name, gain, pan, delayS)) {
      this.fromFile++;
      this.played++;
      return true;
    }
    this.fromRecipe++;
    const t = ctx.currentTime + Math.max(0, Math.min(1, delayS));
    const out = ctx.createGain();
    out.gain.value = gain;
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    out.connect(p);
    p.connect(this.master);
    const srcs: Src[] = [];
    const end = t + this.recipe(name, t, out, srcs);
    this.pool.take(ctx.currentTime, end, () => {
      for (const s of srcs) {
        try { s.stop(); } catch { /* already stopped */ }
      }
    });
    this.played++;
    return true;
  }

  // ---------------------------------------------------------------- recipes

  /** an oscillator gliding f0 → f1 over dur with a fast attack and an exponential decay; returns its end */
  private tone(out: AudioNode, srcs: Src[], t: number, type: OscillatorType, f0: number, f1: number, dur: number, peak: number, attack = 0.004): number {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(out);
    o.start(t);
    o.stop(t + dur + 0.02);
    srcs.push(o);
    return t + dur + 0.02;
  }

  /** filtered noise with the filter swept f0 → f1 over dur; returns its end */
  private noise(out: AudioNode, srcs: Src[], t: number, type: BiquadFilterType, f0: number, f1: number, q: number, dur: number, peak: number, attack = 0.003): number {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    s.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f);
    f.connect(g);
    g.connect(out);
    s.start(t, Math.random() * 0.4);
    s.stop(t + dur + 0.02);
    srcs.push(s);
    return t + dur + 0.02;
  }

  /** schedules the sound into out; returns its length (s) */
  private recipe(name: SfxName, t: number, o: AudioNode, s: Src[]): number {
    let e = t;
    const T = (...a: ToneArgs) => (e = Math.max(e, this.tone(o, s, t, ...a)));
    const Td = (d: number, ...a: ToneArgs) => (e = Math.max(e, this.tone(o, s, t + d, ...a)));
    const N = (...a: NoiseArgs) => (e = Math.max(e, this.noise(o, s, t, ...a)));
    switch (name) {
      case 'hit0': // a light tick
        N('bandpass', 2600, 1300, 1.4, 0.07, 0.5);
        T('sine', 240, 120, 0.08, 0.35);
        break;
      case 'hit1': // a solid smack
        N('bandpass', 1900, 650, 1.1, 0.11, 0.6);
        T('sine', 170, 70, 0.13, 0.55);
        T('square', 950, 520, 0.03, 0.07);
        break;
      case 'hit2': // a heavy crunch
        N('lowpass', 2400, 380, 0.9, 0.22, 0.75);
        T('sine', 125, 42, 0.28, 0.75);
        T('triangle', 420, 150, 0.06, 0.25);
        break;
      case 'kill': // thump + rising two-note chime
        N('lowpass', 2000, 350, 0.9, 0.18, 0.55);
        T('sine', 140, 50, 0.22, 0.6);
        Td(0.05, 'triangle', 880, 880, 0.32, 0.28);
        Td(0.12, 'triangle', 1320, 1320, 0.4, 0.26);
        break;
      case 'hurt': // a dull body blow
        T('sine', 150, 55, 0.2, 0.65);
        N('lowpass', 900, 260, 0.8, 0.16, 0.5);
        T('sawtooth', 95, 60, 0.12, 0.1);
        break;
      case 'step':
        N('lowpass', 520, 240, 0.7, 0.055, 0.3);
        break;
      case 'hoof':
        // a hollow wooden knock: a short low sine thump and a click of filtered noise
        T('sine', 210, 90, 0.07, 0.5, 0.002);
        N('bandpass', 1400, 700, 2.2, 0.035, 0.28);
        break;
      case 'horse_call':
        // a two-note whistle, then a snort (low noise burst)
        T('sine', 1650, 1900, 0.16, 0.16);
        T('sine', 1500, 2300, 0.22, 0.16, 0.01);
        N('lowpass', 900, 300, 0.9, 0.3, 0.35);
        break;
      case 'horse_fall':
        N('lowpass', 900, 160, 0.8, 0.45, 0.6);
        T('sine', 80, 40, 0.4, 0.5);
        T('sawtooth', 620, 300, 0.35, 0.08, 0.02);
        break;
      case 'impact':
      case 'impact_fire':
      case 'impact_ice':
      case 'impact_thunder':
        N('lowpass', 1600, 280, 0.8, 0.22, 0.55);
        T('sine', 95, 48, 0.2, 0.45);
        break;
      case 'block': // a metal clank
        T('square', 1250, 1150, 0.09, 0.12, 0.002);
        T('triangle', 2480, 2300, 0.16, 0.12, 0.002);
        N('bandpass', 3400, 2200, 2.5, 0.06, 0.35);
        break;
      case 'mine': // a pick on stone
        T('triangle', 2100, 1900, 0.12, 0.2, 0.002);
        N('bandpass', 2800, 1600, 1.8, 0.05, 0.35);
        break;
      case 'build': // a structure done: a thump and a rising two-note call
        N('lowpass', 900, 200, 0.8, 0.3, 0.45);
        Td(0.08, 'triangle', 523, 523, 0.35, 0.2);
        Td(0.22, 'triangle', 784, 784, 0.5, 0.2);
        break;
      case 'ui_click':
        T('sine', 1800, 1200, 0.03, 0.12, 0.002);
        break;
      case 'death':
        T('triangle', 330, 85, 0.6, 0.32);
        N('lowpass', 800, 200, 0.7, 0.32, 0.35);
        break;
      case 'cast_fire': // a rising whoosh
        N('bandpass', 280, 1900, 0.8, 0.45, 0.5, 0.12);
        N('lowpass', 400, 160, 0.7, 0.35, 0.25, 0.05);
        break;
      case 'cast_ice': // a glassy chime
        T('sine', 1760, 1760, 0.55, 0.16);
        Td(0.03, 'sine', 2637, 2637, 0.42, 0.11);
        Td(0.06, 'sine', 3520, 3520, 0.3, 0.07);
        N('highpass', 6000, 6000, 0.7, 0.09, 0.1);
        break;
      case 'cast_thunder': // a crack and a rumble
        N('highpass', 2200, 700, 0.7, 0.32, 0.6, 0.002);
        T('sawtooth', 62, 38, 0.38, 0.22, 0.01);
        N('lowpass', 300, 120, 0.8, 0.45, 0.35, 0.02);
        break;
      case 'cast_bow': // the string's twang and snap
        T('triangle', 340, 300, 0.28, 0.35, 0.002);
        T('sawtooth', 680, 600, 0.1, 0.06, 0.002);
        N('bandpass', 3200, 2400, 2, 0.035, 0.35, 0.001);
        break;
      case 'cast_blade': // a swish
        N('bandpass', 1800, 5200, 1.6, 0.17, 0.42, 0.06);
        break;
      case 'cast_poison': // bubbles
        T('sine', 380, 520, 0.07, 0.2);
        Td(0.06, 'sine', 300, 460, 0.07, 0.18);
        Td(0.12, 'sine', 420, 600, 0.07, 0.15);
        break;
      case 'cast_dark':
        T('sine', 110, 70, 0.5, 0.35, 0.1);
        T('triangle', 165, 104, 0.5, 0.15, 0.1);
        break;
      case 'cast_arcane':
        T('sine', 660, 990, 0.34, 0.2, 0.03);
        Td(0.04, 'sine', 990, 1480, 0.3, 0.1, 0.03);
        break;
    }
    return e - t;
  }
}
