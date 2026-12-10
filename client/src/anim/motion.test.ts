import { describe, expect, it } from 'vitest';
import { ANIM } from '../master';
import { MotionEstimator, sideOf, stepSideOf } from './motion';

/** pushes every 16 ms the position linearly interpolated between snapshots every `hz` */
const run = (hz: number, ms: number, v = 5) => {
  const m = new MotionEstimator(ANIM.speed_smooth_ms), step = 1000 / hz;
  for (let t = 0; t <= ms; t += 16) { const a = Math.floor(t / step) * step, b = a + step, k = (t - a) / step; m.push(t, v * ((a + k * (b - a)) / 1000), 0, 0); }
  return m;
};
describe('MotionEstimator', () => {
  it('20 Hz and 5 Hz snapshots both read about 5 m/s', () => {
    for (const hz of [20, 5]) { const m = run(hz, 1000); expect(m.speed, `${hz} Hz`).toBeGreaterThan(4.8); expect(m.speed).toBeLessThan(5.2); expect(m.dirX).toBeCloseTo(1, 3); }
  });
  it('held samples (interp starvation) keep walking for 120 ms (Review Focus 4)', () => {
    const m = run(20, 1000);
    const x = 5;
    for (let t = 1016; t <= 1120; t += 16) { m.push(t, x, 0, 0); expect(m.speed, `t=${t}`).toBeGreaterThanOrEqual(ANIM.walk_min_mps); }
  });
  it('vertical speed from height', () => {
    const m = new MotionEstimator(ANIM.speed_smooth_ms);
    for (let t = 0; t <= 200; t += 16) m.push(t, 0, -5 * (t / 1000), 0);
    expect(m.vy).toBeCloseTo(-5, 0);
    expect(Math.abs(m.vy + 5)).toBeLessThan(0.15);
  });
  it('distance walked; a teleport resets', () => {
    const m = run(20, 1000);
    expect(m.dist).toBeCloseTo(5, 1);
    m.push(1100, 500, 0, 0);
    expect(m.speed).toBe(0);
  });
});
describe('sides', () => {
  it('sideOf facing yaw 0', () => {
    expect(sideOf(0, 0, 0, 0, -3)).toBe('F');
    expect(sideOf(0, 0, 0, 3, 0)).toBe('R');
    expect(sideOf(0, 0, 0, -3, 0)).toBe('L');
    expect(sideOf(0, 0, 0, 0, 3)).toBe('B');
    expect(sideOf(Math.PI / 2, 0, 0, -3, 0)).toBe('F');
  });
  it('stepSideOf', () => {
    expect(stepSideOf(0, 1, 0)).toBe('R');
    expect(stepSideOf(0, -1, 0)).toBe('L');
    expect(stepSideOf(0, 0, 0)).toBeNull();
  });
});
