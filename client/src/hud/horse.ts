// M14: the own horse in the HUD — a third gauge under HP and Pw (馬: the horse's HP) and a state tag:
// 騎乗中 (riding), 呼び出し 1.2s (the mount cast, with the gauge showing its progress), 休養 32s (fallen:
// the cooldown before it can be called again), 戦闘中 (the combat lock). Pure text/shares here (tests);
// CombatHud owns the elements.
import { HorseCasting, HorseDown } from '../protocol';

export interface HorseView {
  hp: number;
  maxHp: number;
  /** HorseCasting | HorseDown */
  flags: number;
  /** seconds left of the cast or the cooldown */
  wait: number;
  mounted: boolean;
  /** the gear's mount cast (ms) */
  castMs: number;
  /** ms left of the combat lock (0: none) */
  combatMs: number;
}

export interface HorseShown {
  /** gauge share 0..1 */
  share: number;
  /** the number in the track */
  num: string;
  /** the tag after the gauge ('' = none) */
  tag: string;
  /** css state: 'ride' | 'cast' | 'down' | 'lock' | '' */
  cls: string;
}

export function horseShown(v: HorseView): HorseShown {
  const hp = Math.max(0, Math.min(1, v.hp / Math.max(1, v.maxHp)));
  if (v.flags & HorseCasting) {
    const left = Math.max(0, v.wait);
    return { share: Math.max(0, Math.min(1, 1 - (left * 1000) / Math.max(1, v.castMs))), num: `${left.toFixed(1)}s`, tag: '呼び出し中', cls: 'cast' };
  }
  if (v.flags & HorseDown) return { share: hp, num: `${Math.ceil(v.wait)}s`, tag: '休養中', cls: 'down' };
  const num = `${v.hp} / ${v.maxHp}`;
  if (v.mounted) return { share: hp, num, tag: '騎乗中', cls: 'ride' };
  if (v.combatMs > 0) return { share: hp, num, tag: `戦闘中 ${Math.ceil(v.combatMs / 1000)}s`, cls: 'lock' };
  return { share: hp, num, tag: '', cls: '' };
}

/** the toast of a refused call (the horse message's fail why) */
export const HORSE_FAIL_TEXT: Record<string, string> = {
  combat: '戦闘中は馬を呼べません',
  down: '馬は休養中です',
  air: '空中では馬を呼べません',
  busy: '今は馬を呼べません',
  summoned: '召喚中は馬に乗れません',
  dead: '戦闘不能です',
  building: '建築中は馬を呼べません（R は回転。B で建築をやめてから）',
};

/** short reasons for the 馬 action button */
export const HORSE_FAIL_SHORT = { building: '建築中' } as const;
