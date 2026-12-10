// Skill phase -> clip time, walk-by-distance and layer fades (spec 6.5, 6.7).
import { stepTiming, walkSpeedMps } from '../master';
import type { ClipMarkers } from './bake';

export type { ClipMarkers } from './bake';

/** s per full walk cycle (two steps) */
export const WALK_T = 0.36;
/** metres per walk cycle: the tuned walk speed x WALK_T (6.5 m/s -> 2.34 m), not the plan's 1.8 */
export const WALK_CYCLE_M = walkSpeedMps() * WALK_T;

/** side step phases (s), from the tuned sim timing (Task 38): the still startup, the move, the recovery */
export const STEP_READY_T = stepTiming().startupMs / 1000;
export const STEP_MOVE_T = stepTiming().moveMs / 1000;
export const STEP_RECOVERY_T = stepTiming().recoveryMs / 1000;

/** A': the active window stretched over every hit of a multi-hit skill (ms) */
export const effectiveActive = (A: number, n: number, iv: number): number => (n - 1) * iv + A;

/** ms from t0 at which each hit lands: S + i*iv */
export function contactTimes(S: number, n: number, iv: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(S + i * iv);
  return out;
}

/**
 * e (ms since t0) -> clip seconds. Piecewise-linear through the knots; e is clamped to [0, S+A'+R].
 * Contacts beyond the clip's own markers are dropped (plan D5).
 */
export function mapSkillTime(e: number, S: number, Aeff: number, R: number, n: number, iv: number,
                             clip: { duration: number; markers: ClipMarkers }): number {
  const m = clip.markers;
  const knots: Array<[number, number]> = [[0, 0]];
  if (m.contact.length > 0) {
    const lead = Math.min((m.contact[0] - m.windEnd) * 1000, 0.5 * S);
    knots.push([S - lead, m.windEnd]);
    const k = Math.min(n, m.contact.length);
    for (let i = 0; i < k; i++) knots.push([S + i * iv, m.contact[i]]);
    knots.push([S + Aeff, m.followEnd]);
  } else {
    knots.push([S, m.windEnd]);
    if (Aeff > 0) knots.push([S + Aeff, m.followEnd]);
  }
  knots.push([S + Aeff + R, clip.duration]);
  // equal e merges, the later clip time is kept
  const ks: Array<[number, number]> = [];
  for (const k of knots) {
    if (ks.length && ks[ks.length - 1][0] === k[0]) ks[ks.length - 1] = k; else ks.push(k);
  }
  const end = ks[ks.length - 1][0];
  const x = Math.min(Math.max(e, 0), end);
  if (x <= ks[0][0]) return ks[0][1];
  for (let i = 1; i < ks.length; i++) {
    const [e1, c1] = ks[i];
    if (x <= e1) {
      // a knot itself maps exactly (no rounding off the clip's end)
      if (x === e1) return c1;
      const [e0, c0] = ks[i - 1];
      return c0 + ((c1 - c0) * (x - e0)) / (e1 - e0);
    }
  }
  return ks[ks.length - 1][1];
}

/** walk clip time from distance walked: ((distM / WALK_CYCLE_M) mod 1) x WALK_T */
export function walkClipTime(distM: number): number {
  const c = distM / WALK_CYCLE_M;
  return (c - Math.floor(c)) * WALK_T;
}

/** smoothstep(clamp(since / fadeIn, 0, 1)); 1 when fadeIn <= 0 */
export function fadeWeight(sinceMs: number, fadeInMs: number): number {
  if (fadeInMs <= 0) return 1;
  const k = Math.min(Math.max(sinceMs / fadeInMs, 0), 1);
  return k * k * (3 - 2 * k);
}

// ---------------------------------------------------------------- hitstop (M3, spec 6.11)

/** a hitstop on a layer's own clock: `at` ms since the layer's start, lasting `ms` */
export interface StopE { at: number; ms: number }

/** ms of layer time the stops have taken by e: each stop runs the layer at `rate` for its length */
function lost(e: number, stops: readonly StopE[], rate: number): number {
  let l = 0;
  for (const s of stops) l += Math.min(Math.max(e - s.at, 0), s.ms) * (1 - rate);
  return l;
}

/**
 * The skill clock under hitstops: slowed to `rate` inside each stop, then (from recovery, after the last
 * stop) running at up to `catchupMax`× until the lost time is back; exactly e from S + A' + R on.
 */
export function skillClock(e: number, S: number, Aeff: number, R: number, stops: readonly StopE[], rate: number, catchupMax: number): number {
  const Rs = S + Aeff, T = Rs + R;
  if (e >= T) return e;
  let c0 = Rs;
  for (const s of stops) if (s.at < e) c0 = Math.max(c0, s.at + s.ms);
  const l = lost(e, stops, rate);
  return e - l + Math.min(l, (catchupMax - 1) * Math.max(0, e - c0));
}

/** layer time under hitstops with no catch-up (reaction layers of a pure receiver) */
export function slowedElapsed(e: number, stops: readonly StopE[], rate: number): number {
  return e - lost(e, stops, rate);
}
