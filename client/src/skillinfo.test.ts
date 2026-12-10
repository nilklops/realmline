import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MASTER, skill, summonSkillDef } from './master';
import { SKILL_TEXT, areaText, secText, skillDesc, skillFacts, statusFact, statusHint } from './skillinfo';

/** every skill a player can equip or ride with: master + crafted skills (not the PvE enemies'), and summon skills */
const raw = JSON.parse(readFileSync(new URL('../../data/master.json', import.meta.url), 'utf8'));
const craft = JSON.parse(readFileSync(new URL('../../data/crafting.json', import.meta.url), 'utf8'));
const playerSkills: { id: string; enabled: boolean }[] = [...raw.skills, ...craft.skills];

describe('skill texts (data/skilltext.json)', () => {
  it('every enabled skill and summon skill has a one-line description', () => {
    const missing = [
      ...playerSkills.filter((s) => s.enabled && !skillDesc(s.id)).map((s) => s.id),
      ...MASTER.summon_skills.filter((s) => s.enabled && !skillDesc(s.id)).map((s) => s.id),
    ];
    expect(missing).toEqual([]);
  });

  it('describes only skills that exist (no stale ids) and keeps each line short', () => {
    const ids = new Set(playerSkills.map((s) => s.id));
    const sids = new Set(MASTER.summon_skills.map((s) => s.id));
    for (const id of Object.keys(SKILL_TEXT.skills)) expect(ids.has(id), id).toBe(true);
    for (const id of Object.keys(SKILL_TEXT.summon_skills)) expect(sids.has(id), id).toBe(true);
    for (const t of [...Object.values(SKILL_TEXT.skills), ...Object.values(SKILL_TEXT.summon_skills)]) {
      expect(t.length, t).toBeLessThanOrEqual(30);
      expect(t, t).not.toMatch(/\d/); // numbers come from the data, never the text
    }
  });

  it('explains every status in plain words (short, no numbers, no stale ids)', () => {
    for (const s of MASTER.statuses) expect(statusHint(s.id), s.id).not.toBe('');
    const ids = new Set(MASTER.statuses.map((s) => s.id));
    for (const [id, t] of Object.entries(SKILL_TEXT.statuses)) {
      expect(ids.has(id), id).toBe(true);
      expect(t.length, t).toBeLessThanOrEqual(30);
      expect(t, t).not.toMatch(/\d/);
    }
  });
});

describe('skillFacts: numbers from the data', () => {
  it('a projectile with a status: Pw, power, range and the status duration', () => {
    const f = skillFacts(skill('ice_spear')!);
    expect(f.pw).toBe(String(raw.skills.find((s: { id: string }) => s.id === 'ice_spear').pw_cost));
    expect(f.power).toBe('135');
    expect(f.area).toBe('まっすぐ飛ぶ 24m先まで');
    const chill = raw.statuses.find((s: { id: string }) => s.id === 'chill');
    expect(f.statuses).toEqual([{ id: 'chill', label: '冷え', text: `3つで縛り・${secText(chill.duration_ms)}`, hint: statusHint('chill') }]);
    expect(f.needs).toBe(''); // the cast_ready gate is gone
    expect(skillFacts(skill('ambush')!).needs).toBe(''); // 急襲 needs no stealth since the 2026-12-08 kits
    expect(skillFacts({ ...skill('ambush')!, required_effect: 'stealth' }).needs).toBe('「影」中だけ使える（「影」で付く）');
  });

  it('a barrage shows its fall after the wind-up', () => {
    const f = skillFacts(skill('fire_burst')!);
    expect(f.startup).toBe(`出るまで ${secText(skill('fire_burst')!.startup_ms)}・落ちるまで さらに 1.6秒`);
    expect(f.area).toBe('狙った地点（45m先まで）の半径 6.6m');
    expect(skillFacts(skill('storm')!).power).toBe(`${skill('storm')!.power}×3回`);
    const ar = skillFacts(skill('arrow_rain')!); // the ranger's 一斉射 (kits round 4)
    expect(ar.startup).toBe(`出るまで ${secText(skill('arrow_rain')!.startup_ms)}・落ちるまで さらに 1.4秒`);
    expect(ar.area).toBe('狙った地点（50m先まで）の半径 6.6m');
    expect(skillFacts(skill('longshot')!).statuses.map((s) => s.id)).toEqual(['mark']);
    expect(skillFacts(skill('slow_arrow')!).statuses.map((s) => s.id)).toEqual(['snare']);
  });

  it('multi-hit power, slow strength, damage over time and the hit-scaled melee cone', () => {
    expect(skillFacts(skill('triple_cleave')!).power).toBe('90×3回');
    expect(statusFact('slow', 0.25).text).toBe('25%遅く・10秒');
    expect(statusFact('burn', 30).text).toBe('9秒・3秒ごとに 30');
    expect(statusFact('poison', 0).text).toBe('12秒・3秒ごとに 20'); // tuning status_default_magnitude
    expect(statusFact('mark', 0).text).toBe('受けるダメージ +20%・8秒');
    expect(statusFact('rally', 0.1).text).toBe('与えるダメージ +10%・20秒');
    expect(statusFact('chill', 0).text).toBe('3つで縛り・6秒');
    expect(statusFact('static', 0).text).toBe('近くの2人へ 50%・6秒');
    // basic_melee: master 3 m / 75°; tuning hit_scale melee ×1.2 / +15° (the shape the server hits)
    expect(areaText(skill('basic_melee')!)).toBe('前方 3.6m・扇 90°');
    expect(skillFacts(skill('shield_strike')!).power).toBe('なし');
  });

  it('summon skills: target columns and the standout note', () => {
    const f = skillFacts(summonSkillDef('cannon', 'war_5')!);
    expect(f.targets).toBe('兵 6%・建物 100%・召喚獣 10%');
    expect(f.note).toBe('建物によく効き、兵にはほとんど効かない');
    expect(skillFacts(summonSkillDef('lance_jab', 'war_5')!).note).toBe('召喚獣によく効き、兵にはほとんど効かない');
    const aura = skillFacts(summonSkillDef('dark_aura', 'war_5')!);
    expect(aura.pw).toMatch(/^10（使う間 .+ごとに 9）$/);
    expect(aura.statuses[0].id).toBe('slow');
  });

  it('the crafted cage: its pillars, time and the status it leaves', () => {
    const f = skillFacts(skill('frostfire_cage')!);
    expect(f.statuses.map((s) => s.id)).toEqual(['cage', 'slow']);
    expect(f.statuses[0].text).toBe(`柱 ${MASTER.crafting.cage.pillars}本・${secText(MASTER.crafting.cage.duration_ms)}`);
  });
});
