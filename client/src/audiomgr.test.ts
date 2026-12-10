import { describe, expect, it, vi } from 'vitest';
import { type KeyValue, SFX_NAMES, SFX_VARIANTS, Sfx, impactSound, pickVariant, sfxUrl } from './audio';
import { FXT } from './master';
import { AudioManager, type ManagerCtx, MUSIC_VOL_KEY, MUTE_KEY, SFX_VOL_KEY, audioShipped } from './audiomgr';
import { AMBIENCE, STINGERS, TRACKS, ambUrl, musicUrl } from './musicdir';

function mockCtx() {
  const stats = { made: 0, started: 0, stopped: 0, ctxs: 0, decoded: 0, connects: [] as unknown[] };
  const param = () => ({ value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime(v: number) { this.value = v; }, cancelScheduledValues() {} });
  const node = (kind: string) => {
    stats.made++;
    return { kind, to: null as unknown, connect(n: unknown) { this.to = n; }, disconnect() { this.to = null; } };
  };
  const ctx = {
    currentTime: 0,
    sampleRate: 48000,
    state: 'suspended',
    destination: node('dest'),
    resume() { this.state = 'running'; return Promise.resolve(); },
    createGain: () => ({ ...node('gain'), gain: param() }),
    createStereoPanner: () => ({ ...node('pan'), pan: param() }),
    createBiquadFilter: () => ({ ...node('filter'), type: 'lowpass', frequency: param(), Q: param() }),
    createOscillator: () => ({ ...node('osc'), type: 'sine', frequency: param(), start() { stats.started++; }, stop() { stats.stopped++; } }),
    createBufferSource: () => ({ ...node('src'), buffer: null, playbackRate: param(), loop: false, start() { stats.started++; }, stop() { stats.stopped++; } }),
    createBuffer: (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) }),
    decodeAudioData: async (b: ArrayBuffer) => { stats.decoded++; return { duration: b.byteLength, getChannelData: () => new Float32Array(8), sampleRate: 48000 } as unknown as AudioBuffer; },
  };
  return { ctx, stats, make: () => { stats.ctxs++; return ctx as unknown as ManagerCtx; } };
}

const memStore = (): KeyValue & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) };
};

describe('AudioManager', () => {
  it('makes no context before a gesture; then master → sfx / music / amb buses', () => {
    const c = mockCtx();
    const a = new AudioManager(c.make, null, async () => null);
    expect(a.ready).toBe(false);
    expect(a.bus('music')).toBeNull();
    a.unlock();
    a.unlock();
    expect(c.stats.ctxs).toBe(1);
    expect(c.ctx.state).toBe('running');
    for (const b of ['sfx', 'music', 'amb'] as const) expect(a.bus(b)).not.toBeNull();
  });

  it('remembers the volumes (全体 / 音楽 / 効果音 / 環境音 / ボイス) and the mute', () => {
    const s = memStore();
    const a = new AudioManager(mockCtx().make, s, async () => null, { sfx: 0.5, music: 0.4 });
    expect(a.musicVolume).toBe(0.4);
    a.unlock();
    a.setSfxVolume(0.7);
    a.setMusicVolume(0);
    expect(a.toggleMute()).toBe(true);
    expect(s.m.get(SFX_VOL_KEY)).toBe('0.7');
    expect(s.m.get(MUSIC_VOL_KEY)).toBe('0');
    expect(s.m.get(MUTE_KEY)).toBe('1');
    expect(a.bus('music')!.gain.value).toBe(0);
    expect(a.bus('amb')!.gain.value).toBe(0.5); // its own slider now: starts at the SFX default, then stays
    expect(a.bus('voice')!.gain.value).toBe(0.5);
    a.setAmbVolume(0.2);
    a.setMasterVolume(0.6);
    expect(a.bus('amb')!.gain.value).toBe(0.2);
    expect(a.master()!.gain.value).toBe(0); // muted
    a.toggleMute();
    expect(a.master()!.gain.value).toBe(0.6);
    a.toggleMute();
    const b = new AudioManager(mockCtx().make, s, async () => null);
    expect([b.sfxVolume, b.musicVolume, b.muted, b.ambVolume, b.masterVolume]).toEqual([0.7, 0, true, 0.2, 0.6]);
  });

  it('loads a file once; a missing one is null, logged once', async () => {
    const c = mockCtx();
    const fetcher = vi.fn(async (u: string) => (u.includes('missing') ? null : new ArrayBuffer(5)));
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const a = new AudioManager(c.make, null, fetcher);
    expect(await a.load('/a.mp3')).toBeNull(); // no context yet: nothing fetched
    expect(fetcher).not.toHaveBeenCalled();
    a.unlock();
    const [x, y] = await Promise.all([a.load('/a.mp3'), a.load('/a.mp3')]);
    expect(x).toBe(y);
    expect(x!.duration).toBe(5);
    expect(c.stats.decoded).toBe(1);
    expect(await a.load('/missing.mp3')).toBeNull();
    expect(await a.load('/missing.mp3')).toBeNull();
    expect(a.buffer('/missing.mp3')).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it('an /audio/ file that is not shipped is missing at once: no request, no log', async () => {
    const c = mockCtx();
    const fetcher = vi.fn(async () => new ArrayBuffer(5));
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const a = new AudioManager(c.make, null, fetcher, undefined, (u) => audioShipped(u, new Set(['sfx/hit0_1.ogg'])));
    a.unlock();
    expect(await a.load('/audio/sfx/hit0_2.ogg')).toBeNull();
    expect(await a.load('./audio/music/calm1.mp3')).toBeNull();
    expect(a.playFile('x', '/audio/voice/m1/ok.ogg')).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(await a.load('/audio/sfx/hit0_1.ogg')).not.toBeNull();
    expect(await a.load('/ui/other.ogg')).not.toBeNull(); // outside /audio/: fetched as ever
    expect(fetcher).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it('the build lists every shipped sound the game plays (the default build plays the files)', () => {
    const want = [
      ...SFX_NAMES.flatMap((n) => Array.from({ length: SFX_VARIANTS[n] }, (_, k) => sfxUrl(n, k + 1))),
      ...[...TRACKS.calm, ...TRACKS.combat, ...TRACKS.final, ...STINGERS].map(musicUrl),
      ...AMBIENCE.map(ambUrl),
    ];
    for (const u of want) expect(audioShipped(u), u).toBe(true);
    expect(__AUDIO_FILES__.filter((f) => f.startsWith('voice/')).length).toBeGreaterThan(0);
    expect(audioShipped('/audio/sfx/nope_1.ogg')).toBe(false);
  });

  it('file one-shots keep their per-id voice cap', async () => {
    const c = mockCtx();
    const a = new AudioManager(c.make, null, async () => new ArrayBuffer(2));
    a.unlock();
    expect(a.playFile('swing', '/s.mp3', { cap: 2 })).toBe(false); // starts loading
    await a.load('/s.mp3');
    for (let i = 0; i < 3; i++) expect(a.playFile('swing', '/s.mp3', { cap: 2 })).toBe(true);
    expect(c.stats.started).toBe(3);
    expect(c.stats.stopped).toBe(1); // the third cut the first
  });
});

describe('Sfx on the manager', () => {
  it('plays through the sfx bus; volume and mute are the manager\'s; close keeps the app context', () => {
    const c = mockCtx();
    const a = new AudioManager(c.make, null, async () => null);
    const s = new Sfx(() => { throw new Error('own context'); }, null, a);
    const off = s.listen({ addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true });
    expect(s.play('hit1')).toBe(false);
    a.unlock(); // a gesture anywhere (the lobby's): the Sfx follows
    expect(s.ready).toBe(true);
    expect(s.play('hit1')).toBe(true);
    s.setVolume(0.3);
    expect(a.sfxVolume).toBe(0.3);
    expect(s.volume).toBe(0.3);
    expect(s.toggleMute()).toBe(true);
    expect(a.muted).toBe(true);
    expect(s.play('hit1')).toBe(false);
    off();
    s.close();
    expect(a.ready).toBe(true);
    expect(c.stats.ctxs).toBe(1);
  });
});

describe('SFX files', () => {
  it('every sound has a tuned gain and voice cap, and footsteps stay quiet', () => {
    for (const n of SFX_NAMES) {
      expect(FXT.audio.sfx.gain[n], n).toBeGreaterThan(0);
      expect(FXT.audio.sfx.cap[n], n).toBeGreaterThanOrEqual(1);
      expect(SFX_VARIANTS[n], n).toBeGreaterThanOrEqual(1);
    }
    expect(FXT.audio.sfx.gain.step).toBeLessThan(FXT.audio.sfx.gain.hit0);
    expect(sfxUrl('hit2', 3)).toBe('/audio/sfx/hit2_3.ogg');
  });

  it('pickVariant never repeats the last variant and reaches all the others', () => {
    for (const n of [2, 3, 4]) {
      for (let last = 0; last <= n; last++) {
        const got = new Set<number>();
        for (let i = 0; i < 200; i++) {
          const v = pickVariant(n, last);
          expect(v).toBeGreaterThanOrEqual(1);
          expect(v).toBeLessThanOrEqual(n);
          if (last >= 1) expect(v).not.toBe(last);
          got.add(v);
        }
        expect(got.size).toBe(last >= 1 ? n - 1 : n);
      }
    }
    expect(pickVariant(1, 1)).toBe(1);
  });

  it('element landings: fire, ice and thunder have their own, the rest the generic one', () => {
    expect(impactSound('fire')).toBe('impact_fire');
    expect(impactSound('thunder')).toBe('impact_thunder');
    expect(impactSound('poison')).toBe('impact');
    expect(impactSound(undefined)).toBe('impact');
  });

  it('plays a loaded file (no back-to-back repeat), else the recipe stands in', async () => {
    const c = mockCtx();
    const urls: string[] = [];
    const a = new AudioManager(c.make, null, async (u) => (u.includes('step') ? null : new ArrayBuffer(1)));
    const s = new Sfx(() => { throw new Error('own context'); }, null, a);
    s.listen({ addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true });
    const spy = vi.spyOn(a, 'playFile').mockImplementation(function (this: AudioManager, ...args) {
      urls.push(args[1]);
      return AudioManager.prototype.playFile.apply(this, args);
    });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    a.unlock(); // the Sfx follows and preloads every file
    expect(s.play('hit1')).toBe(true); // still loading: the recipe
    expect(s.fromRecipe).toBe(1);
    for (let v = 1; v <= 3; v++) await a.load(sfxUrl('hit1', v));
    for (let v = 1; v <= 4; v++) await a.load(sfxUrl('step', v));
    for (let i = 0; i < 20; i++) expect(s.play('hit1')).toBe(true);
    expect(s.fromFile).toBe(20);
    for (let i = 1; i < urls.length; i++) expect(urls[i]).not.toBe(urls[i - 1]);
    // missing files: the recipe
    expect(s.play('step', 0.3)).toBe(true);
    expect(s.fromRecipe).toBe(2);
    spy.mockRestore();
  });
});
