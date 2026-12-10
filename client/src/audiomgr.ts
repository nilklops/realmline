// The app-level audio manager: one AudioContext for the whole page (lobby and every match), made and resumed on
// the first user gesture (autoplay policy), with buses master → {sfx, music, ambience, voice (team radio)}. The volumes (SFX — which the
// ambience follows — and music; 0 = music off) and the mute (K: everything) are remembered in localStorage.
// Decoded files are cached by URL. Only the files shipped under public/audio (__AUDIO_FILES__, listed at build
// time) are fetched: any other /audio/ URL is missing at once, with no request (a fork without the audio files gets
// the synthesised SFX and no music, ambience or voices, and no 404s); a shipped file that fails is logged once.
// playFile is the hook for file-based one-shot SFX: per-id voice caps (VoicePool) on the sfx bus.
import { type AudioCtxLike, type KeyValue, VoicePool, browserStore } from './audio';

export type Bus = 'sfx' | 'music' | 'amb' | 'voice';

/** what the manager needs of a context besides the recipes' parts */
export interface ManagerCtx extends AudioCtxLike {
  decodeAudioData(data: ArrayBuffer): Promise<AudioBuffer>;
}

export type Fetcher = (url: string) => Promise<ArrayBuffer | null>;

const browserFetch: Fetcher = async (url) => {
  const r = await fetch(url);
  return r.ok ? r.arrayBuffer() : null;
};

export const SFX_VOL_KEY = 'rw.sfx.volume', MUTE_KEY = 'rw.sfx.muted', MUSIC_VOL_KEY = 'rw.music.volume', VOICE_VOL_KEY = 'rw.voice.volume';
export const MASTER_VOL_KEY = 'rw.master.volume', AMB_VOL_KEY = 'rw.amb.volume';
/** the team radio's voices: the files are loud (-16 LUFS, shouted), so they start at half */
export const VOICE_VOL_DEFAULT = 0.5;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** the shipped audio files (paths under public/audio) */
const SHIPPED: ReadonlySet<string> = new Set(typeof __AUDIO_FILES__ === 'undefined' ? [] : __AUDIO_FILES__);

/**
 * Whether url may be fetched: anything outside /audio/ yes; an /audio/ file only when it is shipped
 * (files: the shipped list, default the build's).
 */
export function audioShipped(url: string, files: ReadonlySet<string> = SHIPPED): boolean {
  const path = url.split(/[?#]/)[0];
  const i = path.lastIndexOf('/audio/');
  return i < 0 || files.has(path.slice(i + 7));
}

export class AudioManager {
  ctx: ManagerCtx | null = null;
  private masterGain: GainNode | null = null;
  private readonly buses = new Map<Bus, GainNode>();
  private readonly buffers = new Map<string, AudioBuffer | null>();
  private readonly loading = new Map<string, Promise<AudioBuffer | null>>();
  private readonly logged = new Set<string>();
  private readonly pools = new Map<string, VoicePool>();
  sfxVolume: number;
  musicVolume: number;
  /** the team radio's voice lines (0..1) */
  voiceVolume: number;
  /** everything (0..1), under the mute */
  masterVolume: number;
  /** the ambience bed (wind, distant battle; 0..1) */
  ambVolume: number;
  muted: boolean;
  /** called after a volume or mute change (the HUD's sliders follow) */
  readonly listeners = new Set<() => void>();

  constructor(
    private readonly make: () => ManagerCtx,
    private readonly store: KeyValue | null = browserStore,
    private readonly fetcher: Fetcher = browserFetch,
    defaults: { sfx: number; music: number } = { sfx: 0.5, music: 0.5 },
    /** the URLs this manager may fetch (default: audioShipped) */
    private readonly shipped: (url: string) => boolean = audioShipped,
  ) {
    const num = (k: string, d: number) => {
      const s = store?.get(k), v = Number(s);
      return s != null && Number.isFinite(v) ? clamp01(v) : d;
    };
    this.sfxVolume = num(SFX_VOL_KEY, defaults.sfx);
    this.musicVolume = num(MUSIC_VOL_KEY, defaults.music);
    this.voiceVolume = num(VOICE_VOL_KEY, VOICE_VOL_DEFAULT);
    this.masterVolume = num(MASTER_VOL_KEY, 1);
    this.ambVolume = num(AMB_VOL_KEY, this.sfxVolume); // before its own slider the ambience followed the SFX
    this.muted = store?.get(MUTE_KEY) === '1';
  }

  get ready(): boolean {
    return !!this.ctx;
  }

  /** called from a user gesture: makes (once) and resumes the context and its buses */
  unlock(): void {
    if (!this.ctx) {
      try {
        this.ctx = this.make();
      } catch {
        return; // no Web Audio: stay silent
      }
      this.masterGain = this.ctx.createGain();
      this.masterGain.connect(this.ctx.destination);
      for (const b of ['sfx', 'music', 'amb', 'voice'] as Bus[]) {
        const g = this.ctx.createGain();
        g.connect(this.masterGain);
        this.buses.set(b, g);
      }
      this.apply();
      for (const f of this.unlockHooks) f();
    }
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
  }

  private readonly unlockHooks = new Set<() => void>();
  /** f runs when the context is made (at once when it exists); returns the unsubscribe */
  onUnlock(f: () => void): () => void {
    this.unlockHooks.add(f);
    if (this.ctx) f();
    return () => this.unlockHooks.delete(f);
  }

  /** unlocks on the first pointer or key press on target */
  listen(target: EventTarget): () => void {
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

  /** the master gain (after the mute), e.g. to tap the whole mix */
  master(): GainNode | null {
    return this.masterGain;
  }

  bus(b: Bus): GainNode | null {
    return this.buses.get(b) ?? null;
  }

  setSfxVolume(v: number): void {
    this.sfxVolume = clamp01(v);
    this.store?.set(SFX_VOL_KEY, String(this.sfxVolume));
    this.apply();
  }

  setMusicVolume(v: number): void {
    this.musicVolume = clamp01(v);
    this.store?.set(MUSIC_VOL_KEY, String(this.musicVolume));
    this.apply();
  }

  setVoiceVolume(v: number): void {
    this.voiceVolume = clamp01(v);
    this.store?.set(VOICE_VOL_KEY, String(this.voiceVolume));
    this.apply();
  }

  setMasterVolume(v: number): void {
    this.masterVolume = clamp01(v);
    this.store?.set(MASTER_VOL_KEY, String(this.masterVolume));
    this.apply();
  }

  setAmbVolume(v: number): void {
    this.ambVolume = clamp01(v);
    this.store?.set(AMB_VOL_KEY, String(this.ambVolume));
    this.apply();
  }

  /** flips the mute of everything; returns the new state */
  toggleMute(): boolean {
    this.muted = !this.muted;
    this.store?.set(MUTE_KEY, this.muted ? '1' : '0');
    this.apply();
    return this.muted;
  }

  /** the gain of a bus now (each has its own slider; the master scales them all) */
  busGain(b: Bus): number {
    return b === 'music' ? this.musicVolume : b === 'voice' ? this.voiceVolume : b === 'amb' ? this.ambVolume : this.sfxVolume;
  }

  private apply(): void {
    const ctx = this.ctx;
    if (ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.masterVolume, ctx.currentTime, 0.02);
      for (const [b, g] of this.buses) g.gain.setTargetAtTime(this.busGain(b), ctx.currentTime, 0.05);
    }
    for (const f of this.listeners) f();
  }

  // ---------------------------------------------------------------- files

  /** the decoded buffer of url when loaded; undefined while not (yet) loaded; null when missing */
  buffer(url: string): AudioBuffer | null | undefined {
    return this.buffers.get(url);
  }

  isLoading(url: string): boolean {
    return this.loading.has(url);
  }

  /** fetches and decodes url once (needs the context); null when missing or undecodable (logged once) */
  load(url: string): Promise<AudioBuffer | null> {
    if (this.buffers.has(url)) return Promise.resolve(this.buffers.get(url)!);
    const p0 = this.loading.get(url);
    if (p0) return p0;
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve(null);
    if (!this.shipped(url)) {
      this.buffers.set(url, null); // not shipped: missing at once, no request
      return Promise.resolve(null);
    }
    const p = (async () => {
      let buf: AudioBuffer | null = null;
      try {
        const data = await this.fetcher(url);
        if (data) buf = await ctx.decodeAudioData(data);
      } catch {
        buf = null;
      }
      if (!buf && !this.logged.has(url)) {
        this.logged.add(url);
        console.info(`audio: ${url} is missing or cannot be decoded; skipped`);
      }
      this.buffers.set(url, buf);
      this.loading.delete(url);
      return buf;
    })();
    this.loading.set(url, p);
    return p;
  }

  /**
   * A file-based one-shot on a bus: at most cap voices of the same id at once (a new one cuts the one that ends
   * first). False when locked, muted, not loaded (it starts loading) or missing.
   */
  playFile(id: string, url: string, o: { bus?: Bus; gain?: number; pan?: number; delayS?: number; cap?: number; rate?: number } = {}): boolean {
    const ctx = this.ctx, out = this.bus(o.bus ?? 'sfx');
    if (!ctx || !out || this.muted) return false;
    const buf = this.buffers.get(url);
    if (buf === undefined) {
      void this.load(url);
      return false;
    }
    if (!buf) return false;
    let pool = this.pools.get(id);
    if (!pool) this.pools.set(id, (pool = new VoicePool(Math.max(1, o.cap ?? 4))));
    const t = ctx.currentTime + Math.max(0, Math.min(1, o.delayS ?? 0));
    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (o.rate) src.playbackRate.value = o.rate;
    const g = ctx.createGain();
    g.gain.value = o.gain ?? 1;
    const p = ctx.createStereoPanner();
    p.pan.value = o.pan ?? 0;
    src.connect(g);
    g.connect(p);
    p.connect(out);
    src.start(t);
    pool.take(ctx.currentTime, t + buf.duration / (o.rate || 1), () => {
      try { src.stop(); } catch { /* ended */ }
    });
    return true;
  }
}
