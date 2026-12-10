// Crafted weapons for the client (data/crafting.json via vite.config.ts): the weapons, the cage, and the
// crafted skills (merged into MASTER.skills, each with requires_weapon). The server decides ownership (a
// battle room's ticket owns every weapon); these helpers only describe what an owned weapon unlocks.
import { type CageDef, MASTER, type SkillDef, type WeaponDef } from './master';

export const WEAPONS: readonly WeaponDef[] = MASTER.crafting.weapons;
export const CAGE: CageDef = MASTER.crafting.cage;

const weaponById = new Map(WEAPONS.map((w) => [w.id, w]));

/** the weapon that unlocks this skill (undefined for master skills) */
export const weaponOf = (skillId: string): WeaponDef | undefined => {
  const w = MASTER.skills.find((s) => s.id === skillId)?.requires_weapon;
  return w ? weaponById.get(w) : undefined;
};

/** the style's crafted skills, in crafting.json order */
export const craftedSkills = (style: string): SkillDef[] =>
  MASTER.skills.filter((s) => !!s.requires_weapon && s.style_ids.includes(style));

/** the skill ids these owned weapons unlock (unknown weapon ids unlock nothing) */
export function ownedSkills(weapons: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const id of weapons) for (const s of weaponById.get(id)?.skills ?? []) out.add(s);
  return out;
}

export const weaponName = (id: string): string => weaponById.get(id)?.name ?? id;
