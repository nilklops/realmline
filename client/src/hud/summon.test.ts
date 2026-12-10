import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BuildingJSON } from '../protocol';
import { SUMMON_ERROR_TEXT, type SummonView, formChange, summonAllows, summonOptions } from './summon';

const jp = /[ぁ-んァ-ヶ一-龠]/;

const base: SummonView = {
  phase: 'active', alive: true, summoned: false, stealth: false, busy: false,
  team: 0, mode: 'war_5', held: 20, feet: [40, 10, 40], base: [40, 40], buildings: [], teamSummons: [],
};
const bld = (type: string, x: number, z: number, done = true, team = 0): BuildingJSON => ({
  id: 1, type, team, hp: 100, maxHp: 100, x, y: 10, z, rot: 0, done, doneAtMs: 0, owner: 1,
});
const why = (v: SummonView) => Object.fromEntries(summonOptions(v).map((o) => [o.id, o.why]));

describe('summonOptions', () => {
  it('lists the three summons in order with the war_5 costs', () => {
    const o = summonOptions(base);
    expect(o.map((x) => x.id)).toEqual(['cavalier', 'siege_beast', 'war_spirit']);
    expect(o.map((x) => x.cost)).toEqual([17, 20, 33]);
    expect(o.every((x) => jp.test(x.name))).toBe(true);
  });

  it('refuses everything before the war (phase)', () => {
    expect(why({ ...base, phase: 'preparation' })).toEqual({ cavalier: 'phase', siege_beast: 'phase', war_spirit: 'phase' });
  });

  it('in the base with 20 crystals and no buildings: cavalier yes, the others need their facility', () => {
    const o = summonOptions(base);
    expect(o[0]).toMatchObject({ id: 'cavalier', why: null, cost: 17, capLeft: 1 });
    expect(why(base)).toEqual({ cavalier: null, siege_beast: 'facility', war_spirit: 'facility' });
  });

  it('measures the siege foundry from its box: 4.9 m funds, 5.1 m place; a site is no facility', () => {
    // foundry 5×5 centred at (100, 100): its +x edge is x = 102.5
    const v = { ...base, held: 19, buildings: [bld('siege_foundry', 100, 100)] };
    expect(why({ ...v, feet: [102.5 + 4.9, 10, 100] }).siege_beast).toBe('funds');
    expect(why({ ...v, feet: [102.5 + 5.1, 10, 100] }).siege_beast).toBe('place');
    expect(why({ ...v, feet: [102.5 + 4.9, 10, 100], buildings: [bld('siege_foundry', 100, 100, false)] }).siege_beast).toBe('facility');
    // an enemy foundry is not ours
    expect(why({ ...v, feet: [102.5 + 4.9, 10, 100], buildings: [bld('siege_foundry', 100, 100, true, 1)] }).siege_beast).toBe('facility');
    // the cavalier is summoned at the base only
    expect(why({ ...v, feet: [102.5 + 4.9, 10, 100] }).cavalier).toBe('place');
  });

  it('a summoned ally fills the team cap (1 in war_5): every type is cap, nothing left', () => {
    const v = { ...base, buildings: [bld('siege_foundry', 44, 40), bld('spirit_gate', 36, 40)], held: 40, teamSummons: ['cavalier'] };
    expect(why({ ...v, teamSummons: [] })).toEqual({ cavalier: null, siege_beast: null, war_spirit: null });
    expect(why(v)).toEqual({ cavalier: 'cap', siege_beast: 'cap', war_spirit: 'cap' });
    expect(summonOptions(v).map((o) => o.capLeft)).toEqual([0, 0, 0]);
  });

  it('while summoned every type answers summoned (before place, cap and funds)', () => {
    expect(why({ ...base, summoned: true, held: 0, feet: [0, 0, 0], teamSummons: ['cavalier'] })).toEqual({ cavalier: 'summoned', siege_beast: 'summoned', war_spirit: 'summoned' });
  });

  it('follows the server order: dead, then stealth, then busy', () => {
    expect(why({ ...base, alive: false, stealth: true }).cavalier).toBe('dead');
    expect(why({ ...base, stealth: true, busy: true }).cavalier).toBe('stealth');
    expect(why({ ...base, busy: true, held: 0 }).cavalier).toBe('busy');
  });
});

describe('SUMMON_ERROR_TEXT', () => {
  it('has Japanese text for every summon code the server sends', () => {
    const src = readFileSync(new URL('../../../server/warglue.go', import.meta.url), 'utf8');
    const codes = [...src.matchAll(/\{err(?:Sum\w+|Summoned|NotSummoned), "(\w+)"\}/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThanOrEqual(11);
    for (const c of codes) expect(SUMMON_ERROR_TEXT[c], c).toMatch(jp);
  });
});

describe('summonAllows (B/Z/V while summoned)', () => {
  it('on foot everything is allowed', () => {
    expect(summonAllows(undefined, 'build')).toBe(true);
    expect(summonAllows(undefined, 'trade')).toBe(true);
  });

  it('the cavalier keeps build and trade; the siege beast and war spirit lose both (master can_build / can_trade)', () => {
    expect(summonAllows('cavalier', 'build')).toBe(true);
    expect(summonAllows('cavalier', 'trade')).toBe(true);
    for (const id of ['siege_beast', 'war_spirit']) {
      expect(summonAllows(id, 'build'), id).toBe(false);
      expect(summonAllows(id, 'trade'), id).toBe(false);
    }
  });
});

describe('formChange', () => {
  it('summoning: flash, banner, and the item regens end (server StopRegens)', () => {
    expect(formChange('cavalier', false)).toEqual({ flash: 'summon', banner: true, clearRegens: true });
  });

  it('unsummoning alive: the back flash and banner', () => {
    expect(formChange(undefined, false)).toEqual({ flash: 'back', banner: true, clearRegens: false });
  });

  it('dying while summoned: back on foot without the banner or the light column on the body', () => {
    expect(formChange(undefined, true)).toEqual({ flash: null, banner: false, clearRegens: true });
  });
});
