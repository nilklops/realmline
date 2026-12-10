// Mouse-look spike filter. Chromium's pointer lock sometimes reports one mousemove with a huge movementX/Y that
// no hand made: the first events after requestPointerLock (and after an Alt / settings unlock → relock), after a
// focus or tab switch, and now and then mid-lock on Windows / WSLg (the OS cursor being re-centred). At 0.0025
// rad per px a 300 px spike turns the camera 43°, a 1200 px one nearly 180° (the "faces the opposite way"
// report), and a vertical one throws the pitch to its limit (the sky). The filter:
//   - drops the events of the first SETTLE_MS (at least SETTLE_EVENTS events) after a lock change, focus or
//     visibility change (reset());
//   - drops a single event whose size is over SPIKE_MIN_PX and over SPIKE_RATIO × the larger of the last two
//     moves: a real flick ramps up over several events, a spike comes out of nowhere.
// It works on raw pixels (before the sensitivity), so a high マウス感度 does not change what counts as a spike.

export const SETTLE_MS = 80;
export const SETTLE_EVENTS = 2;
export const SPIKE_MIN_PX = 250;
export const SPIKE_RATIO = 5;
/** the reference's floor (px): a mouse that was still does not make every move a spike */
const REF_FLOOR_PX = 25;
const RECENT = 8;
/** recent moves older than this (ms) are forgotten (a pause, then a flick starts from the floor) */
const RECENT_MS = 250;

export class LookFilter {
  private settleUntil = -Infinity;
  private settleLeft = 0;
  private readonly mags: number[] = [];
  private readonly ats: number[] = [];
  /** events dropped (debug, tests) */
  dropped = 0;
  /** debug: false passes every move (the GPU check measures with and without) */
  enabled = true;

  /** the lock, focus or page visibility changed at now (ms): the next moves settle */
  reset(now: number): void {
    this.settleUntil = now + SETTLE_MS;
    this.settleLeft = SETTLE_EVENTS;
    this.mags.length = this.ats.length = 0;
  }

  /** whether a move of (dx, dy) px at now (ms) is a real one (false: drop it) */
  accept(dx: number, dy: number, now: number): boolean {
    if (!this.enabled) return true;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
      this.dropped++;
      return false;
    }
    if (this.settleLeft > 0 || now < this.settleUntil) {
      this.settleLeft = Math.max(0, this.settleLeft - 1);
      this.dropped++;
      return false;
    }
    const m = Math.hypot(dx, dy);
    while (this.ats.length && now - this.ats[0] > RECENT_MS) {
      this.ats.shift();
      this.mags.shift();
    }
    const n = this.mags.length, ref = Math.max(REF_FLOOR_PX, n ? this.mags[n - 1] : 0, n > 1 ? this.mags[n - 2] : 0);
    if (m > SPIKE_MIN_PX && m > SPIKE_RATIO * ref) {
      this.dropped++;
      return false;
    }
    this.mags.push(m);
    this.ats.push(now);
    if (this.mags.length > RECENT) {
      this.mags.shift();
      this.ats.shift();
    }
    return true;
  }
}
