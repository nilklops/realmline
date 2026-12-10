import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { HORSE_BONES, HORSE_GEAR, type HorseLook, finishHorseModels, horseLookKey, horseModel, normLook, requestHorseModel, setHorseIdle } from './model';
import { type HorseFrame, HorseRig, gaitOf, gaitWeights, strideHz } from './rig';

const starter: HorseLook = { saddle: 'saddle_plain', shoes: 'shoes_plain', barding: 'barding_cloth', reins: 'reins_plain', team: 0 };
const colourHash = (g: THREE.BufferGeometry) => {
  const c = g.getAttribute('color').array as Float32Array;
  let h = 0;
  for (let i = 0; i < c.length; i += 7) h = (h * 31 + Math.round(c[i] * 255)) | 0;
  return `${c.length}:${h}`;
};
const frame = (o: Partial<HorseFrame>): HorseFrame => ({ nowMs: 0, speed: 0, top: 11.7, turn: 0, vy: 0, onGround: true, slope: 0, ...o });

describe('horse model', { timeout: 120000 }, () => {
  it('every grain rides a bone; triangles fit the budget', () => {
    for (const look of [starter, { saddle: 'saddle_war', shoes: 'shoes_grip', barding: 'barding_iron', reins: 'reins_tight', team: 1 }]) {
      const f = horseModel(look, false), c = horseModel(look, true);
      expect(f.unmarked).toBe(0);
      expect(f.triangles).toBeLessThan(30000);
      expect(c.triangles).toBeLessThan(f.triangles / 3);
      for (const b of HORSE_BONES.slice(1)) expect(f.grainsPerBone[b.name], b.name).toBeGreaterThan(100);
      const si = f.geometry.getAttribute('skinIndex'), sw = f.geometry.getAttribute('skinWeight');
      for (let i = 0; i < si.count; i += 97) {
        expect(si.getX(i)).toBeLessThan(HORSE_BONES.length);
        expect(sw.getX(i)).toBe(1);
      }
    }
  });
  it('the withers stand about 1.5 m and the seat sits on the saddle', () => {
    const m = horseModel(starter, false);
    m.geometry.computeBoundingBox();
    const bb = m.geometry.boundingBox!;
    expect(bb.min.y).toBeGreaterThanOrEqual(-0.001);
    expect(bb.max.y).toBeGreaterThan(1.9);
    expect(bb.max.y).toBeLessThan(2.3);
    expect(m.seat[1]).toBeGreaterThan(1.4);
    expect(m.seat[1]).toBeLessThan(1.6);
  });
  it('each gear id and the team change the look; unknown ids are the starter', () => {
    const base = colourHash(horseModel(starter, false).geometry);
    for (const [slot, ids] of Object.entries(HORSE_GEAR))
      for (const id of ids.slice(1)) expect(colourHash(horseModel({ ...starter, [slot]: id }, false).geometry), id).not.toBe(base);
    expect(colourHash(horseModel({ ...starter, team: 1 }, false).geometry)).not.toBe(base);
    expect(colourHash(horseModel({ ...starter, team: -1 }, false).geometry)).not.toBe(base);
    const odd = { saddle: 'nope', shoes: '', barding: 'saddle_war', reins: 'x', team: 0 };
    expect(horseLookKey(odd)).toBe(horseLookKey(starter));
    expect(horseModel(odd, false)).toBe(horseModel(starter, false));
    expect(normLook({ team: 7 }).team).toBe(-1);
  });
  it('a look not built yet is queued and built on idle', () => {
    const q: (() => void)[] = [];
    setHorseIdle((cb) => q.push(cb));
    const look = { ...starter, saddle: 'saddle_light', team: 1 };
    expect(requestHorseModel(look)).toBe(false);
    while (q.length) q.shift()!();
    expect(requestHorseModel(look)).toBe(true);
    finishHorseModels();
  });
});

describe('gaits', () => {
  it('the speed picks the gait; the shares sum to 1', () => {
    expect([0, 1.5, 4, 7, 11].map(gaitOf)).toEqual(['idle', 'walk', 'trot', 'canter', 'gallop']);
    for (let s = 0; s < 13; s += 0.37) {
      const w = gaitWeights(s);
      expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
      for (const v of Object.values(w)) expect(v).toBeGreaterThanOrEqual(-1e-9);
    }
    expect(strideHz(11.7)).toBeGreaterThan(strideHz(1.5));
  });
  it('speeding up through every gait does not pop the pose (one phase, blended gaits)', () => {
    const r = new HorseRig(starter);
    const pose = () => r.mesh.skeleton.bones.map((b) => b.quaternion.clone());
    let prev = pose(), worst = 0, worstSteady = 0, name = '';
    // 5.5 m/s² as the sim's horse speeds up, 60 fps
    for (let t = 0; t < 4000; t += 16) {
      const ph = r.phase;
      r.update(frame({ nowMs: t, speed: Math.min(11.7, (5.5 * t) / 1000) }));
      expect(r.phase - ph).toBeLessThan(0.05);
      const now = pose();
      for (let i = 0; i < now.length; i++) {
        const d = now[i].angleTo(prev[i]);
        if (t > 2200) worstSteady = Math.max(worstSteady, d);
        else if (d > worst) (worst = d), (name = r.mesh.skeleton.bones[i].name);
      }
      prev = now;
    }
    // the blends through walk, trot and canter move no bone faster than the gallop itself does
    expect(worst, name).toBeLessThan(worstSteady * 1.25);
  });
  it('four hoof strikes per stride at a walk, and at a gallop', () => {
    for (const speed of [1.5, 11]) {
      const r = new HorseRig(starter);
      let hits = 0;
      r.onHoof = () => hits++;
      for (let t = 0; t <= 10000; t += 16) r.update(frame({ nowMs: t, speed }));
      expect(hits / r.phase).toBeGreaterThan(3.7);
      expect(hits / r.phase).toBeLessThan(4.3);
    }
    const r = new HorseRig(starter);
    let hits = 0;
    r.onHoof = () => hits++;
    for (let t = 0; t <= 3000; t += 16) r.update(frame({ nowMs: t, speed: 0 }));
    expect(hits).toBe(0);
  });
  it('the seat bobs at a gallop, and leans into a turn', () => {
    const r = new HorseRig(starter);
    const m = new THREE.Matrix4(), p = new THREE.Vector3();
    let lo = Infinity, hi = -Infinity;
    for (let t = 0; t < 3000; t += 16) {
      r.update(frame({ nowMs: t, speed: 11 }));
      r.seat(m);
      p.setFromMatrixPosition(m);
      if (t > 1000) (lo = Math.min(lo, p.y)), (hi = Math.max(hi, p.y));
    }
    expect(hi - lo).toBeGreaterThan(0.05);
    expect(hi - lo).toBeLessThan(0.4);
    for (let t = 3000; t < 4000; t += 16) r.update(frame({ nowMs: t, speed: 11, turn: 1.2 }));
    r.seat(m);
    p.setFromMatrixPosition(m);
    expect(p.x).toBeLessThan(-0.1); // leans left (−X) in a left turn
  });
});

describe('events', () => {
  it('appear fades in over the cast; dismount and fall play out and report done', () => {
    const r = new HorseRig(starter);
    r.event('appear', 0, 1500);
    r.update(frame({ nowMs: 0 }));
    expect(r.mesh.visible).toBe(false);
    for (let t = 0; t <= 1600; t += 16) r.update(frame({ nowMs: t }));
    expect(r.mesh.visible).toBe(true);
    expect((r.mesh.material as THREE.Material).transparent).toBe(false);
    r.event('mount', 1600);
    r.event('dismount', 2000);
    for (let t = 2000; t < 2700; t += 16) r.update(frame({ nowMs: t }));
    expect(r.done()).toBe(false);
    r.update(frame({ nowMs: 2900 }));
    expect(r.done()).toBe(true);

    const f = new HorseRig(starter);
    f.event('fall', 0);
    for (let t = 0; t < 700; t += 16) f.update(frame({ nowMs: t, speed: 11 }));
    const m = new THREE.Matrix4(), p = new THREE.Vector3();
    f.seat(m);
    p.setFromMatrixPosition(m);
    expect(p.y).toBeLessThan(0.9); // on its side
    f.update(frame({ nowMs: 2600 }));
    expect(f.done()).toBe(true);
  });
  it('rear lifts the front, stumble dips the nose', () => {
    const head = (r: HorseRig) => {
      r.mesh.updateMatrixWorld(true);
      return r.mesh.skeleton.bones.find((b) => b.name === 'head')!.getWorldPosition(new THREE.Vector3()).y;
    };
    const r = new HorseRig(starter);
    r.update(frame({ nowMs: 0 }));
    const rest = head(r);
    r.event('rear', 0);
    r.update(frame({ nowMs: 300 }));
    expect(head(r)).toBeGreaterThan(rest + 0.4);
    r.update(frame({ nowMs: 900 }));
    expect(Math.abs(head(r) - rest)).toBeLessThan(0.1);
    r.event('stumble', 1000);
    r.update(frame({ nowMs: 1225 }));
    expect(head(r)).toBeLessThan(rest - 0.15);
  });
  it('far horses go coarse and pose less often; out of view not at all', () => {
    const r = new HorseRig(starter);
    r.setDistance(50, true);
    expect(r.coarseShown).toBe(true);
    r.setDistance(35, true);
    expect(r.coarseShown).toBe(true);
    r.setDistance(30, true);
    expect(r.coarseShown).toBe(false);
    r.setDistance(10, false);
    r.update(frame({ nowMs: 100, speed: 5 }));
    expect(r.phase).toBe(0);
  });
});
