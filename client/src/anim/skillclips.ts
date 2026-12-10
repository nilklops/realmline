// Skill -> clip (spec 6.7, 6.8): a skill plays its own row of SKILL_CLIP when that clip exists for the
// caster's grip, else the grip's clip for the skill's geometry.
import type { Geometry } from '../master';
import type { Grip } from './bones';
import { hasClip } from './library';

/** skill id -> clip name (every grip) or per-grip clip names; only rows whose clips exist */
export const SKILL_CLIP: Record<string, string | Partial<Record<Grip, string>>> = {
  // shield and sword, two-hand axe (Task 15)
  basic_melee: { shieldSword: 'slash_h', axe: 'axe_chop', daggers: 'daggers_cut_mid' },
  searing_edge: 'slash_h',
  repel: { shieldSword: 'shield_sweep', axe: 'axe_spin' },
  wind_cut: 'wind_blade',
  shock_line: 'ground_split',
  resolve: { shieldSword: 'blade_raise', axe: 'axe_raise' },
  guard_stance: 'shield_plant',
  axe_strike: 'axe_chop',
  whirlwind: 'axe_spin',
  war_fury: 'roar',
  // staff and bow (Task 16)
  basic_magic: 'staff_shoot', fire_bolt: 'staff_shoot', ice_bolt: 'staff_shoot',
  fire_lance: 'staff_charge', ice_spear: 'staff_charge', brittle_ice: 'staff_charge', static_bind: 'staff_charge',
  fire_ring: 'staff_plant', frost_wave: 'staff_plant',
  lightning_line: 'staff_thrust',
  lightning: 'staff_call', thunder_push: 'staff_call', fire_burst: 'staff_call', ice_hail: 'staff_call',
  focus: 'staff_gather',
  basic_bow: 'bow_shot', fire_arrow: 'bow_shot', poison_arrow: 'bow_shot', slow_arrow: 'bow_shot',
  longshot: 'bow_long', charged_arrow: 'bow_long',
  arrow_arc: 'bow_high',
  retreat_arrow: 'bow_back',
  // twin daggers (Task 17)
  armor_cut: 'daggers_cut_mid',
  leg_cut: 'daggers_cut_low',
  arm_cut: 'daggers_cut_high',
  blind_cloud: 'smoke_ball',
  poison_cloud: 'vial_throw',
  venom_dash: 'low_leap', power_cut: 'low_leap',
  // signature clips, named by their skill (Task 18: guardian and vanguard)
  shield_strike: 'shield_strike', shield_charge: 'shield_charge', quake: 'quake',
  heavy_cleave: 'heavy_cleave', triple_cleave: 'triple_cleave', leap_strike: 'leap_strike',
  // (Task 19: casters, ranger, infiltrator)
  inferno: 'inferno', ice_field: 'ice_field', storm: 'storm',
  arrow_rain: 'arrow_rain', piercing_arrow: 'piercing_arrow',
  hide: 'hide', ambush: 'ambush',
  // crafted skills (data/crafting.json, Task 8): an existing clip their grip plays for the geometry; the slow
  // binding shot charges like static_bind, the cage is called down like lightning
  flame_slash: 'axe_chop', flame_charge: 'leap_strike',
  frost_bash: 'slash_h', slowing_ring: 'shield_sweep',
  venom_blade: 'daggers_cut_mid', venom_mist: 'vial_throw',
  thunder_arrow: 'bow_shot', thunder_strike: 'bow_high',
  frostfire_bolt: 'staff_shoot', frostfire_cage: 'staff_call',
  thunderice_bolt: 'staff_shoot', thunder_bind: 'staff_charge',
  wind_blast: 'staff_thrust', gale_burst: 'staff_plant',
  // the healer (2026-12-09): the staff's clips; the heals are called down, the bursts round it planted
  basic_staff: 'staff_thrust', light_bolt: 'staff_shoot', mend: 'staff_call', spring: 'staff_call', aegis: 'staff_charge',
  purify: 'staff_plant', tailwind: 'staff_plant', light_ring: 'staff_plant',
  // its crafted censer staff (香炉の錫杖): both are called down on a point
  incense_mend: 'staff_call', ember_censer: 'staff_call',
};

/** the fallback clip per grip and geometry */
export const GEOMETRY_CLIP: Record<Grip, Record<Geometry, string>> = {
  shieldSword: {
    self: 'blade_raise', cone: 'slash_h', circle: 'shield_sweep', line: 'ground_split',
    projectile: 'wind_blade', ground: 'ground_split', arc: 'wind_blade', dash: 'shield_charge',
  },
  axe: {
    self: 'axe_raise', cone: 'axe_chop', circle: 'axe_spin', line: 'ground_split',
    projectile: 'wind_blade', ground: 'ground_split', arc: 'wind_blade', dash: 'leap_strike',
  },
  staff: {
    self: 'staff_gather', cone: 'staff_thrust', circle: 'staff_plant', line: 'staff_thrust',
    projectile: 'staff_shoot', ground: 'staff_call', arc: 'staff_call', dash: 'staff_thrust',
  },
  bow: {
    self: 'bow_shot', cone: 'bow_shot', circle: 'bow_shot', line: 'bow_long',
    projectile: 'bow_shot', ground: 'bow_high', arc: 'bow_high', dash: 'bow_back',
  },
  daggers: {
    self: 'hide', cone: 'daggers_cut_mid', circle: 'smoke_ball', line: 'daggers_cut_high',
    projectile: 'vial_throw', ground: 'vial_throw', arc: 'vial_throw', dash: 'low_leap',
  },
};

/** skills whose clips are named by their skill id */
export const SIGNATURE_SKILLS: readonly string[] = [
  'shield_strike', 'shield_charge', 'leap_strike', 'heavy_cleave', 'triple_cleave', 'quake',
  'inferno', 'ice_field', 'storm', 'piercing_arrow', 'arrow_rain', 'hide', 'ambush',
];

/** SKILL_CLIP row (per grip when an object) if hasClip(grip, name), else GEOMETRY_CLIP[grip][geometry] */
export function clipForSkill(skillId: string, geometry: Geometry, grip: Grip): string {
  const row = Object.hasOwn(SKILL_CLIP, skillId) ? SKILL_CLIP[skillId] : undefined;
  const name = typeof row === 'string' ? row : row?.[grip];
  return name !== undefined && hasClip(grip, name) ? name : GEOMETRY_CLIP[grip][geometry];
}
