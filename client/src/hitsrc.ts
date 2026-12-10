// Where a blow came from and when the target shows it (spec 6.10): a hit reaction leans away from
// its source. A shot, arc or ground skill hits where its projectile ended (the projEnd message just
// before the hit), not where the caster stands; a melee hit comes from the attacker's drawn body.
import type { V3 } from './camera';
import type { HitCue } from './anim/motion';
import type { SkillDef } from './master';

/** how many recent projEnds are kept */
const KEEP = 32;
/** a projEnd belongs to a hit on the same target within this distance (m) and time (ms) */
const NEAR_M = 1.5;
const NEAR_MS = 200;

/** the last few projEnd positions per target, to give a projectile hit its direction */
export class ProjEndLog {
  private readonly ends: { dst: number; pos: V3; now: number }[] = [];

  add(dst: number, pos: V3, now: number): void {
    this.ends.push({ dst, pos: [pos[0], pos[1], pos[2]], now });
    if (this.ends.length > KEEP) this.ends.shift();
  }

  /** the newest projEnd for dst within 1.5 m of `at` and 200 ms of now, or null */
  near(dst: number, at: V3, now: number): V3 | null {
    for (let i = this.ends.length - 1; i >= 0; i--) {
      const e = this.ends[i];
      if (e.dst !== dst) continue;
      const age = now - e.now;
      if (age < 0 || age > NEAR_MS) continue;
      if (Math.hypot(e.pos[0] - at[0], e.pos[1] - at[1], e.pos[2] - at[2]) > NEAR_M) continue;
      return e.pos;
    }
    return null;
  }
}

/** where the blow came from: a projectile/arc/ground skill prefers its projEnd position, else the source's drawn position */
export function hitSourcePos(sk: SkillDef | undefined, src: V3 | null, projEnd: V3 | null): V3 | null {
  const g = sk?.geometry;
  if (projEnd && (g === 'projectile' || g === 'arc' || g === 'ground')) return projEnd;
  return src;
}

/** self (dst is me): due = now (performance.now); remote: due = serverNow (drawT runs interp_delay_ms behind) */
export function hitCueFor(isSelf: boolean, now: number, serverNow: number, from: V3, tier: 0 | 1 | 2): HitCue {
  return { fromX: from[0], fromZ: from[2], due: isSelf ? now : serverNow, tier };
}
