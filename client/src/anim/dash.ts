// Visual dash arcs (spec 6.9). The server moves a dashing body at once at t0 + S; on screen the body
// (the rig's `motion` node) instead follows an arc from where the window began to where the dash ends,
// and the difference to `root` (the sim position, never touched) settles to 0 over ANIM.dash_settle_ms
// after the window. Pure maths here; SkinRig owns when an arc begins, retargets and resets.
import type { Action } from '../actors';
import type { V3 } from '../camera';
import { ANIM, type DashShape, TUNING, type VisualDash, skill } from '../master';

/** a root step at least this long (m) inside the window re-aims the rest of the arc at the new root */
export const DASH_RETARGET_M = 2;

/** the arc window in skill time e (ms): [start_frac·S, S + A + end_add_ms] */
export function dashWindow(a: Action, vd: VisualDash): [number, number] {
  return [vd.start_frac * a.startup, a.startup + a.active + vd.end_add_ms];
}

/** arc height share at u in [0,1]: fast rise, a hang at the apex (1 − |2u − 1|^2.2) */
export const arcOf = (u: number): number => {
  const c = Math.min(1, Math.max(0, u));
  return 1 - Math.abs(2 * c - 1) ** 2.2;
};

/** the dash length along the cast yaw (m); a backstep is negative */
export function dashRange(skillId: string, shape: DashShape): number {
  if (shape === 'back') return -(TUNING.backstep_m[skillId] ?? 0);
  return skill(skillId)?.range_m ?? 0;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** the end point a `move` message gives a visual dash, or null for anything else */
export function moveTarget(m: { id?: unknown; skill?: unknown; pos?: unknown }): { id: number; pos: V3 } | null {
  if (!finite(m.id) || typeof m.skill !== 'string' || !Object.hasOwn(ANIM.visual_dash, m.skill)) return null;
  const p = m.pos;
  if (!Array.isArray(p) || p.length !== 3 || !p.every(finite)) return null;
  return { id: m.id, pos: [p[0], p[1], p[2]] };
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const uOf = (e: number, win: [number, number]): number => (win[1] > win[0] ? clamp01((e - win[0]) / (win[1] - win[0])) : 1);

export class DashArc {
  private on = false;
  /** the start of the current straight segment (P0, or base(u) at the last retarget) and its u */
  private readonly pr: V3 = [0, 0, 0];
  private ur = 0;
  private readonly p1: V3 = [0, 0, 0];
  /** a target given while inactive, for the next begin */
  private pending: V3 | null = null;
  /** retargets not yet resolved (their u needs the window, which offset brings) */
  private retargets: { p: V3; e: number; fwd: boolean }[] = [];
  /** the dash direction on the ground (unit; backward for a backstep) */
  private readonly dir: [number, number] = [0, -1];
  private readonly lastOff: V3 = [0, 0, 0];
  private lastE = -Infinity;
  private fading = false;
  private readonly endOff: V3 = [0, 0, 0];
  private endE = 0;

  get active(): boolean {
    return this.on;
  }

  /** past the window: the offset settles to 0 */
  get settling(): boolean {
    return this.on && this.fading;
  }

  /**
   * P0 = p0, P1 = the pending target, else p0 + (−sin yaw, 0, −cos yaw)·rangeM. The dash
   * direction (forward-only retargets) is the yaw's forward times dirSign (−1 for a backstep).
   */
  begin(p0: V3, yaw: number, rangeM: number, dirSign: number = Math.sign(rangeM) || 1): void {
    const pend = this.pending;
    this.reset();
    this.on = true;
    this.dir[0] = -Math.sin(yaw) * dirSign;
    this.dir[1] = -Math.cos(yaw) * dirSign;
    this.pr[0] = p0[0]; this.pr[1] = p0[1]; this.pr[2] = p0[2];
    this.ur = 0;
    if (pend) {
      this.p1[0] = pend[0]; this.p1[1] = pend[1]; this.p1[2] = pend[2];
    } else {
      this.p1[0] = p0[0] - Math.sin(yaw) * rangeM;
      this.p1[1] = p0[1];
      this.p1[2] = p0[2] - Math.cos(yaw) * rangeM;
    }
  }

  /**
   * re-aims the rest of the arc at p1 from skill time e; inactive → kept for the next begin.
   * forwardOnly (the own body's root steps): dropped when p1 is behind the current end point along the dash.
   */
  retarget(p1: V3, e: number, forwardOnly = false): void {
    if (!this.on) {
      this.pending = [p1[0], p1[1], p1[2]];
      return;
    }
    if (this.fading) return;
    this.retargets.push({ p: [p1[0], p1[1], p1[2]], e, fwd: forwardOnly });
  }


  /** world body position minus root for skill time e (written to out) */
  offset(e: number, win: [number, number], vd: VisualDash, root: V3, out: V3): V3 {
    if (!this.on) {
      out[0] = out[1] = out[2] = 0;
      return out;
    }
    const w1 = win[1];
    if (e <= w1 && !this.fading) {
      for (const r of this.retargets) {
        if (r.fwd && (r.p[0] - this.p1[0]) * this.dir[0] + (r.p[2] - this.p1[2]) * this.dir[1] < -1e-6) continue;
        const ur = uOf(r.e, win);
        this.base(ur, this.pr);
        this.ur = ur;
        this.p1[0] = r.p[0]; this.p1[1] = r.p[1]; this.p1[2] = r.p[2];
      }
      this.retargets.length = 0;
      const u = uOf(e, win);
      this.base(u, out);
      if (vd.shape !== 'run') out[1] += arcOf(u) * vd.height_m;
      out[0] -= root[0]; out[1] -= root[1]; out[2] -= root[2];
      this.lastOff[0] = out[0]; this.lastOff[1] = out[1]; this.lastOff[2] = out[2];
      this.lastE = e;
      return out;
    }
    if (!this.fading) {
      this.fading = true;
      this.retargets.length = 0;
      this.endOff[0] = this.lastOff[0]; this.endOff[1] = this.lastOff[1]; this.endOff[2] = this.lastOff[2];
      this.endE = Number.isFinite(this.lastE) ? this.lastE : w1;
    }
    const k = clamp01((e - this.endE) / ANIM.dash_settle_ms);
    if (k >= 1) {
      this.reset();
      out[0] = out[1] = out[2] = 0;
      return out;
    }
    const f = 1 - (3 * k * k - 2 * k * k * k);
    out[0] = this.endOff[0] * f; out[1] = this.endOff[1] * f; out[2] = this.endOff[2] * f;
    return out;
  }

  /**
   * u in [0, 1] of the straight path's point nearest (x, z) (the last retarget's end point counts), or
   * null while inactive or settling: when the drawn body passes a body standing at (x, z).
   */
  nearestU(x: number, z: number): number | null {
    if (!this.on || this.settling) return null;
    const p1 = this.retargets.length ? this.retargets[this.retargets.length - 1].p : this.p1;
    const dx = p1[0] - this.pr[0], dz = p1[2] - this.pr[2], len2 = dx * dx + dz * dz;
    const t = len2 > 1e-9 ? clamp01(((x - this.pr[0]) * dx + (z - this.pr[2]) * dz) / len2) : 1;
    return this.ur + t * (1 - this.ur);
  }

  /** the straight-line point at u (without the arc height) */
  private base(u: number, out: V3): void {
    const d = 1 - this.ur;
    const t = d > 1e-9 ? (u - this.ur) / d : 1;
    out[0] = this.pr[0] + (this.p1[0] - this.pr[0]) * t;
    out[1] = this.pr[1] + (this.p1[1] - this.pr[1]) * t;
    out[2] = this.pr[2] + (this.p1[2] - this.pr[2]) * t;
  }

  /** inactive, offset 0, pending dropped */
  reset(): void {
    this.on = false;
    this.fading = false;
    this.ur = 0;
    this.retargets.length = 0;
    this.lastOff[0] = this.lastOff[1] = this.lastOff[2] = 0;
    this.lastE = -Infinity;
    this.pending = null;
  }
}

const smoothstep = (k: number): number => k * k * (3 - 2 * k);

/**
 * The own body's drawn position through and after a dash (Task 33). The own root lags the arc (the
 * server's `move` comes back a round trip later) or runs ahead of it (a cast re-based late), so the own
 * body follows the desired position d (root + the arc's offset) with two limits along the dash direction:
 * it never moves back (it holds at the landing point until root is within ANIM.dash_hold_m and has stopped
 * advancing, or ANIM.dash_hold_max_ms pass; then it blends back over ANIM.dash_settle_ms, longer when the
 * way back would beat the speed cap), and it moves
 * forward at most at a capped speed (no warp). Across the dash it takes d as it is; past the window the
 * caller passes d with no offset along the dash (dropAlong), so the hold replaces the arc's settle there.
 * Remotes do not use this.
 */
export class DashFollow {
  private on = false;
  /** the first step adopts d as it is */
  private fresh = false;
  private readonly b: V3 = [0, 0, 0];
  private readonly dir: [number, number] = [0, -1];
  /** forward speed cap (m/ms) */
  private vmax = Infinity;
  private last = 0;
  private lastPD = 0;
  private holdSince: number | null = null;
  private relT: number | null = null;
  private relG = 0;
  private relMs = 1;

  get active(): boolean {
    return this.on;
  }

  /** the drawn body position (world) of the last step */
  get body(): Readonly<V3> {
    return this.b;
  }

  /**
   * starts (or re-aims) following at the clock now: from b (world; null → the next step's d), along the
   * yaw's forward × dirSign, the forward speed capped at vmax (m/ms; 0 or less → no cap)
   */
  begin(b: Readonly<V3> | null, yaw: number, dirSign: number, vmax: number, now: number): void {
    this.fresh = b === null;
    if (b) { this.b[0] = b[0]; this.b[1] = b[1]; this.b[2] = b[2]; }
    this.dir[0] = -Math.sin(yaw) * dirSign;
    this.dir[1] = -Math.cos(yaw) * dirSign;
    this.vmax = vmax > 0 ? vmax : Infinity;
    if (!this.on || b === null) this.last = now; // a re-aim keeps the clock, so its first step moves
    this.on = true;
    this.lastPD = this.b[0] * this.dir[0] + this.b[2] * this.dir[1];
    this.holdSince = null;
    this.relT = null;
  }

  /** removes the part of a world offset o along the dash (in place): past the window d is root along the dash */
  dropAlong(o: V3): V3 {
    const a = o[0] * this.dir[0] + o[2] * this.dir[1];
    o[0] -= this.dir[0] * a;
    o[2] -= this.dir[1] * a;
    return o;
  }

  /** ends the hold at the next step (the dash was cut short: castFail) */
  release(): void {
    if (this.on && this.relT === null) this.holdSince = -Infinity;
  }

  /**
   * the body position for the desired position d at the clock now (written to out). arc: the DashArc's
   * phase ('window': inside the window, no release; 'settle': past it; 'off': ended, following may end)
   */
  step(d: Readonly<V3>, now: number, arc: 'window' | 'settle' | 'off', out: V3): V3 {
    const dt = Math.max(0, now - this.last);
    this.last = now;
    const dx = this.dir[0], dz = this.dir[1];
    const pD = d[0] * dx + d[2] * dz;
    if (this.fresh) {
      this.fresh = false;
      this.b[0] = d[0]; this.b[1] = d[1]; this.b[2] = d[2];
    }
    const pB = this.b[0] * dx + this.b[2] * dz;
    let p: number;
    if (pD >= pB - 1e-9) {
      p = Math.min(pD, pB + this.vmax * dt);
      this.holdSince = null;
      this.relT = null;
    } else {
      const gap = pB - pD;
      if (this.relT === null) {
        this.holdSince ??= now;
        const stalled = pD <= this.lastPD + 1e-4;
        if ((arc !== 'window' && stalled && gap <= ANIM.dash_hold_m) || now - this.holdSince >= ANIM.dash_hold_max_ms) {
          this.relT = now;
          this.relG = gap;
          // the normal settle, stretched so a long way back stays under the speed cap (smoothstep peaks at 1.5×)
          this.relMs = Math.max(ANIM.dash_settle_ms, Number.isFinite(this.vmax) ? (1.5 * gap) / this.vmax : 0);
        }
      }
      if (this.relT === null) p = pB;
      else {
        const k = clamp01((now - this.relT) / this.relMs);
        p = pD + Math.min(gap, this.relG * (1 - smoothstep(k)));
      }
    }
    this.lastPD = pD;
    const s = p - pD;
    out[0] = d[0] + dx * s; out[1] = d[1]; out[2] = d[2] + dz * s;
    this.b[0] = out[0]; this.b[1] = out[1]; this.b[2] = out[2];
    if (arc === 'off' && Math.abs(s) < 1e-9) this.on = false;
    return out;
  }

  reset(): void {
    this.on = false;
    this.fresh = false;
    this.holdSince = null;
    this.relT = null;
  }
}
