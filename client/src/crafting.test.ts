import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CAGE, WEAPONS, craftedSkills, ownedSkills, weaponName, weaponOf } from './crafting';
import { MASTER, skill } from './master';

const craftingBytes = readFileSync(new URL('../../data/crafting.json', import.meta.url));
const masterJson = JSON.parse(readFileSync(new URL('../../data/master.json', import.meta.url), 'utf8'));

describe('crafting data in the bundle', () => {
  it('the data version is master meta.version + the crafting.json hash (as data.Load)', () => {
    const hash = createHash('sha256').update(craftingBytes).digest('hex').slice(0, 8);
    expect(__DATA_VERSION__).toBe(`${masterJson.meta.version}+${hash}`);
    expect(MASTER.version).toBe(__DATA_VERSION__);
  });
  it('crafted skills are merged into MASTER.skills with their weapon', () => {
    expect(MASTER.skills.length).toBe(77); // master.json's 61 and crafting.json's 16
    expect(skill('frostfire_cage')).toMatchObject({ spawn: 'cage', requires_weapon: 'frostfire_staff', geometry: 'ground', power: 0 });
    expect(skill('basic_melee')!.requires_weapon).toBeUndefined();
    // the bundle carries no provenance notes
    expect(Object.keys(skill('flame_slash')!)).not.toContain('provenance');
  });
  it('lists the weapons and the cage', () => {
    expect(WEAPONS).toHaveLength(8);
    expect(WEAPONS[7]).toMatchObject({ id: 'censer_staff', style: 'mender', look: 'w_mender_censer' });
    expect(WEAPONS[0]).toMatchObject({ id: 'flame_axe', style: 'vanguard', look: 'w_vanguard_flame' });
    expect(CAGE).toMatchObject({ pillars: 8, ring_radius_m: 3, pillar_height_m: 3, duration_ms: 4000 });
  });
  it('craftedSkills lists a style\'s crafted skills in file order', () => {
    expect(craftedSkills('pyromancer').map((s) => s.id)).toEqual(['frostfire_bolt', 'frostfire_cage']);
    expect(craftedSkills('vanguard').map((s) => s.id)).toEqual(['flame_slash', 'flame_charge']);
    expect(craftedSkills('mender').map((s) => s.id)).toEqual(['incense_mend', 'ember_censer']);
    expect(craftedSkills('greatblade')).toEqual([]);
  });
  it('weaponOf / ownedSkills / names', () => {
    expect(weaponOf('flame_slash')?.id).toBe('flame_axe');
    expect(weaponOf('basic_melee')).toBeUndefined();
    expect(ownedSkills(['storm_staff'])).toEqual(new Set(['wind_blast', 'gale_burst']));
    expect(ownedSkills(['storm_staff', 'no_such_weapon'])).toEqual(new Set(['wind_blast', 'gale_burst']));
    expect(ownedSkills([])).toEqual(new Set());
    expect(weaponName('frost_shield')).toBe('氷の大盾');
    expect(weaponName('nope')).toBe('nope');
  });
});
