import { describe, expect, it } from 'vitest';
import { FXT } from './master';
import {
  CombatMeter, type DirCmd, type DirInput, MusicDirector, type MusicTuning, TRACKS, type TrackLib, type TrackState, ambUrl, ambienceTargets,
  loopBounds, musicUrl, pickTrack,
} from './musicdir';

const T: MusicTuning = FXT.audio.music;

/** a library whose files are ready (durations by id), missing (listed) or loading until want()ed and loaded() */
function lib(missing: string[] = [], lazy = false) {
  const dur: Record<string, number> = { calm1: 60, calm2: 60, combat1: 45, combat2: 45, final: 150, st_start: 7, st_final: 5, st_victory: 8, st_defeat: 8 };
  const st = new Map<string, TrackState>();
  const wanted: string[] = [];
  const l: TrackLib & { wanted: string[]; loadAll(): void } = {
    state: (id) => (missing.includes(id) ? 'missing' : st.get(id) ?? (lazy ? 'idle' : 'ready')),
    duration: (id) => dur[id] ?? 10,
    want: (id) => {
      wanted.push(id);
      if (lazy && !missing.includes(id) && !st.has(id)) st.set(id, 'loading');
    },
    wanted,
    loadAll: () => { for (const [k, v] of st) if (v === 'loading') st.set(k, 'ready'); },
  };
  return l;
}

const battle = (o: Partial<DirInput> = {}): DirInput => ({ context: 'battle', phase: 'active', remainingS: 600, combat: false, ...o });
const plays = (c: DirCmd[]) => c.filter((x) => x.op === 'play') as Extract<DirCmd, { op: 'play' }>[];

describe('tuning', () => {
  it('has the agreed shape: quiet calm, 30–60 s gaps, final in the last 3 minutes', () => {
    expect(T.calm_gain).toBeLessThan(T.combat_gain);
    expect(T.combat_gain).toBeLessThanOrEqual(T.final_gain);
    expect(T.gap_s).toEqual([30, 60]);
    expect(T.final_s).toBe(180);
    expect(T.duck_gain).toBeLessThan(1);
  });
  it('serves the files under /audio', () => {
    expect(musicUrl('calm1')).toBe('/audio/music/calm1.mp3');
    expect(ambUrl('field')).toBe('/audio/amb/field.ogg');
  });
});

describe('CombatMeter', () => {
  it('is in combat when I hit or am hit, and leaves only after exit_s of calm (hysteresis)', () => {
    const m = new CombatMeter(T);
    expect(m.update(0, true).combat).toBe(false);
    m.note(1, 3, true);
    expect(m.update(1, true).combat).toBe(true);
    // still involved within involve_s
    expect(m.update(1 + T.involve_s - 0.1, true).combat).toBe(true);
    // the calm starts after involve_s; combat holds exit_s more
    const calm = 1 + T.involve_s + 0.1;
    expect(m.update(calm, true).combat).toBe(true);
    expect(m.update(calm + T.exit_s - 0.1, true).combat).toBe(true);
    expect(m.update(calm + T.exit_s + 0.1, true).combat).toBe(false);
  });

  it('counts enough fighting close to me as combat, but not the same far away', () => {
    const m = new CombatMeter(T);
    for (let i = 0; i < T.near_hits; i++) m.note(0.1 * i, 30, false);
    expect(m.update(1, true).combat).toBe(false);
    expect(m.far).toBeGreaterThan(0);
    expect(m.near).toBe(0);
    for (let i = 0; i < T.near_hits; i++) m.note(1 + 0.1 * i, 8, false);
    m.update(1.5, true);
    expect(m.combat).toBe(true);
    expect(m.near).toBeGreaterThan(0);
    // hits beyond far_m are not counted at all
    const m2 = new CombatMeter(T);
    m2.note(0, T.far_m + 1, false);
    expect(m2.update(0, true).farHits).toBe(0);
  });

  it('dying ends my combat (after the hysteresis)', () => {
    const m = new CombatMeter(T);
    m.note(0, 1, true);
    expect(m.update(0, true).combat).toBe(true);
    expect(m.update(0.5, false).combat).toBe(true);
    expect(m.update(0.5 + T.exit_s + 0.1, false).combat).toBe(false);
  });

  it('the levels saturate at far_full / near_full hits and drop as hits leave the window', () => {
    const m = new CombatMeter(T);
    for (let i = 0; i < T.far_full * 2; i++) m.note(0, 40, false);
    expect(m.update(0, true).far).toBe(1);
    expect(m.update(T.window_s + 0.1, true).far).toBe(0);
  });
});

describe('ambience targets', () => {
  it('field always in a battle, far / near by the levels, nothing in the lobby', () => {
    expect(ambienceTargets('battle', { far: 0, near: 0 }, T)).toEqual({ field: T.field_gain, battle_far: 0, battle_near: 0 });
    const t = ambienceTargets('battle', { far: 0.5, near: 1 }, T);
    expect(t.battle_far).toBeCloseTo(T.far_gain * 0.5);
    expect(t.battle_near).toBeCloseTo(T.near_gain);
    expect(ambienceTargets('lobby', { far: 1, near: 1 }, T)).toEqual({ field: 0, battle_far: 0, battle_near: 0 });
  });
});

describe('pickTrack', () => {
  it('rotates (not the same one back to back) and skips missing ones', () => {
    const l = lib();
    for (let i = 0; i < 10; i++) expect(pickTrack(TRACKS.calm, 'calm1', l, Math.random)).toBe('calm2');
    expect(pickTrack(TRACKS.calm, 'calm1', lib(['calm2']), Math.random)).toBe('calm1');
    expect(pickTrack(TRACKS.final, 'final', l, Math.random)).toBe('final');
    expect(pickTrack(TRACKS.calm, null, lib(['calm1', 'calm2']), Math.random)).toBeNull();
  });
  it('asks for idle files and waits while they load', () => {
    const l = lib([], true);
    expect(pickTrack(TRACKS.combat, null, l, Math.random)).toBeNull();
    expect(l.wanted).toEqual(['combat1', 'combat2']);
    l.loadAll();
    expect(pickTrack(TRACKS.combat, null, l, Math.random)).not.toBeNull();
  });
});

describe('MusicDirector', () => {
  const half = () => 0.5; // gaps of 45 s

  it('starts the calm bed after a short silence, then leaves a gap after it ends and rotates', () => {
    const d = new MusicDirector(T, half), l = lib();
    expect(plays(d.update(0, battle(), l))).toEqual([]);
    const p = plays(d.update(T.start_gap_s + 0.1, battle(), l));
    expect(p).toHaveLength(1);
    expect(p[0].cat).toBe('calm');
    expect(p[0].gain).toBe(T.calm_gain);
    const first = p[0].id;
    // the track (60 s) ends: 45 s of silence
    const end = T.start_gap_s + 0.1 + 60;
    expect(plays(d.update(end + 0.1, battle(), l))).toEqual([]);
    expect(d.state(end + 0.1).gap?.cat).toBe('calm');
    expect(plays(d.update(end + 44, battle(), l))).toEqual([]);
    const next = plays(d.update(end + 45.5, battle(), l));
    expect(next).toHaveLength(1);
    expect(next[0].id).not.toBe(first);
  });

  it('crossfades to combat when combat starts and back to calm when it ends', () => {
    const d = new MusicDirector(T, half), l = lib();
    d.update(0, battle(), l);
    d.update(3, battle(), l);
    const up = plays(d.update(10, battle({ combat: true }), l));
    expect(up).toHaveLength(1);
    expect(up[0].cat).toBe('combat');
    expect(up[0].fadeS).toBe(T.xfade_s);
    expect(plays(d.update(11, battle({ combat: true }), l))).toEqual([]);
    const down = plays(d.update(20, battle({ combat: false }), l));
    expect(down[0].cat).toBe('calm');
  });

  it('combat breaks a calm gap at once; a combat gap holds even when combat continues', () => {
    const d = new MusicDirector(T, half), l = lib();
    d.update(0, battle(), l);
    d.update(3, battle(), l);
    d.update(70, battle(), l); // the calm track (60 s) ended: calm gap
    expect(d.state(70).gap?.cat).toBe('calm');
    const c = plays(d.update(71, battle({ combat: true }), l));
    expect(c[0]?.cat).toBe('combat');
    // the combat track (45 s) ends while still fighting: silence (the ambience carries it), then the other one
    expect(plays(d.update(71 + 46, battle({ combat: true }), l))).toEqual([]);
    expect(d.state(117).gap?.cat).toBe('combat');
    expect(plays(d.update(117 + 30, battle({ combat: true }), l))).toEqual([]);
    const again = plays(d.update(117 + 46, battle({ combat: true }), l));
    expect(again[0]?.id).not.toBe(c[0].id);
    expect(again[0]?.cat).toBe('combat');
  });

  it('uses final only in combat during the last final_s, and plays the stingers at the milestones', () => {
    const d = new MusicDirector(T, half), l = lib();
    d.update(0, battle({ phase: 'preparation' }), l);
    const start = d.update(1, battle({ phase: 'active', remainingS: 900 }), l);
    expect(start).toContainEqual({ op: 'stinger', id: 'st_start', gain: T.stinger_gain });
    expect(d.duck(2)).toBe(T.duck_gain);
    expect(d.duck(1 + 7.1)).toBe(1);
    d.update(5, battle({ remainingS: 300, combat: true }), l);
    expect(d.state(5).cur?.cat).toBe('combat');
    // 3 minutes left: the st_final stinger; in combat the final track takes over
    const fin = d.update(6, battle({ remainingS: T.final_s - 0.5, combat: true }), l);
    expect(fin.some((c) => c.op === 'stinger' && c.id === 'st_final')).toBe(true);
    expect(plays(fin)[0]?.id).toBe('final');
    expect(d.state(6).want).toBe('final');
    // out of combat in the final window: calm, not final
    expect(plays(d.update(20, battle({ remainingS: 150 }), l))[0]?.cat).toBe('calm');
    // st_final only once
    expect(d.update(21, battle({ remainingS: 149 }), l).some((c) => c.op === 'stinger')).toBe(false);
    // the result: the victory stinger, the bed stops, silence
    const res = d.update(30, battle({ phase: 'resolution', won: true }), l);
    expect(res).toContainEqual({ op: 'stinger', id: 'st_victory', gain: T.stinger_gain });
    expect(res.some((c) => c.op === 'stop')).toBe(true);
    expect(d.state(30).cur).toBeNull();
    expect(d.update(31, battle({ phase: 'resolution', won: true }), l).some((c) => c.op === 'stinger')).toBe(false);
    expect(d.stingers).toEqual(['st_start', 'st_final', 'st_victory']);
  });

  it('a defeat plays st_defeat; joining mid-war plays no start stinger', () => {
    const d = new MusicDirector(T, half), l = lib();
    expect(d.update(0, battle({ phase: 'active' }), l).some((c) => c.op === 'stinger')).toBe(false);
    expect(d.update(1, battle({ phase: 'resolution', won: false }), l)).toContainEqual({ op: 'stinger', id: 'st_defeat', gain: T.stinger_gain });
  });

  it('lobby and tutorial: calm only (the tutorial fight may use combat)', () => {
    const d = new MusicDirector(T, half), l = lib();
    d.update(0, { context: 'lobby', combat: true }, l);
    expect(plays(d.update(3, { context: 'lobby', combat: true }, l))[0]?.cat).toBe('calm');
    const t = new MusicDirector(T, half);
    t.update(0, { context: 'tutorial', combat: true }, l);
    expect(plays(t.update(3, { context: 'tutorial', combat: true }, l))[0]?.cat).toBe('calm');
    expect(plays(t.update(4, { context: 'tutorial', combat: true, tutFight: true }, l))[0]?.cat).toBe(T.tutorial_combat ? 'combat' : undefined);
  });

  it('a context change stops the bed; off is silence', () => {
    const d = new MusicDirector(T, half), l = lib();
    d.update(0, { context: 'lobby', combat: false }, l);
    d.update(3, { context: 'lobby', combat: false }, l);
    expect(d.update(4, battle(), l)).toContainEqual({ op: 'stop', fadeS: T.fade_out_s });
    d.update(7, battle(), l);
    expect(d.update(8, { context: 'off', combat: false }, l)).toContainEqual({ op: 'stop', fadeS: T.fade_out_s });
    expect(d.update(100, { context: 'off', combat: false }, l)).toEqual([]);
  });

  it('lazy files: waits while the wanted category loads; missing files are skipped silently', () => {
    const d = new MusicDirector(T, half), l = lib([], true);
    d.update(0, battle(), l);
    expect(plays(d.update(3, battle(), l))).toEqual([]);
    expect(l.wanted).toContain('calm1');
    expect(l.wanted).toContain('st_start');
    l.loadAll();
    expect(plays(d.update(3.3, battle(), l))).toHaveLength(1);
    const m = new MusicDirector(T, half), none = lib(['calm1', 'calm2', 'st_start']);
    m.update(0, battle({ phase: 'preparation' }), none);
    expect(m.update(3, battle({ phase: 'active' }), none)).toEqual([]);
  });
});

describe('loopBounds', () => {
  it('trims encoder silence at the ends (bounded), keeps a loop without it whole', () => {
    const sr = 1000, ch = new Float32Array(1000).fill(0.5);
    for (let i = 0; i < 30; i++) ch[i] = 0;
    for (let i = 980; i < 1000; i++) ch[i] = 0;
    expect(loopBounds(ch, sr)).toEqual([0.03, 0.98]);
    expect(loopBounds(new Float32Array(1000).fill(0.2), sr)).toEqual([0, 1]);
    // all quiet ends longer than the bound: untouched
    expect(loopBounds(new Float32Array(1000), sr)).toEqual([0, 1]);
  });
});
