import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { Rig, type ActorSample } from '../actors';
import { St } from '../protocol';
import { makeRig, refreshRig } from '../rigs';
import { Kind } from '../protocol';
import { SkinRig } from './skinrig';
import { BONE_NAMES } from './bones';

const s = (o: Partial<ActorSample> = {}): ActorSample => ({ x: 0, y: 0, z: 0, yaw: 0, state: St.Idle, flags: 2, hp: 1, maxHp: 1, statusBits: 0, ...o });
const quats = (r: SkinRig) => r.mesh.skeleton.bones.map((b) => b.quaternion.toArray().map((v) => +v.toFixed(6)));

describe('SkinRig', () => {
  it('root.position is the sample plus the foot offset in every state and during a skill', () => {
    const r = makeRig(0, 'vanguard', false) as SkinRig;
    const act = { skill: 'leap_strike', geometry: 'dash' as const, t0: 0, startup: 300, active: 100, recovery: 700, yaw: 0 };
    for (const state of Object.values(St))
      for (const t of [0, 150, 320, 600]) {
        r.update(s({ x: 3, y: 2, z: -4, state }), state === St.Startup ? act : null, t, 0.016, 2, null, 2);
        expect(r.root.position.toArray()).toEqual([3, 2, -4]);
      }
  });
  it('a coarse swap keeps the skeleton and the pose; handR moves < 1 grain (Review Focus 5)', () => {
    const r = makeRig(0, 'guardian', false) as SkinRig;
    const act = { skill: 'basic_melee', geometry: 'cone' as const, t0: 0, startup: 200, active: 100, recovery: 450, yaw: 0 };
    // T11b: play the swing from its start, so it is mid-swing (weight > 0) at the swap
    for (let t = 0; t <= 180; t += 16) r.update(s({ state: St.Startup }), act, t, 0.016, 0, null, 0);
    r.update(s({ state: St.Startup }), act, 180, 0.016, 0, null, 0);
    const handCentre = () => {
      r.root.updateMatrixWorld(true);
      const g = r.mesh.geometry, si = g.getAttribute('skinIndex'), box = new THREE.Box3(), v = new THREE.Vector3();
      const hand = r.mesh.skeleton.bones.findIndex((b) => b.name === 'handR');
      for (let i = 0; i < si.count; i++) if (si.getX(i) === hand) box.expandByPoint(r.mesh.getVertexPosition(i, v).applyMatrix4(r.mesh.matrixWorld));
      return box.getCenter(new THREE.Vector3());
    };
    const sk = r.mesh.skeleton, q = quats(r), fine = handCentre();
    r.setDistance(40);
    expect(r.coarse).toBe(true);
    expect(r.mesh.skeleton).toBe(sk);
    expect(quats(r)).toEqual(q);
    expect(handCentre().distanceTo(fine)).toBeLessThan(0.022);
  });
  it('a rig skipped (culled) for 10 s poses like one updated every frame (Review Focus 2)', () => {
    const a = makeRig(1, 'ranger', false) as SkinRig, b = makeRig(1, 'ranger', false) as SkinRig;
    for (let t = 0; t <= 10_000; t += 16) {
      const x = t < 6000 ? (5 * t) / 1000 : 30, st = t > 9000 ? St.Stun : St.Idle;
      a.setDistance(10, t >= 10_000); b.setDistance(10, true);
      a.update(s({ x, state: st }), null, t, 0.016, 0, null, 0);
      b.update(s({ x, state: st }), null, t, 0.016, 0, null, 0);
    }
    expect(quats(a)).toEqual(quats(b));
  });
  it('a hidden rig does nothing, then poses like a rig that was never hidden (Review Focus 2)', () => {
    const a = makeRig(0, 'infiltrator', false) as SkinRig, b = makeRig(0, 'infiltrator', false) as SkinRig;
    a.update(s(), null, 0, 0.016, 0, null, 0);
    a.setLook('hidden', 0);
    const q = quats(a);
    for (let t = 16; t <= 5000; t += 16) {
      a.update(s({ x: t / 400 }), null, t, 0.016, 0, null, 0);
      if (t < 5000) expect(quats(a)).toEqual(q);
    }
    a.setLook('normal', 5016); b.setLook('normal', 5016);
    a.update(s({ x: 12.54, state: St.Stun }), null, 5016, 0.016, 0, null, 0);
    b.update(s({ x: 12.54, state: St.Stun }), null, 5016, 0.016, 0, null, 0);
    expect(quats(a)).toEqual(quats(b));
  });
  it('update never mutates the sample, the action or the self motion (spec 7)', () => {
    const r = makeRig(0, 'vanguard', false);
    const smp = s({ x: 1, z: 2, state: St.Active }), act = { skill: 'axe_strike', geometry: 'cone' as const, t0: 0, startup: 170, active: 100, recovery: 850, yaw: 0.3 };
    const self = { vy: -2, stepSide: 'L' as const };
    const copy = structuredClone({ smp, act, self });
    for (let t = 0; t <= 1200; t += 16) r.update(smp, act, t, 0.016, 0, 0.3, 0, self);
    expect({ smp, act, self }).toEqual(copy);
  });
  it('makeRig: a summon is the old Rig; refreshRig swaps the type both ways', () => {
    expect(makeRig(0, undefined, false, 'cavalier')).toBeInstanceOf(Rig);
    expect(makeRig(0, 'ranger', false)).toBeInstanceOf(SkinRig);
    expect(makeRig(0, undefined, true)).toBeInstanceOf(SkinRig);
    const scene = new THREE.Scene();
    let r = makeRig(1, undefined, false, 'cavalier'); scene.add(r.root, r.shadow);
    r = refreshRig(scene, r, { team: 1, kind: Kind.Infantry, style: 'ranger' }, Kind.Dummy);
    expect(r).toBeInstanceOf(SkinRig);
    expect(scene.children).toEqual([r.root, r.shadow]);
  });
  it('coarse, height and root.visible stay readable (p2b/p2c scripts)', () => {
    const r = makeRig(0, 'pyromancer', false);
    expect(r.coarse).toBe(false);
    expect(r.height).toBeGreaterThan(1.9);
    r.setLook('hidden', 0);
    expect(r.root.visible).toBe(false);
  });
  it('frozen holds the pose', () => {
    const r = makeRig(0, 'vanguard', false) as SkinRig;
    r.update(s(), null, 0, 0.016, 0, null, 0);
    r.setFrozen(true);
    const q = quats(r);
    r.update(s({ state: St.Stun }), null, 500, 0.016, 0, null, 0);
    expect(quats(r)).toEqual(q);
  });
  it('weaponPoints gives the axe hilt and tip in world space, following the body yaw', () => {
    const r = new SkinRig(0, 'vanguard', false);
    r.update({ x: 3, y: 0, z: 4, yaw: Math.PI / 2, state: St.Idle, flags: 2, hp: 1, maxHp: 1, statusBits: 0 }, null, 1000, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
    const out: THREE.Vector3[] = [];
    expect(r.weaponPoints(out)).toBe(2);
    expect(out[0].distanceTo(new THREE.Vector3(3, 0, 4))).toBeLessThan(2.5);
    // Task 2's axe band is 10 grains (0.22 m) wide, the spike's ~22 cm band
    expect(out[0].distanceTo(out[1])).toBeCloseTo(0.22, 3);
    // the same body turned half round: the points swing round the feet with it
    const r2 = new SkinRig(0, 'vanguard', false);
    r2.update({ x: 3, y: 0, z: 4, yaw: -Math.PI / 2, state: St.Idle, flags: 2, hp: 1, maxHp: 1, statusBits: 0 }, null, 1000, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
    const out2: THREE.Vector3[] = [];
    r2.weaponPoints(out2);
    expect(out2[1].x - 3).toBeCloseTo(-(out[1].x - 3), 4);
    expect(out2[1].z - 4).toBeCloseTo(-(out[1].z - 4), 4);
    expect(out2[1].y).toBeCloseTo(out[1].y, 4);
  });
  it('weaponPoints: two per weapon frame (both daggers), none for the dummy', () => {
    const d = new SkinRig(0, 'infiltrator', false);
    d.update(s(), null, 0, 0.016, 0, null, 0);
    expect(d.weaponPoints([])).toBe(4);
    const dummy = new SkinRig(0, undefined, true);
    dummy.update(s(), null, 0, 0.016, 0, null, 0);
    expect(dummy.weaponPoints([])).toBe(0);
  });
  it('skillPlayback reports the skill clip sample and the look opacity', () => {
    const r = new SkinRig(0, 'vanguard', false);
    const a = { skill: 'axe_strike', geometry: 'cone' as const, t0: 1000, startup: 170, active: 100, recovery: 850, yaw: 0 };
    expect(r.skillPlayback()).toBeNull();
    // T21: play from the cast's start (a first update at e = S has weight 0)
    for (let t = 1000; t <= 1160; t += 16) r.update({ x: 0, y: 0, z: 0, yaw: 0, state: t < 1170 ? St.Startup : St.Active, flags: 2, hp: 1, maxHp: 1, statusBits: 0 }, a, t, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
    r.update({ x: 0, y: 0, z: 0, yaw: 0, state: St.Active, flags: 2, hp: 1, maxHp: 1, statusBits: 0 }, a, 1170, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
    const pb = r.skillPlayback()!;
    expect([pb.skill, pb.clip, pb.opacity]).toEqual(['axe_strike', 'axe_chop', 1]);
    expect(pb.time).toBeCloseTo(0.22, 6); // e = S = 170 maps to contact[0]
    expect(pb.markers?.trail).toBeDefined();
    r.setLook('allyStealth', 1170);
    expect(r.skillPlayback()!.opacity).toBe(0.45);
    // the skill over: no playback
    r.update(s(), null, 3000, 1 / 60, 0, null, 0, { vy: 0, stepSide: null });
    expect(r.skillPlayback()).toBeNull();
  });
  it('flash: emissive follows flashAt on the rig clock', () => {
    const rig = new SkinRig(0, 'vanguard', false);
    const mat = rig.mesh.material as THREE.MeshLambertMaterial;
    rig.flash(1000, 1);
    for (const [t, k] of [[1000, 1], [1027.5, 0.6], [1109, 0.12], [1110, 0]] as const) {
      rig.update(s(), null, t, 0.016, 0, null, 0);
      expect(mat.emissive.r).toBeCloseTo(k * 0.85);
      expect(mat.emissive.b).toBeCloseTo(k * 0.82);
    }
  });
});

describe('SkinRig mining (Task 39)', () => {
  const node = { x: 0, y: 0, z: -2 };
  const mine = (r: SkinRig, from: number, to: number, o: Partial<ActorSample> = {}) => {
    for (let t = from; t <= to; t += 16) r.update(s({ flags: 3, ...o }), null, t, 0.016, 0, null, 0);
  };
  it.each(['vanguard', 'guardian', 'ranger', 'infiltrator', 'pyromancer'])('%s: crouched at a live node holds the pickaxe with the weapon stowed, then puts it away', (style) => {
    const r = new SkinRig(0, style, false);
    const pick = r.root.getObjectByName('pick-hold')!;
    expect(pick.visible).toBe(false);
    r.setMine(node);
    mine(r, 0, 600);
    expect(r.minePhase()).not.toBeNull();
    expect(pick.visible).toBe(true);
    expect(pick.parent!.name).toBe('handR');
    for (const b of ['weaponR', 'weaponL', 'arrowNock'] as const) expect(r.bone(b).scale.x, b).toBe(0);
    // the pick turns as weaponR, which the clip aims
    expect(pick.quaternion.angleTo(r.bone('weaponR').quaternion)).toBeLessThan(1e-6);
    // crouch released: the pick goes and the weapon is back
    for (let t = 616; t <= 1200; t += 16) r.update(s({ flags: 2 }), null, t, 0.016, 0, null, 0);
    expect(r.minePhase()).toBeNull();
    expect(pick.visible).toBe(false);
    for (const b of ['weaponR', 'weaponL', 'arrowNock'] as const) expect(r.bone(b).scale.x, b).toBe(1);
  });
  it('without a node the crouch stays a crouch and the weapon stays in hand', () => {
    const r = new SkinRig(0, 'vanguard', false);
    mine(r, 0, 600);
    expect(r.minePhase()).toBeNull();
    expect(r.root.getObjectByName('pick-hold')!.visible).toBe(false);
    expect(r.bone('weaponR').scale.x).toBe(1);
  });
  it('faces the node it mines (a remote facing away turns to it)', () => {
    const r = new SkinRig(0, 'vanguard', false);
    r.setMine({ x: 2, y: 0, z: 0 });
    mine(r, 0, 800, { yaw: Math.PI });
    // the body faces -Z at yaw 0; facing +X is yaw -π/2
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(r.body.quaternion);
    expect(f.x).toBeCloseTo(1, 2);
  });
  it('reports each strike once, at the pick point in front of the body near the ground', () => {
    const r = new SkinRig(0, 'vanguard', false);
    r.setMine(node);
    const out = new THREE.Vector3();
    let n = 0;
    const at: THREE.Vector3[] = [];
    for (let t = 0; t <= 2000; t += 16) {
      r.update(s({ flags: 3 }), null, t, 0.016, 0, null, 0);
      if (r.takeMineStrike(out)) { n++; at.push(out.clone()); }
    }
    expect(n).toBe(2); // 0.42 s and 1.32 s into the 0.9 s loop
    for (const p of at) {
      expect(p.z).toBeLessThan(-0.5); // toward the node (-Z)
      expect(p.y).toBeLessThan(0.6);
    }
    expect(r.takeMineStrike(out)).toBe(false);
  });
  it('the dummy has no pickaxe', () => {
    const d = new SkinRig(0, undefined, true);
    expect(d.root.getObjectByName('pick-hold')).toBeUndefined();
  });
});

describe('SkinRig town emotes (Task 11)', () => {
  it('an emote stows the held items while it shows; walking ends it and the weapon comes back', () => {
    const r = makeRig(-1, 'guardian', false) as SkinRig;
    r.setEmote('wave');
    for (let t = 0; t <= 600; t += 16) r.update(s(), null, t, 0.016, 0, null, 0);
    expect(r.emoteShown()).toBe(true);
    for (const b of ['weaponR', 'weaponL', 'arrowNock'] as const) expect(r.bone(b).scale.x, b).toBe(0);
    for (let t = 616; t <= 1400; t += 16) r.update(s({ z: -(t - 616) * 0.004 }), null, t, 0.016, 0, null, 0);
    expect(r.emoteShown()).toBe(false);
    expect(r.bone('weaponR').scale.x).toBe(1);
  });
  it('setEmote(null) ends it', () => {
    const r = makeRig(-1, 'ranger', false) as SkinRig;
    r.setEmote('sit');
    for (let t = 0; t <= 800; t += 16) r.update(s(), null, t, 0.016, 0, null, 0);
    expect(r.emoteShown()).toBe(true);
    r.setEmote(null);
    for (let t = 816; t <= 1400; t += 16) r.update(s(), null, t, 0.016, 0, null, 0);
    expect(r.emoteShown()).toBe(false);
  });
  it('a one-shot pressed again (setEmote with the next press) plays again; emotePlaying ends with the clip', () => {
    const r = makeRig(-1, 'guardian', false) as SkinRig;
    r.update(s(), null, 0, 0.016, 0, null, 0); // not fresh (a fresh rig does not replay a one-shot)
    r.setEmote('bow', 1);
    for (let t = 16; t <= 400; t += 16) r.update(s(), null, t, 0.016, 0, null, 0);
    expect([r.emotePlaying(), r.emoteShown()]).toEqual([true, true]);
    for (let t = 416; t <= 3000; t += 16) r.update(s(), null, t, 0.016, 0, null, 0);
    expect([r.emotePlaying(), r.emoteShown()]).toEqual([false, false]);
    r.setEmote('bow', 1); // the same press again: nothing
    for (let t = 3016; t <= 3400; t += 16) r.update(s(), null, t, 0.016, 0, null, 0);
    expect(r.emotePlaying()).toBe(false);
    r.setEmote('bow', 2);
    for (let t = 3416; t <= 3800; t += 16) r.update(s(), null, t, 0.016, 0, null, 0);
    expect([r.emotePlaying(), r.emoteShown()]).toEqual([true, true]);
  });
});

describe('SkinRig head drop (Task 11 plates)', () => {
  it('about 0 standing, half a metre down sitting', () => {
    const r = makeRig(-1, 'pyromancer', false) as SkinRig;
    for (let t = 0; t <= 600; t += 16) r.update(s(), null, t, 0.016, 0, null, 0);
    expect(Math.abs(r.headDrop())).toBeLessThan(0.08);
    r.setEmote('sit');
    for (let t = 616; t <= 2000; t += 16) r.update(s(), null, t, 0.016, 0, null, 0);
    expect(r.headDrop()).toBeLessThan(-0.3);
  });
});

describe('SkinRig P2 gathering', () => {
  const at = (r: SkinRig, from: number, to: number, o: Partial<ActorSample> = {}) => {
    for (let t = from; t <= to; t += 16) r.update(s({ flags: 2, ...o }), null, t, 0.016, 0, null, 0);
  };
  it.each([['wood', 'axe'], ['herb', 'sickle'], ['fish', 'rod'], ['spring', 'ladle']])('%s: standing still holds the %s with the weapon stowed, then puts it away', (kind, tool) => {
    const r = new SkinRig(0, 'vanguard', false);
    const g = r.root.getObjectByName(`tool-hold-${tool}`)!;
    expect(g.visible).toBe(false);
    r.setGather(kind, { x: 0, y: 0, z: -2 });
    at(r, 0, 700);
    expect(g.visible).toBe(true);
    expect(g.parent!.name).toBe('handR');
    expect(r.shownTool).toBe(tool);
    // turned as weaponR (the baked keys are not exactly unit, so compare the components, not angleTo)
    expect(g.quaternion.toArray()).toEqual(r.bone('weaponR').quaternion.toArray());
    for (const b of ['weaponR', 'weaponL', 'arrowNock'] as const) expect(r.bone(b).scale.x, b).toBe(0);
    const tip = new THREE.Vector3();
    expect(r.toolTip(tip)).toBe(true);
    // only one tool shows
    for (const o of ['axe', 'sickle', 'rod', 'ladle']) if (o !== tool) expect(r.root.getObjectByName(`tool-hold-${o}`)!.visible, o).toBe(false);
    r.setGather(null);
    at(r, 716, 1300);
    expect(g.visible).toBe(false);
    expect(r.toolTip(tip)).toBe(false);
    for (const b of ['weaponR', 'weaponL', 'arrowNock'] as const) expect(r.bone(b).scale.x, b).toBe(1);
  });
  it('ore swings the pickaxe without crouching; forage stows the weapon with empty hands', () => {
    const r = new SkinRig(0, 'guardian', false);
    r.setGather('ore', { x: 0, y: 0, z: -2 });
    at(r, 0, 700);
    expect(r.root.getObjectByName('pick-hold')!.visible).toBe(true);
    expect(r.minePhase()).not.toBeNull();
    r.setGather('forage', { x: 0, y: 0, z: -2 });
    at(r, 716, 1500);
    expect(r.root.getObjectByName('pick-hold')!.visible).toBe(false);
    expect(r.shownTool).toBeNull();
    expect(r.bone('weaponR').scale.x).toBe(0);
  });
  it('faces the point it works; the fish rod tip is out over the water, high', () => {
    const r = new SkinRig(0, 'ranger', false);
    r.setGather('fish', { x: 3, y: 0, z: 0 });
    at(r, 0, 3000, { yaw: Math.PI });
    expect(Math.abs(Math.sin(r.body.rotation.y - Math.atan2(-3, 0)))).toBeLessThan(0.05);
    const tip = new THREE.Vector3();
    expect(r.toolTip(tip)).toBe(true);
    expect(tip.x).toBeGreaterThan(1);
    expect(tip.y).toBeGreaterThan(1.5);
  });
  it('an unknown kind is ignored', () => {
    const r = new SkinRig(0, 'vanguard', false);
    r.setGather('mount');
    at(r, 0, 500);
    expect(r.shownTool).toBeNull();
    expect(r.bone('weaponR').scale.x).toBe(1);
  });
});
