import { MASTER } from './master';

/** whether the status named id is set in a snapshot's StatusBits (statuses: bit index -> id, from welcome) */
export function hasStatus(bits: number, statuses: readonly string[], id: string): boolean {
  const k = statuses.indexOf(id);
  return k >= 0 && (bits & (1 << k)) !== 0;
}

/** the status ids in the server's statusBits order (MASTER.statuses ids sorted, as server/game.go NewGame does) */
export const STATUS_ORDER: readonly string[] = MASTER.statuses.map((s) => s.id).sort();

export type Look = 'normal' | 'allyStealth' | 'enemyShimmer' | 'hidden';

/** How to draw another actor, and whether it gets a nameplate. */
export function lookFor(o: { team: number; stealth: boolean }, me: { team: number }): { look: Look; plate: boolean } {
  if (o.stealth) {
    // the server only sends a stealthed enemy when it is within reveal range
    return o.team === me.team ? { look: 'allyStealth', plate: true } : { look: 'enemyShimmer', plate: false };
  }
  return { look: 'normal', plate: true };
}

/** A 'status' notice hides an enemy rig at once when stealth turns on; a snapshot carrying it clears that. */
export function stealthNoticeHides(n: { status: string; on: boolean }, rigTeam: number, myTeam: number): boolean {
  return n.on && n.status === 'stealth' && rigTeam !== myTeam;
}
