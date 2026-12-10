// The fx distance budget (mass-war spec 7.2, round 8): one place that decides how much of an effect is drawn, so a
// 50 対 50 fight stays readable and cheap. Every effect spawn asks tier(who, x, z, kind): 'full', 'lite' (fewer
// cubes, no light, shorter), 'mark' (one cheap flash) or 'none'. The bands come from who it belongs to and how far
// it is from me; then others' effects are charged to a per-frame and per-second budget (over budget: one tier
// down, never below 'mark'). Effect glows ("lights": impact flashes, cast glints) are capped to the nearest few
// per frame. Mine and hits on me are always full and never charged.
import { FXT, type FxBudgetTuning } from './master';

/** whose effect it is, seen from me: mine (or a hit on me), my target's, an ally's, an enemy's, anyone else's */
export type FxWho = 'self' | 'target' | 'ally' | 'enemy' | 'other';
export type FxTier = 'full' | 'lite' | 'mark' | 'none';
/**
 * what is spawned: a hit's sparks and debris, a shot's impact, a cast's effects (glint, slash, area), a barrage
 * landing (gameplay information: a mark to info_m), a status look on a body, a projectile's tail and halo
 */
export type FxBudgetKind = 'hit' | 'impact' | 'cast' | 'barrage' | 'status' | 'proj';

export const FX_TIERS: readonly FxTier[] = ['full', 'lite', 'mark', 'none'];
export type TierCounts = Record<FxTier, number>;
const zero = (): TierCounts => ({ full: 0, lite: 0, mark: 0, none: 0 });

/**
 * The tier by who and distance alone (no budget). Mine: full. Others' hits on others: lite within lite_m, else
 * none (item 4: never full). My target's: full within target_full_m. Others: full within full_m, lite within
 * lite_m, mark within mark_m, none beyond; a barrage landing keeps its mark to info_m.
 */
export function fxTier(who: FxWho, distM: number, kind: FxBudgetKind, T: FxBudgetTuning = FXT.budget): FxTier {
  if (who === 'self') return 'full';
  if (kind === 'hit' && who === 'other') return distM <= T.lite_m ? 'lite' : 'none';
  const full = who === 'target' ? Math.max(T.full_m, T.target_full_m) : T.full_m;
  if (distM <= full) return 'full';
  if (distM <= T.lite_m) return 'lite';
  if (distM <= T.mark_m) return 'mark';
  return kind === 'barrage' && distM <= T.info_m ? 'mark' : 'none';
}

/** the debug counters (Game.fxStats().budget): spawns per tier in the last whole second, lights granted and denied */
export interface FxBudgetStats {
  on: boolean;
  perSec: TierCounts;
  /** how many of perSec were downgraded by the budget (not by distance) */
  downPerSec: number;
  lightsPerSec: number;
  lightsDeniedPerSec: number;
  /** status looks drawn per tier on the last frame (bodies × statuses) */
  status: TierCounts;
}

/**
 * The budget of one game: frame() once per frame with my position, then tier() per spawn and light() per glow.
 * enabled false (?fxbudget=0): every spawn is full and every light granted, still counted (to measure).
 */
export class FxBudget {
  enabled = true;
  private x = 0;
  private z = 0;
  private frameFull = 0;
  private frameLite = 0;
  private secAt = NaN;
  private secFull = 0;
  private secLite = 0;
  private cur = zero();
  private last = zero();
  private curDown = 0;
  private lastDown = 0;
  private curLights = 0;
  private lastLights = 0;
  private curDenied = 0;
  private lastDenied = 0;
  private statusCur = zero();
  private statusLast = zero();
  /** this frame's light requests (distances) and the cut from the last frame: the lights-th nearest */
  private readonly lightReq: number[] = [];
  private lightCut = Infinity;
  private lightUsed = 0;

  constructor(private readonly T: FxBudgetTuning = FXT.budget) {}

  /** starts a frame at now (ms) with me at (x, z): the frame budget refills, a new second rolls the counters */
  frame(now: number, x: number, z: number): void {
    this.x = x;
    this.z = z;
    this.frameFull = this.frameLite = 0;
    if (Number.isNaN(this.secAt)) this.secAt = now;
    if (now - this.secAt >= 1000) {
      this.secAt = now - ((now - this.secAt) % 1000);
      this.secFull = this.secLite = 0;
      this.last = this.cur;
      this.cur = zero();
      this.lastDown = this.curDown;
      this.lastLights = this.curLights;
      this.lastDenied = this.curDenied;
      this.curDown = this.curLights = this.curDenied = 0;
    }
    const req = this.lightReq, n = this.T.lights;
    if (req.length > n) {
      req.sort((a, b) => a - b);
      this.lightCut = req[n - 1];
    } else this.lightCut = Infinity;
    req.length = 0;
    this.lightUsed = 0;
    this.statusLast = this.statusCur;
    this.statusCur = zero();
  }

  /** the horizontal distance from me (m) */
  dist(x: number, z: number): number {
    return Math.hypot(x - this.x, z - this.z);
  }

  /** the tier of an effect of `who` at (x, z), charged to the budget (not for status looks: see statusTier) */
  tier(who: FxWho, x: number, z: number, kind: FxBudgetKind): FxTier {
    if (!this.enabled) return this.count('full');
    const want = fxTier(who, this.dist(x, z), kind, this.T);
    if (who === 'self') return this.count(want);
    const got = this.charge(want);
    if (got !== want) this.curDown++;
    return this.count(got);
  }

  /** a status look's tier on a body at (x, z) this frame: by distance only (it is drawn every frame, not spawned once) */
  statusTier(who: FxWho, x: number, z: number): FxTier {
    const t = this.enabled ? fxTier(who, this.dist(x, z), 'status', this.T) : 'full';
    this.statusCur[t]++;
    return t;
  }

  /** whether a glow at (x, z) gets its light this frame: the `lights` nearest of the last frame's requests (mine: d = 0) */
  light(x: number, z: number): boolean {
    if (!this.enabled) {
      this.curLights++;
      return true;
    }
    const d = this.dist(x, z);
    this.lightReq.push(d);
    if (this.lightUsed < this.T.lights && d <= this.lightCut) {
      this.lightUsed++;
      this.curLights++;
      return true;
    }
    this.curDenied++;
    return false;
  }

  stats(): FxBudgetStats {
    return {
      on: this.enabled, perSec: { ...this.last }, downPerSec: this.lastDown, lightsPerSec: this.lastLights, lightsDeniedPerSec: this.lastDenied,
      status: { ...this.statusLast },
    };
  }

  /** others' spawns: a full one over the frame or second budget is lite; a lite one over its budget is a mark */
  private charge(t: FxTier): FxTier {
    const T = this.T;
    if (t === 'full') {
      if (this.frameFull < T.frame_full && this.secFull < T.sec_full) {
        this.frameFull++;
        this.secFull++;
        return 'full';
      }
      t = 'lite';
    }
    if (t === 'lite') {
      if (this.frameLite < T.frame_lite && this.secLite < T.sec_lite) {
        this.frameLite++;
        this.secLite++;
        return 'lite';
      }
      return 'mark';
    }
    return t;
  }

  private count(t: FxTier): FxTier {
    this.cur[t]++;
    return t;
  }
}

/** whether the URL turns the budget off (?fxbudget=0) */
export function fxBudgetWanted(search: string): boolean {
  return new URLSearchParams(search).get('fxbudget') !== '0';
}
