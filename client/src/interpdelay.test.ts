import { describe, expect, it } from 'vitest';
import { Interp, type ActorSample } from './actors';
import { CLOSE_M, FAR_GAP_MS, MID_GAP_MS, NEAR_GAP_MS, NEAR_M, easeDelay, expectedGap, nextGap, sendGapMs, targetDelay } from './interpdelay';
import { TUNING } from './master';

const s = (x: number): ActorSample => ({ x, y: 0, z: 0, yaw: 0, state: 0, flags: 0, hp: 100, maxHp: 100, statusBits: 0 });
const TICK = 30;
const due = (t: number, hz: number) => Math.floor((t * hz) / TICK) !== Math.floor(((t - 1) * hz) / TICK);

/** a tiny seeded random (the jitter of a WSL to Windows link) */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One body walking at `speed` m/s along x from x0, sent the way server/replicate.go sends it to a viewer at x = 0
 * (near ticks within near_m, far ticks beyond), arriving 10–25 ms late; drawn at 60 fps through the scene's
 * ServerClock. adaptive: Interp.drawTime (the fix); else the old fixed interp_delay_ms. Returns the drawn x per frame.
 */
function run(x0: number, speed: number, seconds: number, adaptive: boolean, seed = 7): { t: number; x: number }[] {
  const rand = rng(seed);
  const ip = new Interp();
  const inbox: { at: number; tick: number; x: number }[] = [];
  let offset = NaN;
  const frames: { t: number; x: number }[] = [];
  let tick = 0;
  const frameMs = 1000 / 60;
  for (let local = 0; local < seconds * 1000; local += frameMs) {
    // the server's ticks up to now (server time = local time; the link adds the latency)
    while ((tick * 1000) / TICK <= local) {
      const x = x0 + (speed * tick) / TICK;
      const hz = Math.abs(x) > NEAR_M ? 5 : Math.abs(x) > CLOSE_M ? 10 : 20;
      if (tick > 0 && due(tick, hz)) inbox.push({ at: (tick * 1000) / TICK + 10 + rand() * 15, tick, x });
      tick++;
    }
    inbox.sort((a, b) => a.at - b.at);
    while (inbox.length && inbox[0].at <= local) {
      const m = inbox.shift()!;
      const sv = Math.floor((m.tick * 1000) / TICK) - m.at;
      if (Number.isNaN(offset) || sv > offset) offset = sv;
      else offset += (sv - offset) * 0.01;
      ip.push(Math.floor((m.tick * 1000) / TICK), s(m.x));
    }
    if (Number.isNaN(offset)) continue;
    const serverNow = local + offset;
    const nw = ip.newest;
    const t = adaptive ? ip.drawTime(serverNow, frameMs, nw ? expectedGap(Math.abs(nw.x)) : 0) : serverNow - TUNING.interp_delay_ms;
    const smp = ip.sample(t);
    if (!smp) continue;
    frames.push({ t: local, x: smp.x });
  }
  return frames;
}

/** frames (after `fromMs`) whose step is under 25 % of the steady step, and the longest run of them */
function holds(fr: { t: number; x: number }[], speed: number, fromMs: number) {
  const want = speed / 60;
  let n = 0, run = 0, longest = 0, moves = 0;
  let minStep = Infinity, maxStep = 0;
  for (let i = 1; i < fr.length; i++) {
    if (fr[i].t < fromMs) continue;
    const d = Math.abs(fr[i].x - fr[i - 1].x);
    moves++;
    minStep = Math.min(minStep, d);
    maxStep = Math.max(maxStep, d);
    if (d < 0.25 * want) {
      n++;
      longest = Math.max(longest, ++run);
    } else run = 0;
  }
  return { share: n / Math.max(1, moves), longest, minRatio: minStep / want, maxRatio: maxStep / want };
}

describe('per-body interpolation delay', () => {
  it('knows the near and far spacing of the match (20 and 5 Hz on 30 Hz ticks)', () => {
    expect(sendGapMs(20, 30)).toBeCloseTo(66.67, 1);
    expect(sendGapMs(5, 30)).toBeCloseTo(200, 6);
    expect(NEAR_GAP_MS).toBeCloseTo(66.67, 1);
    expect(FAR_GAP_MS).toBeCloseTo(200, 6);
  });
  it('keeps interp_delay_ms for a near body and adds the far spacing for a far one', () => {
    expect(targetDelay(66)).toBe(TUNING.interp_delay_ms);
    expect(targetDelay(200)).toBeCloseTo(TUNING.interp_delay_ms + 200 - NEAR_GAP_MS, 6);
    expect(expectedGap(NEAR_M + 5)).toBe(FAR_GAP_MS);
    expect(expectedGap(10)).toBe(0);
    expect(CLOSE_M).toBe(30);
    expect(MID_GAP_MS).toBe(100);
    expect(expectedGap(40)).toBe(MID_GAP_MS);
    expect(targetDelay(MID_GAP_MS)).toBeCloseTo(TUNING.interp_delay_ms + 100 - NEAR_GAP_MS, 6);
  });
  it('takes a longer gap at once, a shorter one slowly, and ignores a return from out of view', () => {
    expect(nextGap(66, 200)).toBe(200);
    const e = nextGap(200, 66);
    expect(e).toBeLessThan(200);
    expect(e).toBeGreaterThan(180);
    expect(nextGap(66, 5000)).toBe(66);
  });
  it('eases the delay without jumping and starts a new body at its target', () => {
    expect(easeDelay(NaN, 233, 16)).toBe(233);
    expect(easeDelay(100, 233, 16)).toBeCloseTo(100 + 0.2 * 16, 6);
    expect(easeDelay(233, 100, 16)).toBeCloseTo(233 - 0.2 * 16, 6);
    expect(easeDelay(230, 233, 100)).toBe(233);
  });
});

describe('a far body sent at 5 Hz moves smoothly (「遠くの敵がカクカク」)', () => {
  it('held still on a third of the frames with the old fixed delay (the bug)', () => {
    const h = holds(run(70, 4, 6, false), 4, 1000);
    expect(h.share).toBeGreaterThan(0.3);
    expect(h.longest).toBeGreaterThan(3);
  });
  it('moves on every frame, monotonically, with steady steps, with the per-body delay', () => {
    for (const seed of [1, 2, 3]) {
      const fr = run(70, 4, 6, true, seed);
      const h = holds(fr, 4, 1000);
      expect(h.share).toBe(0);
      expect(h.minRatio).toBeGreaterThan(0.5);
      expect(h.maxRatio).toBeLessThan(1.6);
      for (let i = 1; i < fr.length; i++) expect(fr[i].x).toBeGreaterThanOrEqual(fr[i - 1].x);
    }
  });
  it('a body first seen in the far tier moves on every frame once its second sample is in', () => {
    for (const seed of [8, 9]) {
      const fr = run(-78, 4, 4, true, seed);
      const h = holds(fr, 4, fr[0].t + 450);
      expect(h.share).toBe(0);
    }
  });
  it('a mid-ring body sent at 10 Hz moves on every frame with steady steps', () => {
    for (const seed of [11, 12, 13]) {
      const h = holds(run(45, 0.5, 6, true, seed), 0.5, 1000);
      expect(h.share).toBe(0);
      expect(h.minRatio).toBeGreaterThan(0.5);
      expect(h.maxRatio).toBeLessThan(1.6);
    }
  });
  it('crosses from the close ring (20 Hz) into the mid one (10 Hz) without a hold longer than one frame', () => {
    for (const seed of [14, 15, 16]) {
      const fr = run(5, 5, 6, true, seed);
      const h = holds(fr, 5, 1000);
      expect(h.longest).toBeLessThanOrEqual(1);
      for (let i = 1; i < fr.length; i++) expect(fr[i].x).toBeGreaterThanOrEqual(fr[i - 1].x);
    }
  });
  it('crosses from the near tier into the far one without a hold longer than one frame', () => {
    // walks out from 40 m to 75 m at 5 m/s: 20 Hz samples, then 5 Hz past near_m
    for (const seed of [4, 5, 6]) {
      const fr = run(40, 5, 7, true, seed);
      const h = holds(fr, 5, 1000);
      expect(h.longest).toBeLessThanOrEqual(1);
      for (let i = 1; i < fr.length; i++) expect(fr[i].x).toBeGreaterThanOrEqual(fr[i - 1].x);
    }
  });
  it('a near body keeps the plain interp_delay_ms (its hit timing is unchanged)', () => {
    const ip = new Interp();
    for (let k = 1; k < 60; k++) if (due(k, 20)) ip.push(Math.floor((k * 1000) / TICK), s(k));
    let t = 0;
    for (let i = 0; i < 120; i++) t = ip.drawTime(10000, 16.7, 0);
    expect(10000 - t).toBeCloseTo(TUNING.interp_delay_ms, 0);
  });
});
