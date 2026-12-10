// The sprint look (sim/sprint.go: held Shift runs × tuning sprint.speed_mul): drawing only. The walk clip's time
// follows the distance walked (walkClipTime), so a sprint already steps faster; on top of that the body leans
// into the run and kicks up a few dust puffs. Both the own body and the others' come from the drawn speed (the
// driver's motion estimate), so a remote needs no extra wire field: a body on foot, on the ground and not
// acting that moves clearly faster than the run speed is sprinting.

/** the forward lean at a full sprint (rad, about the feet) */
export const SPRINT_LEAN_RAD = 0.15;
/** the drawn speed (× run speed) where the sprint look starts, and where it is full */
const SPRINT_FROM = 1.12;
const SPRINT_FULL = 1.32;
/** how fast the look eases in and out (1/s) */
const SPRINT_EASE = 8;

/** 0..1: how much a body moving at speed (m/s) with this run speed looks like sprinting */
export function sprintWant(speed: number, runSpeed: number): number {
  if (!(runSpeed > 0)) return 0;
  const k = (speed / runSpeed - SPRINT_FROM) / (SPRINT_FULL - SPRINT_FROM);
  return Math.max(0, Math.min(1, k));
}

/** eases the shown sprint amount toward want over dt (s) */
export function sprintEase(cur: number, want: number, dt: number): number {
  return cur + (want - cur) * Math.min(1, dt * SPRINT_EASE);
}

/** the distance (m) between dust puffs while sprinting: about one footfall */
export const SPRINT_DUST_EVERY_M = 1.35;

/** dust puffs per footfall by effect tier (the fx budget, fxbudget.ts) */
export function sprintDustCount(tier: 'full' | 'lite' | 'mark' | 'none'): number {
  return tier === 'full' ? 3 : tier === 'lite' ? 1 : 0;
}
