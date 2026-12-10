// client/src/anim/clips/signature.test.ts
import { describe, expect, it } from 'vitest';
import { ANIM, MASTER, skill } from '../../master';
import { dashWindow } from '../dash';
import { gripOf } from '../bones';
import { clipEntry, clipNames, hasClip } from '../library';
import { effectiveActive, mapSkillTime } from '../timing';
import { clipForSkill, GEOMETRY_CLIP, SIGNATURE_SKILLS } from '../skillclips';
import type { Pose } from '../author';
import { defOf, hullAt } from './cliptest';
import { CLIP_DEFS } from './index';
import { GRIPS, INFANTRY_BONES } from '../bones';
import * as THREE from 'three/webgpu';
import { boneGrains } from '../skin';
import { solvePose } from '../solve';
import { sampleClip } from '../testkit';
import { ICE_FLARE, LEAP_AIR } from './signature';

const built = () => SIGNATURE_SKILLS.filter((id) => hasClip(gripOf(skill(id)!.style_ids[0]), id));

describe('signature clips (guardian, vanguard)', () => {
  it('include the six guardian/vanguard ones', () => {
    expect(built()).toEqual(expect.arrayContaining(['shield_strike', 'shield_charge', 'quake', 'heavy_cleave', 'triple_cleave', 'leap_strike']));
  });
  it('map identically onto their skill time', () => {
    for (const id of built()) {
      const s = skill(id)!, g = gripOf(s.style_ids[0]), c = clipEntry(g, id);
      const Aeff = effectiveActive(s.active_ms, s.hit_count, s.hit_interval_ms), T = s.startup_ms + Aeff + s.recovery_ms;
      expect(c.duration).toBeCloseTo(T / 1000, 9);
      for (let e = 0; e <= T; e += 10)
        expect(mapSkillTime(e, s.startup_ms, Aeff, s.recovery_ms, s.hit_count, s.hit_interval_ms, { duration: c.duration, markers: c.markers! })).toBeCloseTo(e / 1000, 6);
    }
  });
  it('triple_cleave has 3 contacts at 0.35, 0.65, 0.95', () => {
    expect(clipEntry('axe', 'triple_cleave').markers!.contact).toEqual([0.35, 0.65, 0.95]);
  });
  it('leap_strike lasts 1.1 s, slams the ground at its impact, keeps the arc out of the clip', () => {
    const d = defOf('axe', 'leap_strike');
    expect(d.duration).toBe(1.1);
    expect(d.markers!.impact).toBe(0.4);
    const low = Math.min(...hullAt('axe', 'leap_strike', 0.4).map((p) => p.y));
    expect(low).toBeGreaterThanOrEqual(-0.001);
    expect(low).toBeLessThanOrEqual(0.022);
    for (let t = 0; t <= 1.1; t += 1 / 60) expect((d.pose(t) as Pose).hipsPos[1]).toBeLessThanOrEqual(0.15);
  });
  it('leap_strike flies over the tuned dash window and slams at its end (Task 34)', () => {
    const vd = ANIM.visual_dash.leap_strike, s = skill('leap_strike')!;
    const w = dashWindow({ skill: 'leap_strike', geometry: 'dash', t0: 0, startup: s.startup_ms, active: s.active_ms, recovery: s.recovery_ms, yaw: 0 }, vd);
    expect(LEAP_AIR[0]).toBeCloseTo(w[0] / 1000, 9);
    expect(LEAP_AIR[1]).toBeCloseTo(w[1] / 1000, 9);
    expect(defOf('axe', 'leap_strike').markers!.impact).toBeCloseTo(w[1] / 1000, 9);
    // a hang: the axe stays cocked behind the head (both hands high) for ≥ 50 ms before the 120 ms downswing
    const hand = (t: number) => hullAt('axe', 'leap_strike', t)[0].y;
    for (let t = 0.225; t <= 0.28; t += 1 / 120) expect(hand(t), `cocked at ${t.toFixed(3)}`).toBeGreaterThan(hand(0.4) + 0.3);
  });
  it('leap_strike raises the axe up the right side at the launch, with no pop before the downswing', () => {
    // axe hull points: [0] the pommel, [1] the top of the haft, [7] the middle of the edge; the hand lies
    // on the haft between the pommel and the top, so top.y > pommel.y puts the head above the hand
    const at = (t: number) => hullAt('axe', 'leap_strike', t);
    for (const t of [0.105, ...Array.from({ length: 6 }, (_, i) => (7 + i) / 60)]) {
      const h = at(t);
      expect(h[1].x, `head right of the body at ${t}`).toBeGreaterThan(0);
      expect(h[1].y, `head above the hand at ${t}`).toBeGreaterThan(h[0].y);
    }
    // every 60 fps frame up to the downswing (0.28): the head moves less than 0.5 m
    let prev = at(0);
    for (let i = 1; i / 60 <= 0.28; i++) {
      const h = at(i / 60);
      for (const k of [1, 7]) expect(h[k].distanceTo(prev[k]), `head step at ${(i / 60).toFixed(3)}`).toBeLessThan(0.5);
      prev = h;
    }
  });
  it('shield_charge runs 3 strides leaning forward inside its dash window', () => {
    const d = defOf('shieldSword', 'shield_charge');
    let swaps = 0, prev = 0;
    for (let t = 0.125; t <= 0.45; t += 1 / 240) {
      const p = d.pose(t) as Pose, s = Math.sign(p.footR.p[2] - p.footL.p[2]);
      if (prev && s && s !== prev) swaps++;
      if (s) prev = s;
    }
    expect(swaps).toBeGreaterThanOrEqual(3);
    const mid = d.pose(0.29) as Pose;
    expect(mid.hips[0] + mid.spine[0] + mid.chest[0]).toBeLessThanOrEqual(-0.45);
  });
  it('quake lifts the right ankle ≥ 0.45 m before the stamp and plants it at contact', () => {
    const d = defOf('shieldSword', 'quake');
    let top = 0;
    for (let t = 0.1; t <= 0.38; t += 1 / 120) top = Math.max(top, (d.pose(t) as Pose).footR.p[1]);
    expect(top).toBeGreaterThanOrEqual(0.45);
    expect((d.pose(0.4) as Pose).footR.p[1]).toBeLessThanOrEqual(0.1);
  });
  it('heavy_cleave winds the axe behind the back and strikes the ground', () => {
    expect(Math.max(...hullAt('axe', 'heavy_cleave', 0.27).map((p) => p.z))).toBeGreaterThanOrEqual(0.25);
    let low = Infinity;
    for (let t = 0.33; t <= 0.43; t += 1 / 60) low = Math.min(low, ...hullAt('axe', 'heavy_cleave', t).map((p) => p.y));
    expect(low).toBeLessThanOrEqual(0.05);
  });
  it('shield_strike pushes the shield ≥ 0.35 m forward at contact', () => {
    expect(Math.min(...hullAt('shieldSword', 'shield_strike', 0.33, 1).map((p) => p.z))).toBeLessThanOrEqual(-0.35);
  });
  it('every grip has a looping run of 0.3 s', () => {
    for (const g of GRIPS) {
      const r = clipEntry(g, 'run');
      expect([r.loop, r.duration]).toEqual([true, 0.3]);
    }
  });
});

describe('signature clips (casters, ranger, infiltrator)', () => {
  it('all 13 exist', () => expect(built().sort()).toEqual([...SIGNATURE_SKILLS].sort()));
  it('storm has 3 contacts with the staff up at each', () => {
    const m = clipEntry('staff', 'storm').markers!;
    expect(m.contact).toEqual([0.7, 1.0, 1.3]);
    for (const c of m.contact) expect(Math.max(...hullAt('staff', 'storm', c).map((p) => p.y))).toBeGreaterThanOrEqual(1.8);
  });
  it('ice_field kneels at contact; hide sinks by the end of startup', () => {
    expect((defOf('staff', 'ice_field').pose(0.65) as Pose).hipsPos[1]).toBeLessThanOrEqual(-0.3);
    expect((defOf('daggers', 'hide').pose(0.4) as Pose).hipsPos[1]).toBeLessThanOrEqual(-0.2);
  });
  it('ambush crosses the daggers at contact', () => {
    const tip = (f: number) => hullAt('daggers', 'ambush', 0.45, f).reduce((a, p) => (p.z < a.z ? p : a));
    expect(tip(0).x).toBeLessThan(tip(1).x); // crossed: the right blade's tip (weaponR, hand at model +X) ends left of the left blade's
  });
});

describe('provisional clips are gone', () => {
  it('no infantry skill resolves to prov_', () => {
    for (const s of MASTER.skills.filter((k) => k.style_ids.length))
      for (const st of s.style_ids) expect(clipForSkill(s.id, s.geometry, gripOf(st)), `${s.id}/${st}`).not.toMatch(/^prov_/);
  });
  it('no clip and no fallback is named prov_', () => {
    for (const g of GRIPS) {
      expect(clipNames(g).filter((n) => n.startsWith('prov_'))).toEqual([]);
      expect(Object.values(GEOMETRY_CLIP[g]).filter((n) => n.startsWith('prov_'))).toEqual([]);
    }
    expect(CLIP_DEFS.some((d) => d.name.startsWith('prov_'))).toBe(false);
  });
});

describe('signature clips: fix round 1 (quiver, robe flare)', () => {
  it('arrow_rain and piercing_arrow keep the quiver behind the hips (the lean is taken from the pelvis)', () => {
    const gr = boneGrains('ranger', 0, false).filter((g) => INFANTRY_BONES[g.bone].name === 'prop');
    const at = new THREE.Vector3(...INFANTRY_BONES.find((b) => b.name === 'prop')!.at);
    const quiv = gr.map((g) => new THREE.Vector3(...g.p).sub(at));
    for (const name of ['arrow_rain', 'piercing_arrow']) {
      const d = clipEntry('bow', name).duration;
      for (let t = 0; t <= d + 1e-9; t += 1 / 30) {
        const s = sampleClip('bow', name, t), hi = s.hips.q.clone().invert();
        // in the hips' frame (back = +Z): every quiver grain below the pelvis top stays 10 cm or more behind
        // the hips' axis (it stands 19 cm behind at rest; the pelvis and belt reach about 17 cm back)
        let front = Infinity;
        for (const v of quiv) {
          const l = v.clone().applyQuaternion(s.prop.q).add(s.prop.p).sub(s.hips.p).applyQuaternion(hi);
          if (l.y < 0.24) front = Math.min(front, l.z);
        }
        expect(front, `${name} t=${t.toFixed(3)}`).toBeGreaterThanOrEqual(0.1);
      }
    }
  });
  it('arrow_rain still leans back hard (chest pitched ≥ 0.6 rad back over the burst) with the spine bent ≤ 0.1 rad', () => {
    for (const t of [0.5, 0.55, 0.6]) {
      const s = sampleClip('bow', 'arrow_rain', t);
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(s.chest.q);
      expect(Math.atan2(up.z, up.y), `t=${t}`).toBeGreaterThanOrEqual(0.6);
    }
    // the side-on draw's spine has no pitch of its own, so the spine's pitch is the lean it takes
    expect(Math.abs((defOf('bow', 'arrow_rain').pose(0.55) as Pose).spine[0])).toBeLessThanOrEqual(0.11);
  });
  it('ice_field: the robe panels flare no more than ICE_FLARE (1.2 rad), and the hem rests on the ground', () => {
    expect(ICE_FLARE).toBeLessThanOrEqual(1.2);
    const ang = (q: THREE.Quaternion) => new THREE.Vector3(0, -1, 0).applyQuaternion(q).angleTo(new THREE.Vector3(0, -1, 0));
    for (let t = 0; t <= 1.65; t += 1 / 30) {
      const s = solvePose(defOf('staff', 'ice_field').pose(t) as Pose, 'staff');
      for (const b of ['skirtF', 'skirtB', 'skirtR', 'skirtL'] as const) expect(ang(s.q[b]), `${b} t=${t.toFixed(3)}`).toBeLessThanOrEqual(1.2 + 1e-6);
    }
    // at contact the frostbinder's robe hem is down on the ground, not standing out in the air
    const s = sampleClip('staff', 'ice_field', 0.65);
    const robe = boneGrains('frostbinder', 0, false).filter((g) => ['skirtF', 'skirtB', 'skirtR', 'skirtL'].includes(INFANTRY_BONES[g.bone].name));
    let low = Infinity;
    for (const g of robe) {
      const n = INFANTRY_BONES[g.bone].name as 'skirtF';
      low = Math.min(low, new THREE.Vector3(...g.p).sub(new THREE.Vector3(...INFANTRY_BONES[g.bone].at)).applyQuaternion(s[n].q).add(s[n].p).y);
    }
    expect(low).toBeLessThanOrEqual(0.06);
    expect(low).toBeGreaterThanOrEqual(-0.011);
  });
});
