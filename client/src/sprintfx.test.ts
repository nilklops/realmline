import { describe, expect, it } from 'vitest';
import { SPRINT_DUST_EVERY_M, sprintDustCount, sprintEase, sprintWant } from './anim/sprint';
import { SprintDust } from './sprintfx';
import { STAMINA_LINGER_MS, staminaShare, staminaVisible } from './hud/stamina';
import { TUNING, walkSpeedMps } from './master';

describe('sprint look', () => {
  it('a run is no sprint; tuning sprint.speed_mul is a full one', () => {
    const run = walkSpeedMps();
    expect(sprintWant(run, run)).toBe(0);
    expect(sprintWant(run * 1.05, run)).toBe(0);
    expect(sprintWant(run * TUNING.sprint.speed_mul, run)).toBe(1);
    expect(sprintWant(0, 0)).toBe(0);
    expect(sprintEase(0, 1, 1)).toBe(1);
    expect(sprintEase(0, 1, 0.05)).toBeCloseTo(0.4);
  });

  it('dust: about one puff per footfall while sprinting, none walking, by tier', () => {
    const spawned: number[][] = [];
    const d = new SprintDust({ lit: { spawn: (s: { pos: number[] }) => spawned.push([...s.pos]) } } as never);
    let asked = 0;
    const tier = () => (asked++, 'full' as const);
    for (let i = 0; i <= 100; i++) d.frame(1, 1, 0, 0, -i * 0.1, 0, tier); // 10 m forward
    const puffs = Math.floor(10 / SPRINT_DUST_EVERY_M + 0.5);
    expect(asked).toBeGreaterThanOrEqual(puffs - 1);
    expect(asked).toBeLessThanOrEqual(puffs + 1);
    expect(spawned.length).toBe(asked * sprintDustCount('full'));
    // behind the feet (forward is -z here)
    expect(spawned.every((p) => p[1] >= 0 && p[1] < 0.2)).toBe(true);
    const n = spawned.length;
    for (let i = 0; i <= 100; i++) d.frame(2, 0.3, 0, 0, -i * 0.1, 0, tier); // not sprinting
    expect(spawned.length).toBe(n);
    expect(sprintDustCount('lite')).toBe(1);
    expect(sprintDustCount('mark')).toBe(0);
    expect(sprintDustCount('none')).toBe(0);
  });
});

describe('stamina bar', () => {
  it('share from StaminaUsed; shows while not full, lingers then fades', () => {
    expect(staminaShare(0, 100)).toBe(1);
    expect(staminaShare(25, 100)).toBe(0.75);
    expect(staminaShare(150, 100)).toBe(0);
    expect(staminaVisible(1, -Infinity, 1000)).toBe(false);
    expect(staminaVisible(0.5, -Infinity, 1000)).toBe(true);
    expect(staminaVisible(1, 1000, 1000 + STAMINA_LINGER_MS - 1)).toBe(true);
    expect(staminaVisible(1, 1000, 1000 + STAMINA_LINGER_MS)).toBe(false);
  });
});
