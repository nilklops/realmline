// The camera's hit feel (2026-12-08, mass-war round 3: 「気持ちいい攻撃ってすこしカメラ揺れたりするよね」).
// Three well-known techniques of action games, tuned in FXT.feel:
//  - trauma shake: hits add trauma (0..1) that drains at trauma_decay_per_s; the shake is trauma², drawn from smooth
//    noise (sums of sines) as a small turn (yaw, pitch, roll) and a smaller shift, so it reads as weight, not jitter;
//    hits of one moment (an area skill over a crowd) add trauma once and a quarter after it, so a 50 対 50 never
//    shakes the screen blind;
//  - kick: a one-way push of the camera along the blow (toward my target when I strike, along the attacker's swing
//    when I am struck) that springs back;
//  - FOV punch: the view narrows a little on a heavy blow and more on my kill, then eases back.
// The player's 揺れ setting (0..1) scales all three. No allocation per frame.
import { FXT } from './master';

const F = FXT.feel;
const DEG = Math.PI / 180;
const KICKS = 4;

/** smooth noise in [-1, 1]: three sines at unrelated rates, phase seed s (one per axis) */
export function wobble(tS: number, s: number): number {
  const w = F.noise_hz * 2 * Math.PI;
  return (Math.sin(tS * w + s) + 0.5 * Math.sin(tS * w * 2.13 + 2.7 * s) + 0.25 * Math.sin(tS * w * 3.71 + 5.1 * s)) / 1.75;
}

/** a kick's strength at age ms: a quick rise over kick_rise_ms, then an exponential return over kick_tau_ms (0 before) */
export function kickAt(ageMs: number): number {
  if (ageMs < 0) return 0;
  if (ageMs < F.kick_rise_ms) return ageMs / F.kick_rise_ms;
  const v = Math.exp(-(ageMs - F.kick_rise_ms) / F.kick_tau_ms);
  return v < 0.01 ? 0 : v;
}

/** the FOV punch's share at age ms: full at once, easing back (1 − k)² over fov_ms */
export function fovAt(ageMs: number): number {
  if (ageMs < 0 || ageMs >= F.fov_ms) return 0;
  return (1 - ageMs / F.fov_ms) ** 2;
}

/** what the camera adds this frame: a shift (m, world), a turn (radians, camera local) and an FOV change (degrees) */
export interface FeelOut { shift: [number, number, number]; yaw: number; pitch: number; roll: number; fovDeg: number }

export class CameraFeel {
  /** the player's 揺れ setting, 0..1 */
  strength = 1;
  private trauma = 0;
  private traumaAt = 0;
  private lastAdd = -Infinity;
  private readonly kAt = new Float64Array(KICKS).fill(-Infinity);
  private readonly kDir = new Float64Array(KICKS * 3);
  private readonly kAmp = new Float64Array(KICKS);
  private kNext = 0;
  private fovAmt = 0;
  private fovT0 = -Infinity;

  /** the trauma left at now (drained since the last change) */
  traumaAtTime(now: number): number {
    return Math.max(0, this.trauma - (F.trauma_decay_per_s * Math.max(0, now - this.traumaAt)) / 1000);
  }

  /** adds trauma (0..1); within same_moment_ms of the last add only same_moment_mul of it */
  add(now: number, amount: number): void {
    const t = this.traumaAtTime(now);
    const k = now - this.lastAdd < F.same_moment_ms ? F.same_moment_mul : 1;
    this.trauma = Math.min(1, t + amount * k);
    this.traumaAt = now;
    if (k === 1) this.lastAdd = now;
  }

  /** a push of m metres along world direction (dx, dy, dz) (normalised here), starting at now */
  kick(now: number, dx: number, dy: number, dz: number, m: number): void {
    const l = Math.hypot(dx, dy, dz);
    if (!(l > 1e-6) || !(m > 0)) return;
    const i = this.kNext;
    this.kNext = (i + 1) % KICKS;
    this.kAt[i] = now;
    this.kAmp[i] = m;
    this.kDir[i * 3] = dx / l;
    this.kDir[i * 3 + 1] = dy / l;
    this.kDir[i * 3 + 2] = dz / l;
  }

  /** narrows the view by deg degrees at now (a stronger running punch is kept) */
  fov(now: number, deg: number): void {
    if (this.fovAmt * fovAt(now - this.fovT0) > deg) return;
    this.fovAmt = deg;
    this.fovT0 = now;
  }

  /** the frame's additions at now, written into out */
  sample(now: number, out: FeelOut): FeelOut {
    const k = this.strength;
    const t = this.traumaAtTime(now), sh = t * t * k, ts = now / 1000;
    out.yaw = sh * F.max_yaw_deg * DEG * wobble(ts, 1.3);
    out.pitch = sh * F.max_pitch_deg * DEG * wobble(ts, 4.1);
    out.roll = sh * F.max_roll_deg * DEG * wobble(ts, 7.7);
    let x = sh * F.max_shift_m * wobble(ts, 2.2), y = sh * F.max_shift_m * wobble(ts, 5.9), z = sh * F.max_shift_m * wobble(ts, 9.4);
    for (let i = 0; i < KICKS; i++) {
      const a = this.kAmp[i];
      if (a === 0) continue;
      const v = kickAt(now - this.kAt[i]);
      if (v === 0 && now - this.kAt[i] > F.kick_rise_ms) { this.kAmp[i] = 0; continue; }
      x += this.kDir[i * 3] * a * v * k;
      y += this.kDir[i * 3 + 1] * a * v * k;
      z += this.kDir[i * 3 + 2] * a * v * k;
    }
    out.shift[0] = x;
    out.shift[1] = y;
    out.shift[2] = z;
    out.fovDeg = -this.fovAmt * fovAt(now - this.fovT0) * k;
    return out;
  }
}

const SHAKE_KEY = 'rw.shake';

/** the remembered 揺れ setting (0..1; 1 when unset or unreadable) */
export function loadShake(): number {
  try {
    const v = Number(localStorage.getItem(SHAKE_KEY) ?? '1');
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  } catch {
    return 1;
  }
}

export function saveShake(v: number): void {
  try { localStorage.setItem(SHAKE_KEY, String(v)); } catch { /* private mode: not remembered */ }
}
