// The mining toggle (Task 39): press X once at a crystal node and the client
// keeps sending crouch, so the server's rule (crouch still within
// mining_range_m of a node) is met without holding C. It stops on X again,
// a move (WASD), jump, step, a cast press, an interrupting hit, leaving the
// range, the node running dry, death or a summon. Holding C still works on
// its own; the toggle only ORs crouch into the buttons while it is on.
import { Btn } from '../predict';

export const MINE_KEY = { code: 'KeyX', label: 'X' } as const;

/** the node a miner here would use (the nearest in range, as the server picks it): live, dry or none */
export type NodeHere = 'live' | 'dry' | null;

export interface MineCtx {
  alive: boolean;
  /** summoned: a summon never mines */
  summoned: boolean;
  onGround: boolean;
  node: NodeHere;
}

export type MineStop = 'key' | 'move' | 'jump' | 'step' | 'cast' | 'hit' | 'range' | 'dry' | 'dead' | 'summoned';
export type MineRefusal = 'none' | 'dry' | 'dead' | 'summoned' | 'air';

export const MINE_STOP_TEXT: Record<MineStop, string> = {
  key: '採掘をやめました',
  move: '移動したので採掘をやめました',
  jump: 'ジャンプしたので採掘をやめました',
  step: 'ステップしたので採掘をやめました',
  cast: '技を使ったので採掘をやめました',
  hit: '攻撃を受けて採掘が止まりました',
  range: '鉱脈から離れたので採掘をやめました',
  dry: '鉱脈が掘り尽くされました',
  dead: '戦闘不能になり採掘が止まりました',
  summoned: '召喚中は採掘できません',
};

/** stops the player did not ask for: worth a toast */
export const MINE_STOP_TOAST: ReadonlySet<MineStop> = new Set(['hit', 'range', 'dry', 'dead']);

export const MINE_REFUSE_TEXT: Record<MineRefusal, string> = {
  none: `近くに鉱脈がありません（鉱脈の近くで ${MINE_KEY.label}）`,
  dry: 'この鉱脈は掘り尽くされています',
  dead: '戦闘不能です',
  summoned: '召喚中は採掘できません',
  air: '着地してから採掘できます',
};

const MOVE = Btn.Fwd | Btn.Back | Btn.Left | Btn.Right;

export class MineToggle {
  on = false;

  /** why mining cannot start here, or null */
  static refusal(c: MineCtx): MineRefusal | null {
    if (!c.alive) return 'dead';
    if (c.summoned) return 'summoned';
    if (c.node === null) return 'none';
    if (c.node === 'dry') return 'dry';
    if (!c.onGround) return 'air';
    return null;
  }

  /** the toggle key: stops when on, else starts where the server would mine */
  press(c: MineCtx): { on: boolean; stop?: MineStop; refused?: MineRefusal } {
    if (this.on) {
      this.on = false;
      return { on: false, stop: 'key' };
    }
    const refused = MineToggle.refusal(c);
    if (refused) return { on: false, refused };
    this.on = true;
    return { on: true };
  }

  /**
   * One input tick, before the buttons go out: `own` are the player's own
   * buttons, `castPress` a new cast press this tick. Returns the stop cause
   * (once) or null.
   */
  tick(own: number, castPress: boolean, c: MineCtx): MineStop | null {
    if (!this.on) return null;
    const stop: MineStop | null = !c.alive
      ? 'dead'
      : c.summoned
        ? 'summoned'
        : own & MOVE
          ? 'move'
          : own & Btn.Jump
            ? 'jump'
            : own & (Btn.StepL | Btn.StepR)
              ? 'step'
              : castPress
                ? 'cast'
                : c.node === null
                  ? 'range'
                  : c.node === 'dry'
                    ? 'dry'
                    : null;
    if (stop) this.on = false;
    return stop;
  }

  /** an accepted direct hit on us (the server interrupts mining) */
  hit(): MineStop | null {
    if (!this.on) return null;
    this.on = false;
    return 'hit';
  }

  /** the buttons to send: crouch held while mining */
  buttons(own: number): number {
    return this.on ? own | Btn.Crouch : own;
  }
}
