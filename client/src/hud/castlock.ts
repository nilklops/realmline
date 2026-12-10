// The cast lock (spec "Slot states", no fake cooldowns): after a cast the body is locked for the skill's real
// startup + active + recovery, and the game refuses other casts meanwhile. The slot bar darkens every slot
// for that time and sweeps the cast slot over it. The time comes from our own action (predicted at the
// press, or noted when the server's cast arrived — scene.meAction, master timings); a server state in
// Startup..Recovery without a known action still locks, just without a sweep.
import { St } from '../protocol';

/** what the lock needs of an action (the scene's Action satisfies it); times in ms on the local clock */
export interface LockAction { skill: string; t0: number; startup: number; active: number; recovery: number }

/** locked: casts are refused now; skill: the skill being cast (its slot sweeps), if known; left: share of the lock still to run */
export interface CastLockView { locked: boolean; skill: string | null; left: number }

/** how long the cast slot flashes when the lock ends */
export const READY_FLASH_MS = 250;

const FREE: CastLockView = { locked: false, skill: null, left: 0 };

export function castLock(state: number, act: LockAction | null, now: number): CastLockView {
  if (act) {
    const total = act.startup + act.active + act.recovery;
    if (total > 0 && now >= act.t0 && now < act.t0 + total) return { locked: true, skill: act.skill, left: 1 - (now - act.t0) / total };
  }
  if (state === St.Startup || state === St.Active || state === St.Recovery) return { locked: true, skill: null, left: 0 };
  return { ...FREE };
}
