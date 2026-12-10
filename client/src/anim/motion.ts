/** Speed / direction / vertical-speed estimation from position samples, plus hit and step sides. */
import { TUNING } from '../master';

export type Side4 = 'F' | 'B' | 'L' | 'R';
/** hold: never before due (a reaction waiting for a visual dash's contact, Task 34); the hitstun edge leaves it queued */
export interface HitCue { fromX: number; fromZ: number; due: number /* rig clock ms */; tier: 0 | 1 | 2; hold?: boolean }

/** which side of a body facing `facing` (yaw; forward = (−sin, −cos)) the point (fromX, fromZ) is on */
export function sideOf(facing: number, x: number, z: number, fromX: number, fromZ: number): Side4 {
  const dx = fromX - x, dz = fromZ - z, s = Math.sin(facing), c = Math.cos(facing);
  const f = -s * dx - c * dz, r = c * dx - s * dz;
  return Math.abs(f) >= Math.abs(r) ? (f > 0 ? 'F' : 'B') : (r > 0 ? 'R' : 'L');
}

/** step side from a movement direction: dot with the right vector (cos yaw, −sin yaw) > 0 → 'R' */
export function stepSideOf(facing: number, dirX: number, dirZ: number): 'L' | 'R' | null {
  if (Math.hypot(dirX, dirZ) < 1e-3) return null;
  return Math.cos(facing) * dirX - Math.sin(facing) * dirZ > 0 ? 'R' : 'L';
}

export class MotionEstimator {
  speed = 0; dirX = 0; dirZ = 0; vy = 0; dist = 0;
  private vx = 0; private vz = 0;
  private has = false; private lt = 0; private lx = 0; private ly = 0; private lz = 0;
  constructor(private readonly smoothMs: number) {}

  reset(now: number, x: number, y: number, z: number): void {
    this.speed = 0; this.vx = 0; this.vz = 0; this.vy = 0;
    this.has = true; this.lt = now; this.lx = x; this.ly = y; this.lz = z;
  }

  push(now: number, x: number, y: number, z: number): void {
    if (!this.has) { this.reset(now, x, y, z); return; }
    const dtMs = now - this.lt;
    if (dtMs <= 0) return;
    const dx = x - this.lx, dy = y - this.ly, dz = z - this.lz;
    if (Math.hypot(dx, dy, dz) > TUNING.interp_teleport_m) { this.reset(now, x, y, z); return; }
    const k = 1 - Math.exp(-dtMs / this.smoothMs), ky = 1 - Math.exp(-dtMs / (this.smoothMs / 3)), dt = dtMs / 1000;
    this.vx += (dx / dt - this.vx) * k;
    this.vz += (dz / dt - this.vz) * k;
    this.vy += (dy / dt - this.vy) * ky;
    this.speed = Math.hypot(this.vx, this.vz);
    if (this.speed > 1e-3) { this.dirX = this.vx / this.speed; this.dirZ = this.vz / this.speed; }
    this.dist += Math.hypot(dx, dz);
    this.lt = now; this.lx = x; this.ly = y; this.lz = z;
  }
}
