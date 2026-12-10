import { describe, expect, it } from 'vitest';
import { CameraFeel, type FeelOut, fovAt, kickAt, wobble } from './camfeel';
import { FXT } from './master';

const F = FXT.feel;
const out = (): FeelOut => ({ shift: [0, 0, 0], yaw: 0, pitch: 0, roll: 0, fovDeg: 0 });
const turn = (o: FeelOut) => Math.hypot(o.yaw, o.pitch, o.roll);

describe('camera feel', () => {
  it('the noise is smooth and bounded', () => {
    let prev = wobble(0, 1.3), maxStep = 0;
    for (let t = 0.001; t < 2; t += 0.001) {
      const v = wobble(t, 1.3);
      expect(Math.abs(v)).toBeLessThanOrEqual(1);
      maxStep = Math.max(maxStep, Math.abs(v - prev));
      prev = v;
    }
    // at 1 ms steps a smooth wave moves far less than white noise would
    expect(maxStep).toBeLessThan(0.2);
  });

  it('trauma drains at trauma_decay_per_s, and the shake grows with its square', () => {
    const c = new CameraFeel();
    c.add(0, 0.5);
    expect(c.traumaAtTime(0)).toBeCloseTo(0.5);
    expect(c.traumaAtTime(100)).toBeCloseTo(0.5 - F.trauma_decay_per_s * 0.1);
    expect(c.traumaAtTime(5000)).toBe(0);
    const a = new CameraFeel(), b = new CameraFeel();
    a.add(0, 0.3);
    b.add(0, 0.6);
    let ra = 0, rb = 0;
    for (let t = 0; t < 60; t += 3) {
      ra = Math.max(ra, turn(a.sample(t, out())));
      rb = Math.max(rb, turn(b.sample(t, out())));
    }
    expect(rb / ra).toBeGreaterThan(3);
    expect(rb).toBeLessThanOrEqual(Math.hypot(F.max_yaw_deg, F.max_pitch_deg, F.max_roll_deg) * (Math.PI / 180));
  });

  it('hits of one moment (an area skill over a crowd) add trauma once and a quarter after it', () => {
    const c = new CameraFeel();
    for (let i = 0; i < 8; i++) c.add(1000, 0.2);
    expect(c.traumaAtTime(1000)).toBeCloseTo(0.2 + 7 * 0.2 * F.same_moment_mul);
    expect(c.traumaAtTime(1000)).toBeLessThan(1);
  });

  it('a kick rises fast, springs back, and pushes along its direction', () => {
    expect(kickAt(-1)).toBe(0);
    expect(kickAt(F.kick_rise_ms)).toBeCloseTo(1);
    expect(kickAt(F.kick_rise_ms + F.kick_tau_ms)).toBeCloseTo(Math.exp(-1));
    expect(kickAt(F.kick_rise_ms + 10 * F.kick_tau_ms)).toBe(0);
    const c = new CameraFeel();
    c.kick(0, 0, 0, 2, 0.1);
    const o = c.sample(F.kick_rise_ms, out());
    expect(o.shift[2]).toBeCloseTo(0.1);
    expect(o.shift[0]).toBeCloseTo(0);
  });

  it('the FOV punch narrows the view and eases back; a weaker one never cuts a stronger short', () => {
    expect(fovAt(0)).toBe(1);
    expect(fovAt(F.fov_ms)).toBe(0);
    const c = new CameraFeel();
    c.fov(0, F.kill_fov_deg);
    expect(c.sample(0, out()).fovDeg).toBeCloseTo(-F.kill_fov_deg);
    c.fov(10, F.heavy_fov_deg);
    expect(c.sample(10, out()).fovDeg).toBeLessThan(-F.heavy_fov_deg);
    expect(c.sample(F.fov_ms + 20, out()).fovDeg).toBeCloseTo(0);
  });

  it('the 揺れ setting 0 turns all of it off', () => {
    const c = new CameraFeel();
    c.strength = 0;
    c.add(0, 1);
    c.kick(0, 1, 0, 0, 0.2);
    c.fov(0, 4);
    const o = c.sample(F.kick_rise_ms, out());
    expect([turn(o), Math.hypot(...o.shift), o.fovDeg]).toEqual([0, 0, -0]);
  });
});
