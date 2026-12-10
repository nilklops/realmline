import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { Interp, Rig, type ActorSample } from './actors';
import { slotBlock } from './hud/combat';
import { skill } from './master';
import { St } from './protocol';
import { type ActorRig, makeRig } from './rigs';
import { STYLES } from './voxchars';
import { skinModel } from './anim/skin';
import { SkinRig } from './anim/skinrig';
import { sampleClip } from './anim/testkit';
import { clipEntry } from './anim/library';

const s = (x: number, yaw = 0): ActorSample => ({ x, y: 0, z: 0, yaw, state: 0, flags: 0, hp: 100, maxHp: 100, statusBits: 0 });

describe('remote interpolation', () => {
  it('blends between the samples around the drawn time and holds the newest', () => {
    const b = new Interp();
    b.push(1000, s(0));
    b.push(1050, s(1, 3.1));
    b.push(1100, s(3, -3.1));
    expect(b.sample(1025)!.x).toBeCloseTo(0.5, 9);
    expect(b.sample(1075)!.x).toBeCloseTo(2, 9);
    // yaw takes the short way across ±π
    expect(Math.abs(b.sample(1075)!.yaw)).toBeGreaterThan(3.1);
    expect(b.sample(5000)!.x).toBe(3);
    b.push(1080, s(99)); // older than the newest: ignored
    expect(b.sample(1100)!.x).toBe(3);
  });
  it('does not slide across the map on a respawn teleport', () => {
    const b = new Interp();
    b.push(0, s(0));
    b.push(50, s(100));
    expect([0, 100]).toContain(b.sample(25)!.x);
  });
});

describe('rig foot placement', () => {
  const upd = (rig: ActorRig, y: number, ground: number, vg: number, n = 1, t0 = 0) => {
    for (let i = 0; i < n; i++) rig.update({ ...s(0), y }, null, (t0 + i) * 33, 0.033, ground, null, vg);
  };
  it('stands the rig on the visual ground on a slope', () => {
    const rig = makeRig(0, 'guardian', false);
    upd(rig, 1.0, 1.0, 1.05, 30);
    expect(rig.root.position.y).toBeCloseTo(1.05, 3);
  });
  it('drops the offset in the air and eases it over a step', () => {
    const rig = makeRig(0, 'guardian', false);
    upd(rig, 1.6, 1.0, 1.125, 30);
    expect(rig.root.position.y).toBeCloseTo(1.6, 6); // 0.6 m up: no offset
    const rig2 = makeRig(0, 'guardian', false);
    upd(rig2, 1.0, 1.0, 1.0, 30);
    upd(rig2, 1.0, 1.0, 1.125, 1, 30);
    const first = rig2.root.position.y - 1.0;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(0.125);
    upd(rig2, 1.0, 1.0, 1.125, 5, 31); // 0.165 s more, 0.2 s in all
    expect(rig2.root.position.y).toBeCloseTo(1.125, 2);
  });
  it('snaps the offset on a teleport instead of easing it', () => {
    const rig = makeRig(0, 'guardian', false);
    upd(rig, 1.0, 1.0, 1.0, 30);
    rig.update({ ...s(100), y: 5 }, null, 2000, 0.033, 5, null, 5.125);
    expect(rig.root.position.y).toBeCloseTo(5.125, 6);
  });
  it('puts the blob shadow on the visual ground', () => {
    const rig = makeRig(0, 'guardian', false);
    upd(rig, 1.0, 1.0, 1.1, 3);
    expect(rig.shadow.position.y).toBeCloseTo(1.14, 6);
  });
});

describe('skill slot blocking', () => {
  const me = (o: Partial<{ pw: number; state: number; statuses: string[] }> = {}) => ({
    hp: 1000, maxHp: 1000, pw: o.pw ?? 100, maxPw: 100, state: o.state ?? 0, statuses: new Set(o.statuses ?? []),
  });
  it('darkens for Pw, a missing required effect, death and empty slots', () => {
    expect(slotBlock(skill('ice_field'), me({ pw: 10 }))).toBe('Pw不足');
    expect(slotBlock(skill('ice_field'), me())).toBeNull(); // the cast_ready gate is gone
    expect(slotBlock(skill('ambush'), me())).toBeNull(); // 急襲 needs no stealth since the 2026-12-08 kits
    const needsStealth = { ...skill('ambush')!, required_effect: 'stealth' };
    expect(slotBlock(needsStealth, me())).toMatch(/^要:/);
    expect(slotBlock(needsStealth, me({ statuses: ['stealth'] }))).toBeNull();
    expect(slotBlock(skill('ice_field'), me({ statuses: ['disarm'] }))).toBe('封');
    expect(slotBlock(skill('basic_magic'), me({ statuses: ['disarm'] }))).toBeNull();
    expect(slotBlock(skill('ice_field'), me({ statuses: ['snare'] }))).toBeNull(); // 縛り still acts
    expect(slotBlock(skill('basic_melee'), me({ state: 9 }))).toBe('戦闘不能');
    expect(slotBlock(undefined, me())).toBe('空き');
  });
});

describe('rig looks', () => {
  const lookMats = (r: SkinRig) => r.lookMats;
  it('every style has grains on its weapon bones', () => {
    for (const style of STYLES) {
      const g = skinModel(style, 0, false, false).grainsPerBone;
      expect(g[style === 'ranger' ? 'arrowNock' : 'weaponR'] ?? 0, style).toBeGreaterThan(0);
      if (style === 'guardian' || style === 'ranger' || style === 'infiltrator') expect(g.weaponL ?? 0, style).toBeGreaterThan(0);
    }
  });
  it('shows a flame only while burning', () => {
    const rig = makeRig(0, 'pyromancer', false);
    const f = () => { let v = false; rig.root.traverse((o) => { if (o.name === 'burn' && (o as THREE.Mesh).isMesh && o.visible) v = true; }); return v; };
    expect(f()).toBe(false);
    rig.setBurning(true, 0);
    expect(f()).toBe(true);
    rig.setBurning(false, 0);
    expect(f()).toBe(false);
    rig.dispose();
  });
  it('keeps look, death and burning across the coarse switch', () => {
    const rig = makeRig(1, 'guardian', false) as SkinRig;
    const quats = () => rig.mesh.skeleton.bones.map((b) => b.quaternion.toArray());
    const burnVisible = () => rig.root.getObjectByName('burn')!.visible;
    rig.update({ ...s(0), flags: 2 }, null, 0, 0.016, 0, null, 0);
    rig.update({ ...s(0), flags: 2 }, null, 500, 0.016, 0, null, 0);
    rig.setDistance(10);
    const fine = rig.mesh.geometry, q = quats();
    rig.setLook('enemyShimmer', 0);
    rig.setBurning(true, 0);
    rig.setDistance(30); // coarse
    expect(rig.mesh.geometry).not.toBe(fine);
    expect(quats()).toEqual(q);
    for (const m of lookMats(rig)) expect(m.opacity).toBeLessThan(1);
    expect(burnVisible()).toBe(true);
    rig.setDistance(10);
    expect(rig.mesh.geometry).toBe(fine);
    expect(quats()).toEqual(q);
    for (const m of lookMats(rig)) expect(m.opacity).toBeLessThan(1);
    expect(burnVisible()).toBe(true);
    // death: a dead rig switched far stays faded
    const rig2 = makeRig(0, 'pyromancer', false) as SkinRig;
    rig2.update({ ...s(0), state: 9 }, null, 0, 0.016, 0, null, 0);
    rig2.update({ ...s(0), state: 9 }, null, 800, 0.016, 0, null, 0);
    rig2.setDistance(40);
    expect(rig2.coarse).toBe(true);
    expect(lookMats(rig2).length).toBeGreaterThanOrEqual(2);
    for (const m of lookMats(rig2)) expect(m.opacity).toBeLessThanOrEqual(0.45);
    rig.dispose();
    rig2.dispose();
  });
  it('has no back flag', () => {
    for (const team of [0, 1]) {
      const rig = makeRig(team, 'guardian', false);
      expect(rig.root.getObjectByName('flag')).toBeUndefined();
      rig.dispose();
    }
  });
  it('a caster holds the staff upright and the wind-up lifts its orb overhead', () => {
    for (const style of ['pyromancer', 'frostbinder', 'stormcaller']) {
      const rig = makeRig(0, style, false) as SkinRig;
      const glow = rig.root.getObjectByName('glow') as THREE.Mesh;
      expect(glow.parent, style).toBe(rig.bone('weaponR'));
      const orbY = () => {
        rig.root.updateMatrixWorld(true);
        glow.geometry.computeBoundingBox();
        return glow.localToWorld(glow.geometry.boundingBox!.getCenter(new THREE.Vector3())).y;
      };
      const smp = { ...s(0), flags: 2 };
      rig.update(smp, null, 0, 0.016, 0, null, 0);
      const idle = orbY();
      expect(idle, style).toBeGreaterThan(1.9); // above the head at rest
      const act = { skill: 'basic_magic', geometry: 'projectile' as const, t0: 0, startup: 500, active: 100, recovery: 200, yaw: 0 };
      // played from its start (a first sight at e = 450 would still be fading in) and in Startup (remotes gate by state)
      const wind = { ...smp, state: St.Startup };
      for (let t = 0; t < 450; t += 16) rig.update(wind, act, t, 0.016, 0, null, 0);
      rig.update(wind, act, 450, 0.016, 0, null, 0);
      expect(orbY(), style).toBeGreaterThan(idle + 0.2); // raised, not swung down
      rig.dispose();
    }
  });
  it('the staff stays upright on the torso in every pose', () => {
    const clips = ['idle', 'walk', 'walk_back', 'strafe_L', 'strafe_R', 'crouch', 'crouch_walk', 'jump_up', 'fall', 'land_light', 'land_heavy', 'step_ready', 'step_L', 'step_R'];
    const up = new THREE.Vector3();
    for (const name of clips) {
      const d = clipEntry('staff', name).duration;
      for (let i = 0; i < 10; i++) {
        const t = (i / 9) * d;
        up.set(0, 1, 0).applyQuaternion(sampleClip('staff', name, t).weaponR.q);
        expect(up.y, `${name} t=${t.toFixed(3)}`).toBeGreaterThanOrEqual(Math.cos(0.6));
      }
    }
  });
  it('places the name plate height on the model', () => {
    const g = makeRig(0, 'guardian', false), p = makeRig(0, 'pyromancer', false);
    expect(g.height).toBeGreaterThan(1.6);
    expect(p.height).toBeGreaterThan(g.height); // the pointed hat
    expect(p.height).toBeLessThanOrEqual(2.4);
  });
});

describe('Rig (summons) M2 hooks', () => {
  it('has no skill playback (no clips)', () => {
    expect(new Rig(0, undefined, false, 'cavalier').skillPlayback()).toBeNull();
  });
});

const idleSample: ActorSample = { x: 0, y: 0, z: 0, yaw: 0, state: St.Idle, flags: 2, hp: 1, maxHp: 1, statusBits: 0 };
describe('Rig (summons) M3 flash', () => {
  it('Rig.flash lights every lit material of a summon and returns to its base', () => {
    for (const id of ['cavalier', 'siege_beast', 'war_spirit']) {
      const rig = new Rig(0, undefined, false, id);
      const lit: THREE.MeshLambertMaterial[] = [];
      rig.root.traverse((o) => { const m = (o as THREE.Mesh).material; if (m instanceof THREE.MeshLambertMaterial) lit.push(m); });
      const base = lit.map((m) => m.emissive.r);
      rig.flash(0, 1);
      rig.update(idleSample, null, 0, 0.016, 0, null, 0);
      lit.forEach((m, k) => expect(m.emissive.r).toBeCloseTo(Math.min(1, base[k] + 0.85)));
      rig.update(idleSample, null, 200, 0.016, 0, null, 0);
      lit.forEach((m, k) => expect(m.emissive.r).toBeCloseTo(base[k]));
    }
  });
});
