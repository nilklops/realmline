// Third-person camera (GDD §9): orbit around a point above the player,
// distance from master config (3..15 m, wheel), horizontal FOV 90°, looking
// down at most camera_pitch_down_max_deg. The camera is pulled in toward the
// player when terrain or a prop is between them.
import { MASTER, TUNING } from './master';

export type V3 = [number, number, number];

export interface CameraLimits {
  minDist: number;
  maxDist: number;
  maxDownDeg: number;
  maxUpDeg: number;
  hfovDeg: number;
  margin: number;
}

export function cameraLimits(): CameraLimits {
  const c = MASTER.config;
  return {
    minDist: c.camera_distance_min_m,
    maxDist: c.camera_distance_max_m,
    maxDownDeg: c.camera_pitch_down_max_deg,
    maxUpDeg: TUNING.camera_pitch_up_max_deg,
    hfovDeg: c.camera_horizontal_fov_deg,
    margin: TUNING.camera_collision_margin_m,
  };
}

/** Vertical FOV (degrees) giving hfovDeg across a viewport of this aspect (w/h). */
export function verticalFovDeg(hfovDeg: number, aspect: number): number {
  const h = (hfovDeg * Math.PI) / 360;
  return (2 * Math.atan(Math.tan(h) / aspect) * 180) / Math.PI;
}

/** Fraction t in [0,1] of the segment a→b where it first hits a prop, or 1. */
export type Occluder = (a: V3, b: V3) => number;

export interface CameraPose {
  pos: V3;
  /** unit view direction */
  dir: V3;
  /** distance actually used after pulling in */
  dist: number;
  /** 0 with room, rising to 1 as the camera nears the orbit point (the own body fades: scene.ts) */
  near: number;
}

/** the camera eases back out after a pull-in at this speed (m/s); it pulls in at once */
export const CAM_EASE_OUT_MPS = 7;
/** the own body starts to fade when the camera is this near the orbit point (m) and is faintest at NEAR_IN_M */
export const NEAR_OUT_M = 1.6;
export const NEAR_IN_M = 0.6;

const RAD = Math.PI / 180;

export class TpsCamera {
  /** yaw: 0 looks toward -Z, positive turns left (three.js / sim convention) */
  yaw = 0;
  /** pitch: depression angle in radians; positive looks down */
  pitch = 0.3;
  dist: number;

  constructor(readonly lim: CameraLimits) {
    this.dist = Math.min(lim.maxDist, Math.max(lim.minDist, 8));
  }

  rotate(dYaw: number, dPitch: number): void {
    // a non-finite turn (a broken event) would leave yaw / pitch NaN for good: ignore it
    if (!Number.isFinite(dYaw) || !Number.isFinite(dPitch)) return;
    this.yaw = wrapAngle(this.yaw + dYaw);
    this.pitch = Math.max(-this.lim.maxUpDeg * RAD, Math.min(this.lim.maxDownDeg * RAD, this.pitch + dPitch));
  }

  zoom(delta: number): void {
    this.dist = Math.max(this.lim.minDist, Math.min(this.lim.maxDist, this.dist + delta));
  }

  /** The view direction for the current yaw/pitch. */
  direction(): V3 {
    const cp = Math.cos(this.pitch);
    return [-Math.sin(this.yaw) * cp, -Math.sin(this.pitch), -Math.cos(this.yaw) * cp];
  }

  /**
   * Places the camera behind target (the orbit point), pulled in so that the
   * whole segment target→camera stays margin above heightAt and clear of
   * props (occlude).
   */
  solve(target: V3, heightAt: (x: number, z: number) => number, occlude?: Occluder, distMul = 1, dt?: number): CameraPose {
    const dir = this.direction();
    const m = this.lim.margin;
    const at = (d: number): V3 => [target[0] - dir[0] * d, target[1] - dir[1] * d, target[2] - dir[2] * d];
    // the ground under a small sphere round the camera (radius = margin): the centre and four points round it, so
    // a cliff face beside the camera stops it before the near plane goes into the wall
    const ground = (x: number, z: number): number =>
      Math.max(heightAt(x, z), heightAt(x + m, z), heightAt(x - m, z), heightAt(x, z + m), heightAt(x, z - m));
    let dist = this.dist * distMul;
    if (occlude) {
      const t = occlude(target, at(dist));
      if (t < 1) dist = Math.max(0, t * dist - m);
    }
    // march outward from the target; stop at the first sample too close to the ground
    const stepLen = 0.1;
    let ok = 0;
    for (let d = stepLen; d <= dist + 1e-9; d += stepLen) {
      const p = at(d);
      if (p[1] < ground(p[0], p[2]) + m) break;
      ok = d;
    }
    if (ok < dist) {
      const p = at(dist);
      if (p[1] < ground(p[0], p[2]) + m || ok + stepLen <= dist) dist = ok;
    }
    // fast in, slow out: a pull-in is at once (never inside the wall), the way back out eases, so walking or
    // turning along a bumpy wall does not snap the camera in and out frame to frame
    if (dt !== undefined && this.shown !== null && dist > this.shown) dist = Math.min(dist, this.shown + CAM_EASE_OUT_MPS * dt);
    this.shown = dist;
    const pos = at(dist);
    // the orbit point itself may be under a low ceiling of terrain: lift the camera
    const g = heightAt(pos[0], pos[2]) + m;
    if (pos[1] < g) pos[1] = g;
    const near = Math.min(1, Math.max(0, (NEAR_OUT_M - dist) / (NEAR_OUT_M - NEAR_IN_M)));
    // the view always comes from yaw / pitch (dir), never from a look-at of a pulled-in position
    return { pos, dir, dist, near };
  }

  /** the distance the last solve used (null before the first): the base of the ease-out */
  private shown: number | null = null;
}

/** the orbit point above the feet for an infantry body (m) */
export const ORBIT_LIFT_M = 2.5;

/**
 * Camera framing for a body `height` m tall when infantry is `footHeight`: a taller body (a summon) lifts
 * the orbit point and pulls the camera back in proportion, so it sits in the frame as infantry does.
 */
export function bodyFraming(height: number, footHeight: number): { lift: number; distMul: number } {
  const k = Math.max(1, height / Math.max(0.5, footHeight));
  return { lift: ORBIT_LIFT_M * k, distMul: k };
}

export function wrapAngle(a: number): number {
  const t = Math.PI * 2;
  a = ((a % t) + t) % t;
  return a > Math.PI ? a - t : a;
}
