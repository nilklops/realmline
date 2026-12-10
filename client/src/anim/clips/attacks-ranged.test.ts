import { STOW_CLIPS } from '../pickaxe';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { MASTER } from '../../master';
import { clipEntry, clipNames } from '../library';
import { clipForSkill, SIGNATURE_SKILLS } from '../skillclips';
import { gripOf } from '../bones';
import { sampleClip } from '../testkit';

const nockAt = (name: string, t: number) => {
  const tr = clipEntry('bow', name).clip.tracks.find((k) => k.name === 'arrowNock.scale');
  if (!tr) return 1;
  // createInterpolant is public at runtime but missing from the three typings
  const v = (tr as unknown as { createInterpolant(): THREE.Interpolant }).createInterpolant().evaluate(t) as Float32Array;
  return v[0];
};

describe('staff and bow base clips', () => {
  it.each(['pyromancer', 'frostbinder', 'stormcaller', 'ranger'])('every non-signature %s skill has a real clip', (style) => {
    for (const s of MASTER.skills.filter((k) => k.style_ids.includes(style) && !SIGNATURE_SKILLS.includes(k.id)))
      expect(clipForSkill(s.id, s.geometry, gripOf(style)), s.id).not.toMatch(/^prov_/);
  });
  it('every bow clip hides the nocked arrow on release and shows it on the last frame', () => {
    // the gathering clips (mining too) stow the bow and its arrow (bone scale 0) instead: they never loose one
    for (const name of clipNames('bow').filter((n) => clipEntry('bow', n).markers?.contact.length && !STOW_CLIPS.has(n))) {
      const e = clipEntry('bow', name);
      expect(nockAt(name, e.markers!.contact[0]), `${name} release`).toBe(0);
      expect(nockAt(name, e.duration), `${name} end`).toBe(1);
    }
  });
  it('the nock track is discrete and only on bow clips', () => {
    const tr = clipEntry('bow', 'bow_shot').clip.tracks.find((k) => k.name === 'arrowNock.scale')!;
    expect(tr.getInterpolation()).toBe(THREE.InterpolateDiscrete);
    for (const n of clipNames('staff')) expect(clipEntry('staff', n).clip.tracks.some((k) => k.name === 'arrowNock.scale')).toBe(false);
  });
  // fix round 1: bowAimed re-solved full, loose and follow separately and bow_high's bow spun ~90° through
  // the release (two grip/elbow optima blended). The loose and follow keys now hold the full key's bow.
  const bowAt = (name: string, t: number) => sampleClip('bow', name, t).weaponL.q;
  it.each(['bow_shot', 'bow_long', 'bow_high', 'bow_back'])('%s holds one bow angle from full draw through the follow', (name) => {
    const e = clipEntry('bow', name), full = bowAt(name, e.markers!.windEnd);
    let worst = 0;
    for (let t = e.markers!.windEnd; t <= e.markers!.followEnd + 1e-9; t += 1 / 120) {
      const q = bowAt(name, t), axis = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
      worst = Math.max(worst, q.angleTo(full));
      // never laid down across the face: the bow's axis stays well above horizontal
      expect(Math.abs(axis.y), `${name} axis at ${t.toFixed(3)}`).toBeGreaterThan(0.6);
    }
    expect(worst, `${name} bow turn over [windEnd, followEnd]`).toBeLessThan(0.12);
  });
  it('bow_high shoots high: the arrow rises > 25° at full draw, and the bow never turns > 0.5 rad in a 60 fps frame', () => {
    const e = clipEntry('bow', 'bow_high');
    const arrow = new THREE.Vector3(0, -0.5, -Math.sqrt(0.75)).applyQuaternion(sampleClip('bow', 'bow_high', e.markers!.windEnd).arrowNock.q);
    expect(Math.asin(arrow.y)).toBeGreaterThan((25 * Math.PI) / 180);
    // (from frame 3: the first frames carry the READY -> nocking turn of every bow clip, under the 60 ms fade-in)
    for (let i = 3; i < Math.round(e.duration * 60); i++)
      expect(bowAt('bow_high', i / 60).angleTo(bowAt('bow_high', (i + 1) / 60)), `frame ${i}`).toBeLessThan(0.5);
  });
});
