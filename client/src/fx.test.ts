import * as THREE from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { DARK_RING_COLOUR, FX_MAX_LIVE, FxLayer, channelPulseDue, fxFor, fxSpecForCast, skillTint, type FxKind } from './fx';
import { projColour } from './projectiles';
import { skill, summonSkillDef, type SkillDef } from './master';

describe('fxFor', () => {
  it('maps skills to effects', () => {
    const want: Record<string, FxKind | null> = {
      fire_burst: 'fireBurst', inferno: null, fire_ring: 'flameRing', lightning: 'lightningPillar',
      thunder_push: 'lightningPillar', storm: null, lightning_line: 'lightningLine',
      poison_cloud: 'poisonCloud', blind_cloud: 'blindCloud', basic_melee: null, ice_field: null,
    };
    for (const [id, k] of Object.entries(want)) expect(fxFor(skill(id) as SkillDef), id).toBe(k);
    expect(fxFor(summonSkillDef('dark_aura', 'war_5')!)).toBe('darkRing');
  });
});

describe('skillTint', () => {
  it('colours by style, keeping the old colours elsewhere', () => {
    expect(skillTint(skill('fire_bolt'))).toBe('#ff8a3a');
    expect(skillTint(skill('static_bind'))).toBe('#bfe4ff');
    expect(skillTint(skill('ambush'))).toBe('#a45be0');
    expect(skillTint(skill('basic_bow'))).toBe('#f4e2c0');
    expect(skillTint(skill('ice_bolt'))).toBe('#a8ecff');
    expect(projColour(skill('ambush'))).toBe('#a45be0');
  });
});

describe('fx shapes', () => {
  const at = { x: 0, y: 0, z: 0, yaw: 0 };
  it('sizes a cone fan from its reach and angle, not the 0.3 m floor', () => {
    // inferno is no longer a legacy kind (its fireFan is ElementFx's); a cone spec still draws as a fan
    const sk = skill('inferno') as SkillDef;
    expect(fxSpecForCast(sk, at, 0)).toBeNull();
    const spec = { ...fxSpecForCast(skill('fire_burst') as SkillDef, at, 0)!, radius: sk.range_m, angleDeg: sk.angle_deg };
    const L = new FxLayer();
    L.add(spec);
    L.update(spec.start + spec.duration * 0.9);
    expect(L.group.children[0].scale.x).toBeCloseTo(sk.range_m, 5);
    L.dispose();
  });
  it('blind cloud is a near-black full sphere at high opacity', () => {
    const sk = skill('blind_cloud') as SkillDef;
    const spec = fxSpecForCast(sk, at, 0)!;
    expect(new THREE.Color(spec.colour).getHex()).toBeLessThan(0x151520);
    const L = new FxLayer();
    L.add(spec);
    L.update(spec.start + spec.duration * 0.5);
    const m = L.group.children[0] as THREE.Mesh;
    expect((m.geometry as THREE.SphereGeometry).parameters.thetaLength).toBeCloseTo(Math.PI, 5);
    expect((m.material as THREE.MeshBasicMaterial).opacity).toBeGreaterThanOrEqual(0.7 - 1e-9);
    expect(m.scale.x).toBeGreaterThan(sk.radius_or_half_width_m * 0.9);
    L.dispose();
  });
  it('lightning line points along the cast yaw like the telegraph rects', () => {
    const spec = fxSpecForCast(skill('lightning_line') as SkillDef, { ...at, yaw: 0.7 }, 0)!;
    const L = new FxLayer();
    L.add(spec);
    const m = L.group.children[0] as THREE.Mesh;
    const v = new THREE.Vector3(0, 0, -1).applyEuler(m.rotation);
    expect(v.x).toBeCloseTo(-Math.sin(0.7), 6);
    expect(v.z).toBeCloseTo(-Math.cos(0.7), 6);
    L.dispose();
  });
});

describe('FxLayer', () => {
  it('keeps at most FX_MAX_LIVE meshes, dropping the oldest', () => {
    const L = new FxLayer(), spec = fxSpecForCast(skill('fire_burst')!, { x: 0, y: 0, z: 0, yaw: 0 }, 0)!;
    for (let k = 0; k < 6; k++) L.add({ ...spec, start: k });
    expect(L.count).toBe(FX_MAX_LIVE);
    expect(L.group.children).toHaveLength(FX_MAX_LIVE);
  });
  it('shows an effect after Startup, lasts at least 400 ms and frees its resources', () => {
    const geoDispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const matDispose = vi.spyOn(THREE.Material.prototype, 'dispose');
    const sk = skill('lightning') as SkillDef;
    const spec = fxSpecForCast(sk, { x: 1, y: 0, z: 2, yaw: 0 }, 1000)!;
    expect(spec.start).toBe(1000 + sk.startup_ms);
    expect(spec.duration).toBeGreaterThanOrEqual(400);
    expect(fxSpecForCast(skill('basic_melee') as SkillDef, { x: 0, y: 0, z: 0, yaw: 0 }, 0)).toBeNull();
    const L = new FxLayer();
    L.add(spec);
    L.update(1000);
    expect(L.group.children[0].visible).toBe(false);
    L.update(spec.start + 100);
    expect(L.group.children[0].visible).toBe(true);
    geoDispose.mockClear();
    matDispose.mockClear();
    L.update(spec.start + spec.duration + 1);
    expect(L.count).toBe(0);
    expect(L.group.children.length).toBe(0);
    expect(geoDispose).toHaveBeenCalledTimes(1);
    expect(matDispose).toHaveBeenCalledTimes(1);
    L.add(spec);
    L.dispose();
    expect(L.count).toBe(0);
    geoDispose.mockRestore();
    matDispose.mockRestore();
  });
});

describe('dark aura ring', () => {
  it('is a dark ring of the aura radius that follows its caster', () => {
    const sk = summonSkillDef('dark_aura', 'war_5')!;
    const spec = fxSpecForCast(sk, { x: 0, y: 0, z: 0, yaw: 0 }, 0)!;
    expect(spec.kind).toBe('darkRing');
    expect(spec.colour).toBe(DARK_RING_COLOUR);
    expect(spec.radius).toBe(sk.radius_or_half_width_m);
    let at: [number, number, number] = [5, 1, 5];
    const L = new FxLayer();
    L.add({ ...spec, follow: () => at });
    L.update(spec.start + spec.duration * 0.5);
    const m = L.group.children[0] as THREE.Mesh;
    expect(m.scale.x).toBeCloseTo(sk.radius_or_half_width_m, 5);
    expect([m.position.x, m.position.z]).toEqual([5, 5]);
    at = [9, 1, 2];
    L.update(spec.start + spec.duration * 0.6);
    expect([m.position.x, m.position.z]).toEqual([9, 2]);
    expect(((m.material as THREE.MeshBasicMaterial).opacity)).toBeGreaterThan(0.3);
    L.dispose();
  });
});

describe('channel pulses', () => {
  it('drops a channel whose caster is gone, hidden or dead (the off message may be culled)', () => {
    const seen = { visible: true, dead: false };
    expect(channelPulseDue(1000, 500, seen)).toBe('wait');
    expect(channelPulseDue(1000, 1000, seen)).toBe('pulse');
    expect(channelPulseDue(1000, 1500, null)).toBe('drop');
    expect(channelPulseDue(1000, 1500, { visible: false, dead: false })).toBe('drop');
    expect(channelPulseDue(1000, 1500, { visible: true, dead: true })).toBe('drop');
    expect(channelPulseDue(9000, 1500, { visible: false, dead: false })).toBe('drop');
  });
});
