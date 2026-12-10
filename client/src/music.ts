// The music and ambience player (Web Audio plumbing for musicdir.ts's decisions). One per page (appAudio): it
// lives on the app-level AudioManager, so the lobby's calm music and a match's share a context. Every tick_ms it
// asks the scene (provider) for the war state, steps the CombatMeter and the MusicDirector and plays what they
// decide: beds on music → bed (ducked under stingers) → each track's fade gain; stingers on the music bus; the
// three ambience loops (gapless: decoded buffers, loop = true) on the ambience bus. Music files load on demand,
// the ambience and stingers ahead (when a battle starts).
import { AudioManager, type ManagerCtx } from './audiomgr';
import { Sfx, browserStore } from './audio';
import { FXT } from './master';
import {
  AMBIENCE, type AmbId, CombatMeter, type DirCmd, type DirInput, type MusicContext, MusicDirector, type MusicTuning, type TrackLib,
  type TrackState, type WarPhase, ambUrl, ambienceTargets, loopBounds, musicUrl,
} from './musicdir';

/** what the scene tells the music each tick */
export interface MusicFeed {
  phase: WarPhase | null;
  remainingS: number;
  won: boolean | null;
  alive: boolean;
  tutFight: boolean;
}

interface Voice { src: AudioBufferSourceNode; gain: GainNode }

export class MusicSystem {
  readonly meter: CombatMeter;
  readonly dir: MusicDirector;
  context: MusicContext = 'off';
  /** the battle scene's state (null outside a battle) */
  provider: (() => MusicFeed) | null = null;
  private bed: GainNode | null = null;
  private cur: Voice | null = null;
  private curId = '';
  private readonly amb = new Map<AmbId, Voice>();
  private ambTargets: Record<AmbId, number> = { field: 0, battle_far: 0, battle_near: 0 };
  private timer = 0;
  private readonly lib: TrackLib;
  ticks = 0;

  constructor(readonly mgr: AudioManager, readonly T: MusicTuning) {
    this.meter = new CombatMeter(T);
    this.dir = new MusicDirector(T);
    const url = (id: string) => musicUrl(id);
    this.lib = {
      state: (id): TrackState => {
        const b = mgr.buffer(url(id));
        return b === undefined ? (mgr.isLoading(url(id)) ? 'loading' : 'idle') : b ? 'ready' : 'missing';
      },
      duration: (id) => mgr.buffer(url(id))?.duration ?? 0,
      // music off: nothing is fetched (the director waits; raising the slider loads them)
      want: (id) => void (mgr.musicVolume > 0 && mgr.ready ? mgr.load(url(id)) : null),
    };
  }

  /** clock (s) for the meter: page time, so hits noted before the context exists count the same */
  static now(): number {
    return performance.now() / 1000;
  }

  start(tickMs = 250): void {
    if (!this.timer) this.timer = window.setInterval(() => this.tick(), tickMs);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = 0;
  }

  setContext(c: MusicContext): void {
    if (c === this.context) return;
    this.context = c;
    this.meter.reset();
    this.tick();
  }

  /** a landed hit d m from me (involved: I dealt or took it) */
  noteHit(d: number, involved: boolean): void {
    this.meter.note(MusicSystem.now(), d, involved);
  }

  tick(): void {
    const ctx = this.mgr.ctx, mb = this.mgr.bus('music');
    if (!ctx || !mb) return;
    this.ticks++;
    if (!this.bed) {
      this.bed = ctx.createGain();
      this.bed.connect(mb);
    }
    const feed = this.provider?.() ?? null;
    this.meter.update(MusicSystem.now(), feed?.alive ?? true);
    const inp: DirInput = {
      context: this.context, combat: this.meter.combat,
      phase: feed?.phase ?? null, remainingS: feed?.remainingS, won: feed?.won ?? null, tutFight: feed?.tutFight ?? false,
    };
    const now = ctx.currentTime;
    for (const c of this.dir.update(now, inp, this.lib)) this.exec(ctx, c);
    this.bed.gain.setTargetAtTime(this.dir.duck(now), now, this.T.duck_s / 3);
    this.ambience(ctx, now);
  }

  private exec(ctx: ManagerCtx, c: DirCmd): void {
    const now = ctx.currentTime;
    if (c.op === 'stinger') {
      const buf = this.mgr.buffer(musicUrl(c.id));
      const mb = this.mgr.bus('music');
      if (!buf || !mb) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = c.gain;
      src.connect(g);
      g.connect(mb);
      src.start(now);
      return;
    }
    // play and stop both fade the current bed out
    if (this.cur) {
      const fade = c.fadeS;
      const { src, gain } = this.cur;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0, now + fade);
      try { src.stop(now + fade + 0.05); } catch { /* ended */ }
      this.cur = null;
      this.curId = '';
    }
    if (c.op === 'play') {
      const buf = this.mgr.buffer(musicUrl(c.id));
      if (!buf || !this.bed) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, now);
      g.gain.linearRampToValueAtTime(c.gain, now + c.fadeS);
      src.connect(g);
      g.connect(this.bed);
      src.start(now);
      const v = { src, gain: g };
      src.onended = () => {
        if (this.cur === v) { this.cur = null; this.curId = ''; }
      };
      this.cur = v;
      this.curId = c.id;
    }
  }

  private ambience(ctx: ManagerCtx, now: number): void {
    const bus = this.mgr.bus('amb');
    if (!bus) return;
    this.ambTargets = ambienceTargets(this.context, this.meter, this.T);
    for (const id of AMBIENCE) {
      const target = this.ambTargets[id];
      let v = this.amb.get(id);
      if (!v) {
        if (target <= 0) continue;
        const buf = this.mgr.buffer(ambUrl(id));
        if (buf === undefined) {
          void this.mgr.load(ambUrl(id));
          continue;
        }
        if (!buf) continue;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const [a, b] = loopBounds(buf.getChannelData(0), buf.sampleRate);
        src.loopStart = a;
        src.loopEnd = b;
        const g = ctx.createGain();
        g.gain.value = 0;
        src.connect(g);
        g.connect(bus);
        // each loop starts at its own random point (the three do not line up)
        src.start(now, a + Math.random() * (b - a));
        this.amb.set(id, (v = { src, gain: g }));
      }
      v.gain.gain.setTargetAtTime(target, now, this.T.amb_tau_s);
    }
  }

  /** the state for the capture scripts (window.__music.snapshot()) */
  snapshot() {
    const ctx = this.mgr.ctx, now = ctx?.currentTime ?? 0;
    const files: Record<string, TrackState> = {};
    for (const id of ['calm1', 'calm2', 'combat1', 'combat2', 'final', 'st_start', 'st_final', 'st_victory', 'st_defeat']) files[id] = this.lib.state(id);
    for (const id of AMBIENCE) {
      const b = this.mgr.buffer(ambUrl(id));
      files[id] = b === undefined ? (this.mgr.isLoading(ambUrl(id)) ? 'loading' : 'idle') : b ? 'ready' : 'missing';
    }
    return {
      ctx: ctx?.state ?? 'none', time: now, ticks: this.ticks, context: this.context,
      playing: this.curId || null,
      dir: this.dir.state(now),
      meter: { combat: this.meter.combat, far: this.meter.far, near: this.meter.near, farHits: this.meter.farHits, nearHits: this.meter.nearHits },
      amb: Object.fromEntries(AMBIENCE.map((id) => [id, { target: this.ambTargets[id], gain: this.amb.get(id)?.gain.gain.value ?? 0, playing: this.amb.has(id) }])),
      volumes: { sfx: this.mgr.sfxVolume, music: this.mgr.musicVolume, muted: this.mgr.muted },
      files,
    };
  }
}

export interface AppAudio {
  mgr: AudioManager;
  music: MusicSystem;
  /** the page's own sounds (menu clicks), on the sfx bus */
  ui: Sfx;
  /** a stream of the master output (capture scripts record it with the canvas); made on demand */
  tap(): MediaStream | null;
}

let app: AppAudio | null = null;

/** the page's audio manager and music (made once; unlocks on the first gesture) */
export function appAudio(): AppAudio {
  if (!app) {
    const AU = FXT.audio;
    const mgr = new AudioManager(() => new AudioContext() as unknown as ManagerCtx, browserStore, undefined, { sfx: AU.volume, music: AU.music.volume });
    const music = new MusicSystem(mgr, AU.music);
    mgr.listen(document);
    // the first tick right at the gesture (not up to tick_ms later)
    mgr.onUnlock(() => music.tick());
    music.start(AU.music.tick_ms);
    const ui = new Sfx(() => new AudioContext(), browserStore, mgr);
    ui.listen(document);
    let tapped: MediaStream | null = null;
    const tap = () => {
      if (!tapped && mgr.ctx) {
        const c = mgr.ctx as unknown as AudioContext;
        const dest = c.createMediaStreamDestination();
        mgr.master()?.connect(dest);
        tapped = dest.stream;
      }
      return tapped;
    };
    app = { mgr, music, ui, tap };
    const w = window as unknown as { __music?: MusicSystem; __audio?: AppAudio };
    w.__music = music;
    w.__audio = app;
  }
  return app;
}
