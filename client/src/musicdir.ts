// The adaptive music director (pure: no Web Audio here; music.ts plays what it decides). Wars last 10+ minutes, so
// music is not loud all the time:
//   - most of the time only ambience (the field loop) and a quiet calm bed (no drums);
//   - while I am in combat (I hit or was hit lately, or enough fighting close to me) the bed crossfades to a
//     combat track; when combat ends (or I die) it fades back to calm after a few seconds (CombatMeter's hysteresis);
//   - the full-energy `final` track only in a war's last final_s seconds, and only while in combat then;
//   - short stingers at war start, final_s left, victory and defeat; the bed is ducked under a stinger;
//   - after a track ends, gap_s of ambience-only silence, then the next track of the category (rotated: not the
//     same one back to back when there is another).
// The ambience levels: field always in a battle; battle_far by the hits within far_m lately, battle_near by the hits
// within near_m.

export type MusicCat = 'calm' | 'combat' | 'final';
export type MusicContext = 'off' | 'lobby' | 'battle' | 'tutorial';
export type WarPhase = 'queue' | 'preparation' | 'active' | 'resolution';
export type StingerId = 'st_start' | 'st_final' | 'st_victory' | 'st_defeat';

export interface MusicTuning {
  /** the bed's gain per category (× the music volume); a stinger's; the bed under a stinger */
  calm_gain: number; combat_gain: number; final_gain: number; stinger_gain: number; duck_gain: number;
  /** fade in of a track after silence; the crossfade between categories; a stop's fade out (s) */
  fade_in_s: number; xfade_s: number; fade_out_s: number; duck_s: number;
  /** ambience-only silence after a track ends [min, max] (s); before the first track of a scene */
  gap_s: [number, number]; combat_gap_s: [number, number]; start_gap_s: number;
  /** the final track's window: the last final_s of an active war (s) */
  final_s: number;
  /** combat: I hit / was hit within involve_s; or near_hits hits within near_m in window_s; leaves after exit_s calm */
  involve_s: number; window_s: number; near_m: number; far_m: number; near_hits: number; exit_s: number;
  /** ambience: field's gain; far / near loops at full when far_full / near_full hits in window_s; their fade (s) */
  field_gain: number; far_gain: number; near_gain: number; far_full: number; near_full: number; amb_tau_s: number;
  /** the tutorial's final fight chapter may use the combat track */
  tutorial_combat: boolean;
}

export const TRACKS: Record<MusicCat, readonly string[]> = {
  calm: ['calm1', 'calm2'],
  combat: ['combat1', 'combat2'],
  final: ['final'],
};
export const STINGERS: readonly StingerId[] = ['st_start', 'st_final', 'st_victory', 'st_defeat'];
export const AMBIENCE = ['field', 'battle_far', 'battle_near'] as const;
export type AmbId = (typeof AMBIENCE)[number];

export const musicUrl = (id: string): string => `/audio/music/${id}.mp3`;
export const ambUrl = (id: AmbId): string => `/audio/amb/${id}.ogg`;

const RANK: Record<MusicCat, number> = { calm: 0, combat: 1, final: 2 };

// ---------------------------------------------------------------- combat meter

/**
 * How much fighting there is around me: hits are noted with their distance from me (involved: I dealt or took
 * it). combat (with hysteresis), and the far / near levels 0..1 for the ambience.
 */
export class CombatMeter {
  /** recent hits: time (s) and distance (m), oldest first */
  private readonly ts: number[] = [];
  private readonly ds: number[] = [];
  private involvedAt = -Infinity;
  private calmSince = -Infinity;
  combat = false;
  far = 0;
  near = 0;
  nearHits = 0;
  farHits = 0;

  constructor(private readonly T: Pick<MusicTuning, 'involve_s' | 'window_s' | 'near_m' | 'far_m' | 'near_hits' | 'exit_s' | 'far_full' | 'near_full'>) {}

  /** a landed hit d m from me at now (s); involved: mine or on me */
  note(now: number, d: number, involved: boolean): void {
    if (involved) this.involvedAt = now;
    if (d <= this.T.far_m) {
      this.ts.push(now);
      this.ds.push(d);
      if (this.ts.length > 512) { this.ts.shift(); this.ds.shift(); }
    }
  }

  reset(): void {
    this.ts.length = this.ds.length = 0;
    this.involvedAt = this.calmSince = -Infinity;
    this.combat = false;
    this.far = this.near = this.nearHits = this.farHits = 0;
  }

  /** updates combat and the levels at now; dead: no combat of mine (it fades out after exit_s) */
  update(now: number, alive: boolean): this {
    const T = this.T;
    while (this.ts.length && this.ts[0] < now - T.window_s) { this.ts.shift(); this.ds.shift(); }
    let near = 0;
    for (const d of this.ds) if (d <= T.near_m) near++;
    this.nearHits = near;
    this.farHits = this.ts.length;
    this.near = Math.min(1, near / Math.max(1, T.near_full));
    this.far = Math.min(1, this.ts.length / Math.max(1, T.far_full));
    const raw = alive && (now - this.involvedAt <= T.involve_s || near >= T.near_hits);
    if (raw) {
      this.combat = true;
      this.calmSince = -Infinity;
    } else if (this.combat) {
      if (!Number.isFinite(this.calmSince)) this.calmSince = now;
      if (now - this.calmSince >= T.exit_s) this.combat = false;
    }
    return this;
  }
}

// ---------------------------------------------------------------- track library (what music.ts has loaded)

export type TrackState = 'idle' | 'loading' | 'ready' | 'missing';
export interface TrackLib {
  state(id: string): TrackState;
  /** length (s) of a ready track */
  duration(id: string): number;
  /** start loading id (no-op when loading, ready or missing) */
  want(id: string): void;
}

/**
 * The next track of a category: a ready one, not `last` when another is ready (rotation); null while none is
 * ready (the idle ones are asked for). Missing ones are skipped.
 */
export function pickTrack(ids: readonly string[], last: string | null, lib: TrackLib, rand: () => number): string | null {
  const ready: string[] = [];
  for (const id of ids) {
    const s = lib.state(id);
    if (s === 'idle') lib.want(id);
    else if (s === 'ready') ready.push(id);
  }
  if (!ready.length) return null;
  const fresh = ready.length > 1 ? ready.filter((id) => id !== last) : ready;
  return fresh[Math.min(fresh.length - 1, Math.floor(rand() * fresh.length))];
}

// ---------------------------------------------------------------- director

export interface DirInput {
  context: MusicContext;
  /** the war's phase (battle), and the seconds left in it */
  phase?: WarPhase | null;
  remainingS?: number;
  /** the CombatMeter's combat */
  combat: boolean;
  /** resolution: did my side win (null: a draw / unknown) */
  won?: boolean | null;
  /** tutorial: the final fight chapter */
  tutFight?: boolean;
}

export type DirCmd =
  | { op: 'play'; id: string; cat: MusicCat; fadeS: number; gain: number }
  | { op: 'stop'; fadeS: number }
  | { op: 'stinger'; id: StingerId; gain: number };

export interface DirState {
  context: MusicContext;
  want: MusicCat | null;
  cur: { id: string; cat: MusicCat; end: number } | null;
  gap: { cat: MusicCat; until: number } | null;
  stingerUntil: number;
  duck: number;
  stingers: StingerId[];
}

export class MusicDirector {
  private context: MusicContext = 'off';
  private cur: { id: string; cat: MusicCat; end: number } | null = null;
  private gap: { cat: MusicCat; until: number } | null = null;
  private last: Record<MusicCat, string | null> = { calm: null, combat: null, final: null };
  private phase: WarPhase | null = null;
  private remaining = Infinity;
  private resultDone = false;
  private stingerUntil = -Infinity;
  private want: MusicCat | null = null;
  /** the stingers fired (for the debug hook and tests) */
  readonly stingers: StingerId[] = [];

  constructor(private readonly T: MusicTuning, private readonly rand: () => number = Math.random) {}

  /** the music category wanted now (null: no music) */
  desired(inp: DirInput): MusicCat | null {
    switch (inp.context) {
      case 'off': return null;
      case 'lobby': return 'calm';
      case 'tutorial': return this.T.tutorial_combat && inp.tutFight && inp.combat ? 'combat' : 'calm';
      case 'battle': {
        if (inp.phase === 'resolution') return 'calm';
        if (!inp.combat) return 'calm';
        const finalWindow = inp.phase === 'active' && (inp.remainingS ?? Infinity) <= this.T.final_s;
        return finalWindow ? 'final' : 'combat';
      }
    }
  }

  private gainOf(cat: MusicCat): number {
    return cat === 'calm' ? this.T.calm_gain : cat === 'combat' ? this.T.combat_gain : this.T.final_gain;
  }

  private gapLen(cat: MusicCat): number {
    const [a, b] = cat === 'calm' ? this.T.gap_s : this.T.combat_gap_s;
    return a + (b - a) * this.rand();
  }

  private stinger(now: number, id: StingerId, lib: TrackLib, out: DirCmd[]): void {
    this.stingers.push(id);
    if (lib.state(id) !== 'ready') return; // not loaded in time: skipped (they are preloaded with the battle)
    out.push({ op: 'stinger', id, gain: this.T.stinger_gain });
    this.stingerUntil = now + lib.duration(id);
  }

  /** one step at now (s): the commands for music.ts */
  update(now: number, inp: DirInput, lib: TrackLib): DirCmd[] {
    const out: DirCmd[] = [];
    const T = this.T;
    // a new context (lobby ↔ battle): the bed stops, a short silence, then this context's music
    if (inp.context !== this.context) {
      this.context = inp.context;
      if (this.cur) out.push({ op: 'stop', fadeS: T.fade_out_s });
      this.cur = null;
      this.gap = inp.context === 'off' ? null : { cat: 'calm', until: now + T.start_gap_s };
      this.phase = null;
      this.remaining = Infinity;
      this.resultDone = false;
      if (inp.context === 'battle' || inp.context === 'tutorial') for (const s of STINGERS) lib.want(s);
    }

    // milestones (battle only): war start, final_s left, the result
    if (inp.context === 'battle') {
      const ph = inp.phase ?? null, rem = inp.remainingS ?? Infinity;
      if (ph === 'active' && this.phase !== null && this.phase !== 'active') this.stinger(now, 'st_start', lib, out);
      if (ph === 'active' && this.phase === 'active' && this.remaining > T.final_s && rem <= T.final_s) this.stinger(now, 'st_final', lib, out);
      if (ph !== 'resolution') this.resultDone = false;
      else if (!this.resultDone && inp.won != null) {
        this.resultDone = true;
        this.stinger(now, inp.won ? 'st_victory' : 'st_defeat', lib, out);
        // the bed goes; silence after the result, then calm
        if (this.cur) out.push({ op: 'stop', fadeS: T.fade_out_s });
        this.cur = null;
        this.gap = { cat: 'calm', until: now + this.gapLen('calm') };
      }
      if (ph) this.phase = ph;
      this.remaining = ph === 'active' ? rem : Infinity;
    }

    const want = (this.want = this.desired(inp));
    // the current track ended by itself: silence, then the next of its category
    if (this.cur && now >= this.cur.end) {
      this.gap = { cat: this.cur.cat, until: now + this.gapLen(this.cur.cat) };
      this.cur = null;
    }
    if (!want) {
      if (this.cur) out.push({ op: 'stop', fadeS: T.fade_out_s });
      this.cur = null;
      return out;
    }
    // ask for the wanted category's files early (lazy: only the categories used)
    if (this.cur?.cat !== want) for (const id of TRACKS[want]) if (lib.state(id) === 'idle') lib.want(id);

    if (this.cur) {
      if (this.cur.cat === want) return out;
      const up = RANK[want] > RANK[this.cur.cat];
      const id = pickTrack(TRACKS[want], this.last[want], lib, this.rand);
      if (id) {
        out.push({ op: 'play', id, cat: want, fadeS: T.xfade_s, gain: this.gainOf(want) });
        this.start(now, id, want, lib);
      } else if (!up) {
        // calm not loaded (or missing): the combat bed fades out; the calm one comes after a gap
        out.push({ op: 'stop', fadeS: T.xfade_s });
        this.gap = { cat: want, until: now + this.gapLen(want) };
        this.cur = null;
      }
      return out;
    }
    // silence: wait out the gap unless the wanted category is more intense than the gap's
    if (this.gap && now < this.gap.until && RANK[want] <= RANK[this.gap.cat]) return out;
    const id = pickTrack(TRACKS[want], this.last[want], lib, this.rand);
    if (id) {
      out.push({ op: 'play', id, cat: want, fadeS: this.gap && RANK[want] > RANK[this.gap.cat] ? T.xfade_s : T.fade_in_s, gain: this.gainOf(want) });
      this.start(now, id, want, lib);
      this.gap = null;
    }
    return out;
  }

  private start(now: number, id: string, cat: MusicCat, lib: TrackLib): void {
    this.cur = { id, cat, end: now + lib.duration(id) };
    this.last[cat] = id;
  }

  /** the bed's gain multiplier now: duck_gain under a stinger */
  duck(now: number): number {
    return now < this.stingerUntil ? this.T.duck_gain : 1;
  }

  state(now: number): DirState {
    return {
      context: this.context, want: this.want, cur: this.cur && { ...this.cur }, gap: this.gap && { ...this.gap },
      stingerUntil: this.stingerUntil, duck: this.duck(now), stingers: [...this.stingers],
    };
  }
}

/** the ambience gains wanted (× the ambience bus): field always in a battle, far / near by the meter's levels */
export function ambienceTargets(context: MusicContext, m: Pick<CombatMeter, 'far' | 'near'>, T: Pick<MusicTuning, 'field_gain' | 'far_gain' | 'near_gain'>): Record<AmbId, number> {
  const battle = context === 'battle' || context === 'tutorial';
  return {
    field: battle ? T.field_gain : 0,
    battle_far: battle ? T.far_gain * m.far : 0,
    battle_near: battle ? T.near_gain * m.near : 0,
  };
}

/**
 * Gapless loop points of a decoded loop: an encoder may pad the start and the end with near-silence, which would
 * click/gap at every loop. Returns [start, end] in seconds, trimming at most maxTrimS of samples below thresh at
 * either end (a loop that is really quiet at its ends keeps them).
 */
export function loopBounds(ch: Float32Array, sampleRate: number, thresh = 1e-4, maxTrimS = 0.12): [number, number] {
  const max = Math.min(Math.floor(sampleRate * maxTrimS), Math.floor(ch.length / 4));
  let a = 0;
  while (a < max && Math.abs(ch[a]) < thresh) a++;
  let b = ch.length;
  while (ch.length - b < max && Math.abs(ch[b - 1]) < thresh) b--;
  if (a >= max) a = 0;
  if (ch.length - b >= max) b = ch.length;
  return [a / sampleRate, b / sampleRate];
}
