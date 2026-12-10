import { describe, expect, it } from 'vitest';
import { FrameGovernor, GOVERNOR, GOVERNOR_STEPS } from './governor';
import { mayReopen } from './glrecover';

/** feeds `sec` seconds of frames of `ms`; returns how often the level changed */
const run = (g: FrameGovernor, ms: number, sec: number): number => {
  let changes = 0;
  for (let t = 0; t < sec * 1000; t += ms) if (g.frame(ms)) changes++;
  return changes;
};

describe('FrameGovernor', () => {
  it('stays at the preset while frames are fast', () => {
    const g = new FrameGovernor();
    expect(run(g, 16.7, 60)).toBe(0);
    expect(g.level).toBe(0);
  });
  it('steps down after two slow windows, and keeps a step that made frames faster', () => {
    const g = new FrameGovernor();
    run(g, 33.3, 4.2);
    expect(g.level).toBe(1);
    // the step helped (33 → 25 ms) but frames are still slow: the next one follows
    run(g, 25, 4.2);
    expect(g.level).toBe(2);
    run(g, 16.7, 2.2);
    expect(g.level).toBe(2);
  });
  it('takes back a step that did not help and holds off (a display capped at 30 Hz)', () => {
    const g = new FrameGovernor();
    run(g, 33.3, 4.2);
    expect(g.level).toBe(1);
    run(g, 33.3, 2.2);
    expect(g.level).toBe(0);
    run(g, 33.3, (GOVERNOR.holdWindows - 2) * 2);
    expect(g.level).toBe(0);
  });
  it('steps up again after a run of fast windows, and waits longer once that brought the slow frames back', () => {
    const g = new FrameGovernor();
    run(g, 30, 4.2);
    run(g, 15, 2.2); // helped
    expect(g.level).toBe(1);
    run(g, 15, GOVERNOR.upWindows * 2 + 0.2);
    expect(g.level).toBe(0);
    run(g, 30, 4.2);
    run(g, 15, 2.2);
    expect(g.level).toBe(1);
    run(g, 15, GOVERNOR.upWindows * 2 + 0.2);
    expect(g.level).toBe(1); // twice the wait now
    run(g, 15, GOVERNOR.upWindows * 2 + 0.2);
    expect(g.level).toBe(0);
  });
  it('never leaves the steps, ignores stalls, and reset starts over', () => {
    const g = new FrameGovernor();
    let ms = 60;
    for (let i = 0; i < 40; i++) {
      run(g, ms, 4.2);
      ms *= 0.8; // every step helps
      run(g, ms, 2.2);
    }
    expect(g.level).toBeLessThanOrEqual(GOVERNOR_STEPS.length - 1);
    const h = new FrameGovernor();
    for (let i = 0; i < 100; i++) h.frame(2000);
    expect(h.level).toBe(0);
    g.reset();
    expect(g.level).toBe(0);
  });
  it('the steps only get cheaper', () => {
    for (let i = 1; i < GOVERNOR_STEPS.length; i++) {
      expect(GOVERNOR_STEPS[i].pixelScale).toBeLessThanOrEqual(GOVERNOR_STEPS[i - 1].pixelScale);
      expect(GOVERNOR_STEPS[i].bloomScale).toBeLessThanOrEqual(GOVERNOR_STEPS[i - 1].bloomScale);
      expect(GOVERNOR_STEPS[i].shadowEvery).toBeGreaterThanOrEqual(GOVERNOR_STEPS[i - 1].shadowEvery);
    }
    expect(GOVERNOR_STEPS[0]).toEqual({ pixelScale: 1, bloomScale: 0.5, shadowEvery: 1 });
  });
});

describe('mayReopen (a lost WebGL context)', () => {
  it('allows a few reopens in a row, then stops until they are old', () => {
    const times: number[] = [];
    expect(mayReopen(times, 1000)).toBe(true);
    expect(mayReopen(times, 20000)).toBe(true);
    expect(mayReopen(times, 40000)).toBe(true);
    expect(mayReopen(times, 60000)).toBe(false);
    expect(times.length).toBe(3);
    expect(mayReopen(times, 125000)).toBe(true);
  });
});
