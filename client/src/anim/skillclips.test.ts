import { describe, expect, it } from 'vitest';
import { MASTER, type SkillDef } from '../master';
import { gripOf, GRIPS, type Grip } from './bones';
import { clipEntry, hasClip, clipNames } from './library';
import { effectiveActive, mapSkillTime } from './timing';
import { clipForSkill, GEOMETRY_CLIP, SIGNATURE_SKILLS, SKILL_CLIP } from './skillclips';

const infantry = MASTER.skills.filter((s) => s.style_ids.length > 0);
const cases: [SkillDef, Grip][] = infantry.flatMap((s) => [...new Set(s.style_ids.map(gripOf))].map((g) => [s, g] as [SkillDef, Grip]));
const isProv = (n: string) => n.startsWith('prov_');
/** T14a: the resolved clip is this skill's own (by id or by its SKILL_CLIP row) */
const ownClip = (id: string, g: Grip, name: string): boolean => {
  const row = SKILL_CLIP[id];
  return name === id || (typeof row === 'string' ? row === name : row?.[g] === name);
};
/** T14b: trails belong to weapon swings only */
const SWING_GRIPS: readonly Grip[] = ['shieldSword', 'axe', 'daggers'];
const NO_TRAIL = ['smoke_ball', 'quake', 'shield_charge'];

describe('skill → clip', () => {
  it('has 77 infantry skills (16 crafted, 8 of the healer), all in SKILL_CLIP or falling back', () => {
    expect(infantry.length).toBe(77);
    for (const [s, g] of cases) expect(hasClip(g, clipForSkill(s.id, s.geometry, g))).toBe(true);
  });
  it('every crafted skill has its own row: an existing clip that its grip plays for that geometry (Task 8)', () => {
    const master = infantry.filter((s) => !s.requires_weapon);
    for (const s of infantry.filter((s) => s.requires_weapon)) {
      expect(Object.hasOwn(SKILL_CLIP, s.id), s.id).toBe(true);
      for (const g of new Set(s.style_ids.map(gripOf))) {
        const row = SKILL_CLIP[s.id], name = typeof row === 'string' ? row : row[g];
        expect(name && hasClip(g, name), `${s.id} ${g}`).toBe(true);
        const ofGeometry = new Set([GEOMETRY_CLIP[g][s.geometry],
          ...master.filter((m) => m.geometry === s.geometry && m.style_ids.some((st) => gripOf(st) === g)).map((m) => clipForSkill(m.id, m.geometry, g))]);
        expect(ofGeometry.has(name!), `${s.id} ${g}: ${name} not a ${s.geometry} clip`).toBe(true);
      }
    }
  });
  it('every GEOMETRY_CLIP entry exists', () => {
    for (const g of GRIPS) for (const n of Object.values(GEOMETRY_CLIP[g])) expect(hasClip(g, n), `${g}:${n}`).toBe(true);
  });
  it('an unknown skill id falls back by geometry', () => {
    expect(clipForSkill('no_such_skill', 'cone', 'axe')).toBe(GEOMETRY_CLIP.axe.cone);
  });
  it('a row for another grip falls back by geometry', () => {
    // basic_melee has no staff row
    expect(clipForSkill('basic_melee', 'cone', 'staff')).toBe(GEOMETRY_CLIP.staff.cone);
  });
  it('lists the 13 signature skills', () => {
    expect([...SIGNATURE_SKILLS].sort()).toEqual(['ambush', 'arrow_rain', 'heavy_cleave', 'hide', 'ice_field', 'inferno', 'leap_strike',
      'piercing_arrow', 'quake', 'shield_charge', 'shield_strike', 'storm', 'triple_cleave']);
  });
});

describe('skill timing (every infantry skill × grip)', () => {
  it.each(cases.map(([s, g]) => [s.id, g, s] as const))('%s on %s', (_id, g, s) => {
    const name = clipForSkill(s.id, s.geometry, g);
    const c = clipEntry(g, name);
    expect(c.markers, `${g}:${name} markers`).toBeDefined();
    const m = c.markers!;
    const S = s.startup_ms, n = s.hit_count, iv = s.hit_interval_ms;
    const Aeff = effectiveActive(s.active_ms, n, iv), R = s.recovery_ms, T = S + Aeff + R;
    const clip = { duration: c.duration, markers: m };
    if (!isProv(name) && (n === 1 || ownClip(s.id, g, name))) expect(m.contact.length).toBe(s.geometry === 'self' ? 0 : n);
    for (let i = 0; i < m.contact.length && i < n; i++) {
      const e = S + i * iv;
      expect(e).toBeGreaterThanOrEqual(S);
      expect(e).toBeLessThanOrEqual(S + Aeff);
      expect(mapSkillTime(e, S, Aeff, R, n, iv, clip)).toBeCloseTo(m.contact[i], 9);
    }
    expect(mapSkillTime(T, S, Aeff, R, n, iv, clip)).toBe(c.duration);
    expect(mapSkillTime(T + 500, S, Aeff, R, n, iv, clip)).toBe(c.duration);
  });
});

describe('markers of every attack clip', () => {
  it('are ordered, and weapon swings carry a trail window around the first contact', () => {
    const melee = new Set(infantry.filter((s) => ['cone', 'circle', 'dash'].includes(s.geometry)).flatMap((s) =>
      [...new Set(s.style_ids.map(gripOf))].map((g) => `${g}:${clipForSkill(s.id, s.geometry, g)}`)));
    for (const g of GRIPS) for (const name of clipNames(g)) {
      const m = clipEntry(g, name).markers;
      if (!m || isProv(name)) continue;
      const d = clipEntry(g, name).duration;
      expect(m.windEnd).toBeGreaterThanOrEqual(0);
      expect(m.contact.every((c, i) => c >= m.windEnd && (i === 0 || c > m.contact[i - 1]))).toBe(true);
      expect(m.followEnd).toBeGreaterThanOrEqual(m.contact.at(-1) ?? m.windEnd);
      expect(d).toBeGreaterThanOrEqual(m.followEnd);
      if (m.impact !== undefined) expect(m.impact).toBeLessThanOrEqual(d);
      if (melee.has(`${g}:${name}`) && m.contact.length && SWING_GRIPS.includes(g) && !NO_TRAIL.includes(name)) {
        expect(m.trail, `${g}:${name} trail`).toBeDefined();
        expect(m.trail![0]).toBeLessThanOrEqual(m.impact ?? m.contact[0]);
        expect(m.trail![1]).toBeGreaterThanOrEqual(m.impact ?? m.contact[0]);
      }
    }
  });
});
