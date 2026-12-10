// The frame governor (perf, 2026-12-09): when frames stay slow it lowers the cost of a frame a step at a time, and
// raises it again when there is room. The steps only touch what does not pop (the pixel ratio, the bloom's
// resolution, how often the sun's shadow map is redrawn); the preset the player chose (画質) is never changed.
// A step that does not make frames faster (a display capped at 30 Hz, a slow network tab in front) is taken back
// and no further step is tried for a while.

export interface GovernorStep {
  /** the renderer's pixel ratio × this */
  pixelScale: number;
  /** the bloom's first mip at this share of the frame (0.5: three's default) */
  bloomScale: number;
  /** the sun's shadow map is redrawn every this many frames */
  shadowEvery: number;
}

export const GOVERNOR_STEPS: readonly GovernorStep[] = [
  { pixelScale: 1, bloomScale: 0.5, shadowEvery: 1 },
  { pixelScale: 0.85, bloomScale: 0.25, shadowEvery: 1 },
  { pixelScale: 0.7, bloomScale: 0.25, shadowEvery: 2 },
  { pixelScale: 0.55, bloomScale: 0.25, shadowEvery: 2 },
];

export interface GovernorKnobs {
  /** a window (ms of frames) is judged as a whole */
  windowMs: number;
  /** a window whose mean frame is longer than this (ms) is slow: two in a row step down */
  slowMs: number;
  /** a window whose mean frame is shorter than this (ms) is fast: `upWindows` in a row step up */
  fastMs: number;
  upWindows: number;
  /** a step down must shorten the mean frame by this share, else it is taken back */
  gain: number;
  /** after a step was taken back: no step down for this many windows */
  holdWindows: number;
}

export const GOVERNOR: GovernorKnobs = { windowMs: 2000, slowMs: 1000 / 48, fastMs: 1000 / 58, upWindows: 5, gain: 0.08, holdWindows: 30 };

export class FrameGovernor {
  /** the index into GOVERNOR_STEPS in force */
  level = 0;
  private sum = 0;
  private n = 0;
  private slow = 0;
  private fast = 0;
  private hold = 0;
  /** the mean frame (ms) of the window before the last step down (null: no step to judge) */
  private before: number | null = null;
  /** each time a step up is followed by a step down again, stepping up waits longer */
  private upWait: number;

  constructor(private readonly k: GovernorKnobs = GOVERNOR, private readonly steps: number = GOVERNOR_STEPS.length) {
    this.upWait = k.upWindows;
  }

  /** one frame's interval (ms); returns true when the level changed. A long stall (a hidden tab, a load) is not counted. */
  frame(ms: number): boolean {
    if (!(ms > 0) || ms > 500) return false;
    this.sum += ms;
    this.n++;
    if (this.sum < this.k.windowMs) return false;
    const mean = this.sum / this.n;
    this.sum = 0;
    this.n = 0;
    return this.window(mean);
  }

  private window(mean: number): boolean {
    const k = this.k;
    if (this.before !== null) {
      // the window after a step down: did it help?
      const helped = mean <= this.before * (1 - k.gain);
      this.before = null;
      if (!helped) {
        this.level--;
        this.hold = k.holdWindows;
        this.slow = this.fast = 0;
        return true;
      }
    }
    if (this.hold > 0) this.hold--;
    if (mean > k.slowMs) {
      this.fast = 0;
      if (++this.slow >= 2 && this.level < this.steps - 1 && this.hold === 0) {
        this.slow = 0;
        this.level++;
        this.before = mean;
        // stepping up brought the slow frames back: wait longer before the next try
        if (this.justUp) this.upWait = Math.min(this.upWait * 2, k.upWindows * 16);
        this.justUp = false;
        return true;
      }
      return false;
    }
    this.slow = 0;
    if (mean < k.fastMs && this.level > 0) {
      if (++this.fast >= this.upWait) {
        this.fast = 0;
        this.level--;
        this.justUp = true;
        return true;
      }
    } else this.fast = 0;
    return false;
  }
  private justUp = false;

  reset(): void {
    this.level = 0;
    this.sum = this.n = this.slow = this.fast = this.hold = 0;
    this.before = null;
    this.justUp = false;
    this.upWait = this.k.upWindows;
  }
}
