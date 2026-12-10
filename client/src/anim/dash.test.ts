import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { ANIM, TUNING } from '../master';
import { St } from '../protocol';
import type { Action, ActorSample } from '../actors';
import { arcOf, DashArc, dashRange, dashWindow, moveTarget } from './dash';
import { SkinRig } from './skinrig';

const leap = (t0: number): Action => ({ skill: 'leap_strike', geometry: 'dash', t0, startup: 300, active: 100, recovery: 700, yaw: 0 });
const sample = (x: number, z: number, state: number = St.Active): ActorSample => ({ x, y: 0, z, yaw: 0, state, flags: 2, hp: 1, maxHp: 1, statusBits: 0 });
const bodyWorld = (r: SkinRig) => r.motion.getWorldPosition(new THREE.Vector3());

/** steps a rig through one action at 60 fps; rootAt(e) gives the sim (feet) position */
function run(rig: SkinRig, a: Action, clock0: number, rootAt: (e: number) => [number, number], until: number, each: (e: number) => void, remote = false, from = 0) {
  for (let e = from; e <= until; e += 1000 / 60) {
    const [x, z] = rootAt(e);
    const st = e < a.startup ? St.Startup : e < a.startup + a.active ? St.Active : St.Recovery;
    rig.update(sample(x, z, st), { ...a, t0: clock0 }, clock0 + e, 1 / 60, 0, null, 0, remote ? undefined : { vy: 0, stepSide: null });
    rig.root.updateMatrixWorld(true);
    each(e);
  }
}
/** leap_strike's length (master range_m, 10 m since the 2026-12-08 kits) */
const L = dashRange('leap_strike', 'leap');
/** the own body's per-frame step cap at 60 fps: dash_catchup_mul × the leap's mean speed over its 105..400 ms window (1.13 m for 10 m) */
const CAP_STEP = (ANIM.dash_catchup_mul * L) / (400 - 105) * (1000 / 60) + 1e-6;
const jumpAtS = (e: number): [number, number] => (e < 300 ? [0, 0] : [0, -L]);

describe('arc maths', () => {
  it('arcOf peaks at the middle', () => {
    expect([arcOf(0), arcOf(0.5), arcOf(1)]).toEqual([0, 1, 0]);
  });
  it('leap window is 105..400 ms (Task 34: end_add_ms 0, the slam at S + A)', () => {
    expect(dashWindow(leap(0), ANIM.visual_dash.leap_strike)).toEqual([105, 400]);
  });
  it('the leap apex is 1.1 m at u = 0.5 with the root still', () => {
    const d = new DashArc(), vd = ANIM.visual_dash.leap_strike, w = dashWindow(leap(0), vd);
    d.begin([0, 0, 0], 0, 8);
    const o = d.offset((w[0] + w[1]) / 2, w, vd, [0, 0, 0], [0, 0, 0]);
    expect(o[1]).toBeCloseTo(1.1, 2);
    expect(o[2]).toBeCloseTo(-4, 6);
  });
  it('retreat_arrow hops 1.5 m backward, 0.35 m high', () => {
    expect(dashRange('retreat_arrow', 'back')).toBe(-TUNING.backstep_m.retreat_arrow);
    const d = new DashArc(), vd = ANIM.visual_dash.retreat_arrow;
    const a: Action = { skill: 'retreat_arrow', geometry: 'projectile', t0: 0, startup: 250, active: 50, recovery: 650, yaw: 0 };
    const w = dashWindow(a, vd);
    d.begin([0, 0, 0], 0, dashRange('retreat_arrow', 'back'));
    const o = d.offset((w[0] + w[1]) / 2, w, vd, [0, 0, 0], [0, 0, 0]);
    expect(o[2]).toBeCloseTo(0.75, 6);
    expect(o[1]).toBeCloseTo(0.35, 2);
  });
  it('shield_charge stays on the ground', () => {
    const d = new DashArc(), vd = ANIM.visual_dash.shield_charge;
    const a: Action = { skill: 'shield_charge', geometry: 'dash', t0: 0, startup: 250, active: 100, recovery: 700, yaw: 0 };
    const w = dashWindow(a, vd);
    d.begin([0, 0, 0], 0, 8);
    for (let e = w[0]; e <= w[1]; e += 5) expect(d.offset(e, w, vd, [0, 0, 0], [0, 0, 0])[1]).toBe(0);
  });
});

describe('forward-only retarget (own body)', () => {
  const vd = ANIM.visual_dash.leap_strike, w = dashWindow(leap(0), vd);
  it('ignores a target behind the current one along the dash, takes one ahead', () => {
    const d = new DashArc();
    d.begin([0, 0, 0], 0, 8);
    d.retarget([0, 0, -3], 300, true);
    expect(d.offset(w[1], w, vd, [0, 0, 0], [0, 0, 0])[2]).toBeCloseTo(-8, 6);
    const f = new DashArc();
    f.begin([0, 0, 0], 0, 8);
    f.retarget([0, 0, -10], 300, true);
    expect(f.offset(w[1], w, vd, [0, 0, 0], [0, 0, 0])[2]).toBeCloseTo(-10, 6);
  });
  it('a backstep (dash along +z) keeps a target further back, drops one short of it', () => {
    const d = new DashArc();
    d.begin([0, 0, 0], 0, -1.5);
    d.retarget([0, 0, 0.5], 200, true);
    expect(d.offset(w[1], w, vd, [0, 0, 0], [0, 0, 0])[2]).toBeCloseTo(1.5, 6);
    const g = new DashArc();
    g.begin([0, 0, 0], 0, -1.5);
    g.retarget([0, 0, 2], 200, true);
    expect(g.offset(w[1], w, vd, [0, 0, 0], [0, 0, 0])[2]).toBeCloseTo(2, 6);
  });
  it('without forwardOnly a shorter target is still taken (remotes, castFail)', () => {
    const d = new DashArc();
    d.begin([0, 0, 0], 0, 8);
    d.retarget([0, 0, -3], 300);
    expect(d.offset(w[1], w, vd, [0, 0, 0], [0, 0, 0])[2]).toBeCloseTo(-3, 6);
  });
});

describe('moveTarget', () => {
  it('accepts a visual-dash move with a finite pos', () => {
    expect(moveTarget({ id: 7, skill: 'leap_strike', pos: [1, 2, 3] })).toEqual({ id: 7, pos: [1, 2, 3] });
  });
  it.each([
    [{ id: 7, skill: 'lance_jab', pos: [1, 2, 3] }],
    [{ id: 7, skill: 'nope', pos: [1, 2, 3] }],
    [{ id: 7, skill: 'leap_strike' }],
    [{ id: 7, skill: 'leap_strike', pos: [1, Number.NaN, 3] }],
    [{ id: 7, skill: 'leap_strike', pos: [1, 2] }],
    [{ skill: 'leap_strike', pos: [1, 2, 3] }],
  ])('ignores %j', (m) => expect(moveTarget(m)).toBeNull());
});

describe('SkinRig dash arc', () => {
  it('keeps root.position on the sample and the body continuous; settles 120 ms after the window', () => {
    const r = new SkinRig(0, 'vanguard', false);
    let prev: THREE.Vector3 | null = null, maxStep = 0;
    run(r, leap(0), 5000, jumpAtS, 900, (e) => {
      const [x, z] = jumpAtS(e);
      expect(r.root.position.x).toBeCloseTo(x, 9);
      expect(r.root.position.y).toBeCloseTo(0, 9);
      expect(r.root.position.z).toBeCloseTo(z, 9);
      const b = bodyWorld(r);
      if (prev) maxStep = Math.max(maxStep, b.distanceTo(prev));
      prev = b.clone();
      if (e >= 400 + ANIM.dash_settle_ms) expect(r.motion.position.length()).toBeLessThan(1e-9);
    });
    expect(maxStep).toBeLessThan(CAP_STEP);
  });
  it('a move.pos before the root jump becomes the end point', () => {
    const r = new SkinRig(0, 'vanguard', false);
    const end: [number, number] = [1.5, -6];
    run(r, leap(0), 5000, (e) => (e < 300 ? [0, 0] : end), 410, (e) => {
      if (Math.abs(e - 200) < 9) r.setDashTarget(end[0], 0, end[1]);
      if (e >= 399 && e <= 401) { const b = bodyWorld(r); expect(b.x).toBeCloseTo(1.5, 3); expect(b.z).toBeCloseTo(-6, 3); }
    });
  });
  it('self (performance.now) and remote (drawT) clocks give the same offsets', () => {
    const a = new SkinRig(0, 'vanguard', false), b = new SkinRig(0, 'vanguard', false);
    const oa: number[][] = [], ob: number[][] = [];
    run(a, leap(0), 5000, jumpAtS, 800, () => oa.push(a.motion.position.toArray()));
    run(b, leap(0), 1e9, jumpAtS, 800, () => ob.push(b.motion.position.toArray()), true);
    oa.forEach((v, i) => v.forEach((c, k) => expect(c).toBeCloseTo(ob[i][k], 6)));
  });
  it('a teleport inside the window drops the offset that frame', () => {
    const r = new SkinRig(0, 'vanguard', false);
    run(r, leap(0), 5000, (e) => (e < 250 ? [0, 0] : [0, -40]), 400, (e) => { if (e >= 250) expect(r.motion.position.length()).toBe(0); });
  });
  it('a revive inside the window drops the offset that frame', () => {
    const r = new SkinRig(0, 'vanguard', false);
    run(r, leap(0), 5000, () => [0, 0], 200, () => {});
    r.update(sample(0, 0, St.Dead), leap(5000), 5216, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
    r.update(sample(0, 0, St.Idle), leap(5000), 5232, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
    expect(r.motion.position.length()).toBe(0);
  });
  it('late first update (root already jumped): hops in place, never flies back', () => {
    const r = new SkinRig(0, 'vanguard', false);
    run(r, leap(0), 5000, () => [0, -L], 700, () => {
      const o = r.motion.position;
      expect(Math.hypot(o.x, o.z)).toBeLessThan(1e-6);
      expect(o.y).toBeLessThanOrEqual(1.1 + 1e-6);
    }, false, 420);
  });
  it('second leap starts a fresh arc from the new root', () => {
    const r = new SkinRig(0, 'vanguard', false);
    run(r, leap(0), 5000, jumpAtS, 1100, () => {});
    let first: number | null = null, hits = 0;
    run(r, leap(0), 6100, (e) => (e < 300 ? [0, -L] : [0, -2 * L]), 150, (e) => {
      if (e < 105) { expect(r.motion.position.length()).toBeLessThan(1e-9); return; }
      const z = bodyWorld(r).z;
      if (first === null) {
        // the first frame inside the 295 ms window (e ≈ 117) is ~0.32 m along the L m arc
        expect(Math.abs(z + L)).toBeLessThan(0.4);
        first = z;
        hits++;
      } else if (hits === 1) {
        expect(z).toBeLessThan(first);
        hits++;
      }
    });
    expect(hits).toBeGreaterThanOrEqual(1);
    expect(hits).toBe(2);
  });
  it('castFail mid-window settles instead of snapping', () => {
    const r = new SkinRig(0, 'vanguard', false);
    run(r, leap(0), 5000, () => [0, 0], 250, () => {});
    let prev = bodyWorld(r), maxStep = 0;
    for (let k = 1; k <= 12; k++) {
      r.update(sample(0, 0, St.Idle), null, 5250 + k * 16.7, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
      r.root.updateMatrixWorld(true);
      const b = bodyWorld(r);
      maxStep = Math.max(maxStep, b.distanceTo(prev));
      prev = b;
    }
    expect(maxStep).toBeLessThan(CAP_STEP);
    expect(r.motion.position.length()).toBeLessThan(1e-9);
  });
  // Task 33: the own body never steps back along the dash and never warps forward
  /** the largest backward step along −z (the leap's dash direction at yaw 0) and the largest horizontal step */
  function track(rig: SkinRig) {
    let prev: THREE.Vector3 | null = null;
    const st = { back: 0, step: 0 };
    return {
      st,
      each: () => {
        const b = bodyWorld(rig);
        if (prev) {
          st.back = Math.max(st.back, b.z - prev.z);
          st.step = Math.max(st.step, Math.hypot(b.x - prev.x, b.z - prev.z));
        }
        prev = b.clone();
      },
    };
  }
  it('own body, root arriving after the window end: holds at the landing point, never goes back', () => {
    const r = new SkinRig(0, 'vanguard', false);
    const t = track(r);
    let atEnd = 0;
    run(r, leap(0), 5000, (e) => (e < 700 ? [0, 0] : [0, -L]), 1100, (e) => {
      t.each();
      if (e >= 550 && e < 700) { atEnd = bodyWorld(r).z; expect(atEnd).toBeCloseTo(-L, 3); }
    });
    expect(t.st.back).toBeLessThanOrEqual(1e-9);
    expect(t.st.step).toBeLessThan(CAP_STEP);
    expect(r.motion.position.length()).toBeLessThan(1e-6);
  });
  it('own body, root crawling in through intermediate positions: forward-only, monotonic', () => {
    const r = new SkinRig(0, 'vanguard', false);
    const t = track(r);
    // a reconcile that walks the root in with 2.5 m steps around the window end (lag 100 ms)
    const rootAt = (e: number): [number, number] => (e < 400 ? [0, 0] : e < 480 ? [0, -2.5] : e < 560 ? [0, -5] : e < 640 ? [0, -7] : [0, -L]);
    run(r, leap(0), 5000, rootAt, 1100, () => t.each());
    expect(t.st.back).toBeLessThanOrEqual(1e-9);
    expect(t.st.step).toBeLessThan(CAP_STEP);
    expect(r.motion.position.length()).toBeLessThan(1e-6);
  });
  it('own body, root never arriving (blocked): holds, then blends back after the cap', () => {
    const r = new SkinRig(0, 'vanguard', false);
    let maxStep = 0, prev: THREE.Vector3 | null = null;
    // the leap window ends at S + A + end_add_ms = 300 + 100 + 0 (Task 34)
    run(r, leap(0), 5000, () => [0, 0], 400 + ANIM.dash_hold_max_ms + 600, (e) => {
      const b = bodyWorld(r);
      if (prev) maxStep = Math.max(maxStep, b.distanceTo(prev));
      prev = b.clone();
      if (e > 410 && e < 400 + ANIM.dash_hold_max_ms - 20) expect(b.z).toBeCloseTo(-L, 3);
    });
    expect(maxStep).toBeLessThan(CAP_STEP);
    expect(r.motion.position.length()).toBeLessThan(1e-6);
  });
  it('own body, cast re-based late (lag 200 ms): per-frame step at 60 fps under the catch-up cap, never back', () => {
    const r = new SkinRig(0, 'vanguard', false);
    const t = track(r);
    const a = leap(0);
    // predicted at 5000; the cast returns at e = 415 with late = 200, so the skill restarts at t0 = 5215;
    // the server's move lands the root at e = 500 (5500)
    for (let e = 0; e <= 1400; e += 1000 / 60) {
      const now = 5000 + e;
      const t0 = e < 415 ? 5000 : 5215;
      const k = now - t0;
      const st = k < a.startup ? St.Startup : k < a.startup + a.active ? St.Active : St.Recovery;
      const z = now < 5500 ? 0 : -L;
      if (Math.abs(now - 5500) < 9) r.setDashTarget(0, 0, -L);
      r.update(sample(0, z, st), { ...a, t0 }, now, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
      r.root.updateMatrixWorld(true);
      t.each();
      // the re-based cast keeps the arc on its first clock: landed by the first window's end, no second leap
      if (e >= 560 && e < 1000) { expect(bodyWorld(r).z).toBeCloseTo(-L, 2); expect(bodyWorld(r).y).toBeLessThan(0.05); }
    }
    expect(t.st.back).toBeLessThanOrEqual(1e-9);
    expect(t.st.step).toBeLessThan(CAP_STEP);
    expect(r.motion.position.length()).toBeLessThan(1e-6);
  });
  it('remote body keeps the old settle toward a stale root (observers unchanged)', () => {
    const r = new SkinRig(0, 'vanguard', false);
    run(r, leap(0), 1e9, (e) => (e < 700 ? [0, 0] : [0, -8]), 690, () => {}, true);
    expect(r.motion.position.length()).toBeLessThan(1e-9);
  });
  it('a remote action while the state is Idle draws no arc', () => {
    const r = new SkinRig(0, 'vanguard', false);
    for (let e = 0; e < 500; e += 16.7) r.update(sample(0, 0, St.Idle), leap(1e9), 1e9 + e, 1 / 60, 0, null, 0);
    expect(r.motion.position.length()).toBe(0);
  });
  it('a leap cast toward +x (yaw −π/2) arcs along +x in world space', () => {
    const r = new SkinRig(0, 'vanguard', false);
    const a: Action = { ...leap(0), yaw: -Math.PI / 2 };
    const s = (x: number, z: number, st: number): ActorSample => ({ ...sample(x, z, st), yaw: -Math.PI / 2 });
    let mid: THREE.Vector3 | null = null;
    for (let e = 0; e <= 560; e += 1000 / 60) {
      const st = e < 300 ? St.Startup : e < 400 ? St.Active : St.Recovery;
      r.update(s(e < 300 ? 0 : 8, 0, st), { ...a, t0: 5000 }, 5000 + e, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
      r.root.updateMatrixWorld(true);
      if (Math.abs(e - 250) < 1) mid = bodyWorld(r); // the middle of the window [105, 400]
    }
    expect(mid!.x).toBeGreaterThan(3);
    expect(Math.abs(mid!.z)).toBeLessThan(1e-6);
    expect(mid!.y).toBeGreaterThan(0.9);
  });
  it('a non-dash skill never moves motion', () => {
    const r = new SkinRig(0, 'vanguard', false);
    const a: Action = { skill: 'axe_strike', geometry: 'cone', t0: 0, startup: 170, active: 100, recovery: 850, yaw: 0 };
    run(r, a, 5000, () => [0, 0], 1100, () => expect(r.motion.position.length()).toBe(0));
  });
});

describe('dash contact (Task 34)', () => {
  const charge = (t0: number): Action => ({ skill: 'shield_charge', geometry: 'dash', t0, startup: 250, active: 100, recovery: 700, yaw: 0 });
  it('nearestU is the path fraction nearest a point, clamped; null while inactive', () => {
    const d = new DashArc();
    expect(d.nearestU(0, -4)).toBeNull();
    d.begin([0, 0, 0], 0, 8); // yaw 0 runs towards −z
    expect(d.nearestU(0.7, -2)).toBeCloseTo(0.25, 9);
    expect(d.nearestU(0, 3)).toBe(0);
    expect(d.nearestU(0, -20)).toBe(1);
    d.retarget([0, 0, -4], 150); // a wall: the arc ends 4 m out
    expect(d.nearestU(0, -2)).toBeCloseTo(0.5, 9);
  });
  it('a leap meets every body at its slam (the window end)', () => {
    const r = new SkinRig(0, 'vanguard', false);
    run(r, leap(0), 5000, jumpAtS, 200, () => {});
    expect(r.dashContactE(5000, 0, -4)).toBe(400);
    expect(r.dashContactE(5000, 30, 30)).toBe(400);
    expect(r.dashContactE(4000, 0, -4)).toBeNull();
  });
  it('a run meets a body when the drawn arc passes it, on either clock', () => {
    const vd = ANIM.visual_dash.shield_charge, w = dashWindow(charge(0), vd); // [125, 450]
    for (const [clock0, remote] of [[5000, false], [1e9, true]] as const) {
      const r = new SkinRig(0, 'guardian', false);
      run(r, charge(0), clock0, (e) => (e < 250 ? [0, 0] : [0, -8]), 200, () => {}, remote);
      expect(r.dashContactE(clock0, 0.5, -2)).toBeCloseTo(w[0] + 0.25 * (w[1] - w[0]), 6);
      expect(r.dashContactE(clock0, 0, -8)).toBeCloseTo(w[1], 6);
    }
  });
  it('no visual dash, no contact', () => {
    const r = new SkinRig(0, 'guardian', false);
    const a: Action = { skill: 'basic_melee', geometry: 'cone', t0: 0, startup: 200, active: 100, recovery: 450, yaw: 0 };
    run(r, a, 5000, () => [0, 0], 200, () => {});
    expect(r.dashContactE(5000, 0, -1)).toBeNull();
  });
});
