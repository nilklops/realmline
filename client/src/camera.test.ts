import { describe, expect, it } from 'vitest';
import { TpsCamera, bodyFraming, cameraLimits, verticalFovDeg } from './camera';
import { MASTER } from './master';

const flat = () => 0;

describe('TPS camera', () => {
  const lim = cameraLimits();

  it('uses the master camera values', () => {
    expect(lim.minDist).toBe(MASTER.config.camera_distance_min_m);
    expect(lim.maxDist).toBe(MASTER.config.camera_distance_max_m);
    expect(lim.maxDownDeg).toBe(MASTER.config.camera_pitch_down_max_deg);
    expect(lim.minDist).toBe(3);
    expect(lim.maxDist).toBe(15);
    expect(lim.maxDownDeg).toBe(75);
  });

  it('keeps the distance within 3..15 m however far it is zoomed', () => {
    const c = new TpsCamera(lim);
    for (let i = 0; i < 100; i++) {
      c.zoom(+1.7);
      expect(c.dist).toBeGreaterThanOrEqual(3);
      expect(c.dist).toBeLessThanOrEqual(15);
    }
    expect(c.dist).toBe(15);
    for (let i = 0; i < 100; i++) {
      c.zoom(-2.3);
      expect(c.dist).toBeGreaterThanOrEqual(3);
      expect(c.dist).toBeLessThanOrEqual(15);
    }
    expect(c.dist).toBe(3);
  });

  it('never looks down more than 75 degrees', () => {
    const c = new TpsCamera(lim);
    for (let i = 0; i < 50; i++) {
      c.rotate(0.3, 0.2);
      const s = c.solve([0, 0, 0], flat);
      // depression of the view direction below the horizon
      const dep = (Math.asin(-s.dir[1]) * 180) / Math.PI;
      expect(dep).toBeLessThanOrEqual(75 + 1e-9);
    }
    expect(c.pitch).toBeCloseTo((75 * Math.PI) / 180, 12);
    for (let i = 0; i < 50; i++) c.rotate(0, -0.2);
    expect(c.pitch).toBeCloseTo((-lim.maxUpDeg * Math.PI) / 180, 12);
  });

  it('a huge or broken turn never passes the pitch limits nor leaves NaN', () => {
    const c = new TpsCamera(lim);
    for (const [dy, dp] of [[50, 400], [-90, -400], [NaN, 0.1], [0.1, Infinity], [1e9, -1e9]]) {
      c.rotate(dy, dp);
      expect(Number.isFinite(c.yaw) && Number.isFinite(c.pitch)).toBe(true);
      expect(Math.abs(c.yaw)).toBeLessThanOrEqual(Math.PI);
      expect(c.pitch).toBeLessThanOrEqual((lim.maxDownDeg * Math.PI) / 180 + 1e-12);
      expect(c.pitch).toBeGreaterThanOrEqual((-lim.maxUpDeg * Math.PI) / 180 - 1e-12);
      expect(lim.maxDownDeg).toBeLessThan(90);
      expect(lim.maxUpDeg).toBeLessThan(90);
    }
  });

  it('pulls in front of terrain instead of entering it', () => {
    const c = new TpsCamera(lim);
    c.zoom(100); // 15 m
    c.pitch = 0.1;
    c.yaw = 0; // facing -Z, so the camera sits on +Z behind the target
    // a hill rising behind the player: 0 for z<4, then 2 m per metre
    const hill = (_x: number, z: number) => Math.max(0, (z - 4) * 2);
    const target: [number, number, number] = [0, 1.6, 0];
    const s = c.solve(target, hill);
    expect(s.dist).toBeLessThan(15);
    expect(s.dist).toBeGreaterThan(0);
    expect(s.pos[1]).toBeGreaterThanOrEqual(hill(s.pos[0], s.pos[2]) + lim.margin - 1e-6);
    // every point between the target and the camera is above the ground
    for (let t = 0; t <= 1; t += 0.01) {
      const p = [0, 1, 2].map((k) => target[k] + (s.pos[k] - target[k]) * t);
      expect(p[1]).toBeGreaterThan(hill(p[0], p[2]));
    }
    // open ground: full distance
    expect(c.solve(target, flat).dist).toBeCloseTo(15, 9);
  });

  it('turns the 90 degree horizontal FOV into a vertical FOV', () => {
    expect(verticalFovDeg(90, 1)).toBeCloseTo(90, 9);
    expect(verticalFovDeg(90, 16 / 9)).toBeCloseTo((2 * Math.atan(9 / 16) * 180) / Math.PI, 9);
  });
});

describe('summon framing', () => {
  it('infantry keeps the 2.5 m orbit point and its distance; a taller summon lifts it and pulls back', () => {
    expect(bodyFraming(1.9, 1.9)).toEqual({ lift: 2.5, distMul: 1 });
    expect(bodyFraming(1.5, 1.9)).toEqual({ lift: 2.5, distMul: 1 });
    const cav = bodyFraming(2.6, 1.9);
    expect(cav.distMul).toBeCloseTo(2.6 / 1.9, 6);
    expect(cav.lift).toBeCloseTo(2.5 * (2.6 / 1.9), 6);
    const c = new TpsCamera(cameraLimits());
    c.pitch = 0.3;
    expect(c.solve([0, 2.5, 0], flat).dist).toBeCloseTo(8, 6);
    expect(c.solve([0, cav.lift, 0], flat, undefined, cav.distMul).dist).toBeCloseTo(8 * cav.distMul, 6);
  });

  // the 「かべぎわ」 report: the back to a cliff, the camera must not end up inside the wall
  describe('against a wall', () => {
    const lim = cameraLimits();
    // a 6 m cliff face at z = 2 (behind a player at z = 0 looking toward -Z)
    const cliff = (_x: number, z: number) => (z >= 2 ? 6 : 0);
    it('keeps the camera off a cliff face within its probe radius', () => {
      const c = new TpsCamera(lim);
      c.yaw = 0;
      c.pitch = 0.1;
      const s = c.solve([0, 2.5, 0], cliff);
      // the camera is behind the target (+Z), short of the face by at least the margin
      expect(s.pos[2]).toBeLessThanOrEqual(2 - lim.margin + 1e-6);
      expect(s.dist).toBeLessThan(2);
    });
    it('pulls in at once and eases back out (no snapping between hit and no-hit frames)', () => {
      const c = new TpsCamera(lim);
      c.yaw = 0;
      c.pitch = 0.1;
      const open = c.solve([0, 2.5, 0], flat, undefined, 1, 1 / 60).dist;
      expect(open).toBeCloseTo(8, 6);
      const blocked = c.solve([0, 2.5, 0], cliff, undefined, 1, 1 / 60).dist;
      expect(blocked).toBeLessThan(2);
      const next = c.solve([0, 2.5, 0], flat, undefined, 1, 1 / 60).dist;
      expect(next).toBeGreaterThan(blocked);
      expect(next).toBeLessThan(blocked + 0.5);
      let d = next;
      for (let i = 0; i < 120; i++) d = c.solve([0, 2.5, 0], flat, undefined, 1, 1 / 60).dist;
      expect(d).toBeCloseTo(8, 6);
    });
    it('keeps the look direction from yaw and pitch however close it gets', () => {
      const c = new TpsCamera(lim);
      c.yaw = 0.7;
      c.pitch = -0.3;
      const wall = () => 100; // everything is ground: the camera sits on the target
      const s = c.solve([0, 2.5, 0], wall);
      expect(s.dist).toBe(0);
      expect(s.near).toBe(1);
      expect(s.dir).toEqual(c.direction());
    });
  });
});
