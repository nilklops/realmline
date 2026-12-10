import { describe, expect, it } from 'vitest';
import { type AudioCtxLike, SFX_NAMES, Sfx, VoicePool, castSound, spatial } from './audio';
import { FXT } from './master';

const AU = FXT.audio;

/** a minimal AudioContext stand-in: counts the nodes made, the sources started and stopped */
function mockCtx() {
  const stats = { started: 0, stopped: 0, made: 0, resumed: 0, ctxs: 0 };
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} });
  const node = () => {
    stats.made++;
    return { connect() {}, disconnect() {} };
  };
  const ctx = {
    currentTime: 0,
    sampleRate: 48000,
    state: 'suspended' as string,
    destination: node(),
    resume() {
      stats.resumed++;
      this.state = 'running';
      return Promise.resolve();
    },
    createGain: () => ({ ...node(), gain: param() }),
    createStereoPanner: () => ({ ...node(), pan: param() }),
    createBiquadFilter: () => ({ ...node(), type: 'lowpass', frequency: param(), Q: param() }),
    createOscillator: () => ({ ...node(), type: 'sine', frequency: param(), detune: param(), start() { stats.started++; }, stop() { stats.stopped++; }, onended: null }),
    createBufferSource: () => ({ ...node(), buffer: null, playbackRate: param(), loop: false, start() { stats.started++; }, stop() { stats.stopped++; }, onended: null }),
    createBuffer: (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) }),
    createWaveShaper: () => ({ ...node(), curve: null }),
  };
  return { ctx: ctx as unknown as AudioCtxLike & { currentTime: number }, stats, make: () => { stats.ctxs++; return ctx as unknown as AudioCtxLike; } };
}

describe('voice pool', () => {
  it('never holds more than its cap; a new voice takes the slot that ends first', () => {
    const p = new VoicePool(3);
    const stopped: number[] = [];
    for (let i = 0; i < 5; i++) p.take(0, 1 + i, () => stopped.push(i));
    expect(p.active(0)).toBe(3);
    // voices 0 and 1 (ending first) were cut for 3 and 4
    expect(stopped).toEqual([0, 1]);
    // a voice that has ended frees its slot without being stopped
    expect(p.active(3.5)).toBe(2);
    p.take(3.5, 4, () => stopped.push(9));
    expect(stopped).toEqual([0, 1]);
  });
});

describe('Sfx', () => {
  it('stays silent until the first user gesture (autoplay policy) and makes no context before it', () => {
    const m = mockCtx();
    const s = new Sfx(m.make, null);
    expect(s.play('hit1')).toBe(false);
    expect(m.stats.ctxs).toBe(0);
    s.unlock();
    expect(m.stats.ctxs).toBe(1);
    expect(m.stats.resumed).toBe(1);
    expect(s.play('hit1')).toBe(true);
    s.unlock();
    expect(m.stats.ctxs).toBe(1);
  });

  it('caps live voices at audio.voices (≤ 16) however many sounds start', () => {
    const m = mockCtx();
    const s = new Sfx(m.make, null);
    s.unlock();
    for (let i = 0; i < 40; i++) s.play(SFX_NAMES[i % SFX_NAMES.length]);
    expect(AU.voices).toBeLessThanOrEqual(16);
    expect(s.voices()).toBeLessThanOrEqual(AU.voices);
    expect(s.voices()).toBe(AU.voices);
    expect(m.stats.stopped).toBeGreaterThan(0);
  });

  it('every sound name has a recipe that starts at least one source', () => {
    const m = mockCtx();
    const s = new Sfx(m.make, null);
    s.unlock();
    for (const n of SFX_NAMES) {
      const before = m.stats.started;
      expect(s.play(n), n).toBe(true);
      expect(m.stats.started, n).toBeGreaterThan(before);
    }
  });

  it('volume defaults to audio.volume, is clamped, mute silences play and is remembered', () => {
    const store = new Map<string, string>();
    const kv = { get: (k: string) => store.get(k) ?? null, set: (k: string, v: string) => void store.set(k, v) };
    const m = mockCtx();
    const s = new Sfx(m.make, kv);
    expect(s.volume).toBe(AU.volume);
    s.setVolume(3);
    expect(s.volume).toBe(1);
    s.setVolume(0.2);
    s.unlock();
    expect(s.toggleMute()).toBe(true);
    expect(s.play('kill')).toBe(false);
    const s2 = new Sfx(mockCtx().make, kv);
    expect(s2.volume).toBe(0.2);
    expect(s2.muted).toBe(true);
  });

  it('quiet or far sounds are dropped without taking a voice', () => {
    const m = mockCtx();
    const s = new Sfx(m.make, null);
    s.unlock();
    expect(s.play('step', 0)).toBe(false);
    expect(s.voices()).toBe(0);
  });
});

describe('spatial', () => {
  const out = { pan: 0, gain: 0 };
  it('full volume up close, fading to silent at max_m; panned to the side the sound is on', () => {
    spatial(0, -1, 0, -1, out);
    expect(out.gain).toBe(1);
    expect(out.pan).toBeCloseTo(0);
    spatial(AU.max_m + 1, 0, 0, -1, out);
    expect(out.gain).toBe(0);
    spatial(10, 0, 0, -1, out);
    expect(out.gain).toBeGreaterThan(0);
    expect(out.gain).toBeLessThan(1);
    expect(out.pan).toBeGreaterThan(0.5);
    spatial(-10, 0, 0, -1, out);
    expect(out.pan).toBeLessThan(-0.5);
    // nearer is louder
    const g10 = spatial(10, 0, 0, -1, out).gain;
    expect(spatial(20, 0, 0, -1, out).gain).toBeLessThan(g10);
  });
});

describe('cast sounds by element', () => {
  it('fire whoosh, ice chime, thunder crack, bow twang, blade swish', () => {
    expect(castSound('fire')).toBe('cast_fire');
    expect(castSound('ice')).toBe('cast_ice');
    expect(castSound('thunder')).toBe('cast_thunder');
    expect(castSound('arrow')).toBe('cast_bow');
    expect(castSound('martial')).toBe('cast_blade');
    expect(SFX_NAMES).toContain(castSound('poison'));
    expect(SFX_NAMES).toContain(castSound('dark'));
    expect(SFX_NAMES).toContain(castSound('arcane'));
  });
});
