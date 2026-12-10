// How far behind the server clock a remote body is drawn (its interpolation delay), per body.
//
// The match sends a body on near ticks (20 Hz) within config replication_close_m of the viewer (or within near_m while
// it is in an action), on mid ticks (10 Hz) out to tuning near_m and on far ticks (5 Hz) beyond it
// (server/replicate.go), and a crowd can stretch any of them. One fixed delay (tuning interp_delay_ms, 100 ms) covers the
// near spacing (two 30 Hz ticks, 67 ms) plus a little jitter, but not the far one: a far body's 200 ms gaps ran the
// buffer dry for about half of every gap, so it stood still, then jumped (「遠くの敵がカクカク」).
//
// Each body therefore gets its own delay: interp_delay_ms plus however much its snapshot spacing exceeds the near
// spacing. The spacing is the largest recent gap between its samples (decaying slowly, so one quick pair does not
// shrink it), or the mid/far spacing as soon as the body nears replication_close_m/near_m (so it has slowed into the
// longer delay before its first longer gap). The delay eases toward its target at DELAY_SLEW (a 20 % slower or faster clock for a moment), never
// jumping, so the body never steps back or skips ahead.
import { MASTER, TUNING } from './master';

/** the delay moves toward its target at most this many ms per ms of wall time */
export const DELAY_SLEW = 0.2;
/** the measured spacing falls back toward a shorter gap by this fraction per sample */
export const GAP_DECAY = 0.08;
/** gaps longer than this (ms) are a body coming back into view, not its rate: ignored */
export const GAP_MAX_MS = 600;
/** a body this many metres inside near_m is already treated as far (it gets the longer delay before it crosses) */
export const FAR_LEAD_M = 10;

/** the longest spacing of samples sent at `hz` on a `tickHz` server (ms): the due ticks round to whole ticks */
export function sendGapMs(hz: number, tickHz: number): number {
  return (Math.ceil(tickHz / Math.max(1e-6, hz)) * 1000) / tickHz;
}

const TICK_HZ = Number(MASTER.config.server_tick_hz) || 30;
/** the near and far spacing of the match's replication (ms) */
export const NEAR_GAP_MS = sendGapMs(Number(MASTER.config.near_replication_hz) || 20, TICK_HZ);
export const FAR_GAP_MS = sendGapMs(Number(MASTER.config.far_replication_hz) || 5, TICK_HZ);
/** the mid ring's spacing (config mid_replication_hz; absent: the near one) */
export const MID_GAP_MS = sendGapMs(Number(MASTER.config.mid_replication_hz) || Number(MASTER.config.near_replication_hz) || 20, TICK_HZ);
/** tuning near_m: the server's near tier radius (horizontal) */
export const NEAR_M = Number(TUNING.near_m) || 60;
/** config replication_close_m: within it every body is sent at the near rate (absent: near_m, no mid ring) */
export const CLOSE_M = Math.min(NEAR_M, Number(MASTER.config.replication_close_m) || NEAR_M);

/** the next spacing estimate after a gap of `gap` ms (the larger at once, a smaller one slowly) */
export function nextGap(est: number, gap: number): number {
  if (!(gap > 0) || gap > GAP_MAX_MS) return est;
  return gap >= est ? gap : est + (gap - est) * GAP_DECAY;
}

/** the spacing a body `distM` (horizontal) from the viewer will be sent at: far near the near_m edge and beyond, mid
 * near the replication_close_m edge and beyond (a body in an action there comes faster: the buffer just holds more) */
export function expectedGap(distM: number): number {
  if (distM > NEAR_M - FAR_LEAD_M) return FAR_GAP_MS;
  return distM > CLOSE_M - FAR_LEAD_M && CLOSE_M < NEAR_M ? MID_GAP_MS : 0;
}

/** the delay (ms) a body sent every `gapMs` wants: interp_delay_ms covers the near spacing, the rest is added */
export function targetDelay(gapMs: number, baseMs = TUNING.interp_delay_ms, nearGapMs = NEAR_GAP_MS): number {
  return baseMs + Math.max(0, Math.min(gapMs, GAP_MAX_MS) - nearGapMs);
}

/** `cur` eased toward `target` over `dtMs` of wall time (NaN: a new body starts at its target) */
export function easeDelay(cur: number, target: number, dtMs: number): number {
  if (!Number.isFinite(cur)) return target;
  const step = DELAY_SLEW * Math.max(0, dtMs);
  return cur < target ? Math.min(target, cur + step) : Math.max(target, cur - step);
}
