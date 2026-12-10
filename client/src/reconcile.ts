// Client-side prediction with server reconciliation for the player's own body.
//
// Every client tick makes one input record (Seq from 1), steps the predicted
// body with exactly the server's sim.Step (Wasm) and keeps the record until a
// snapshot acknowledges it. A snapshot carries ackSeq and the body right
// after that record (Task 7): the client drops records ≤ ackSeq, restarts
// from the snapshot body and replays the rest with the snapshot's Mods. The
// server may also have dropped records it acknowledged without applying;
// that is handled the same way.
//
// While the server says the player is Dead, a record is stepped with no
// buttons, the body's own yaw and Mods{Rooted, NoStep} (Task 7 protocol).
import { type Mods, Predictor, S, type SimApi } from './predict';

export interface InputRec {
  seq: number;
  buttons: number;
  yaw: number;
  pitch: number;
  slot: number;
  gx: number;
  gz: number;
}

interface Pending extends InputRec {
  /** a local cast was started by this or an earlier record: the server will refuse new steps */
  noStep: boolean;
}

const DEAD_MODS: Mods = { speedMul: 0, rooted: true, noStep: true };

export class Reconciler {
  readonly pred: Predictor;
  readonly pending: Pending[] = [];
  nextSeq = 1;
  lastAck = 0;
  lastTick = -1;
  mods: Mods = { speedMul: 1, rooted: false, noStep: false };
  dead = false;
  /** true once a snapshot has given the starting body */
  ready = false;
  /**
   * Open world (spec §16.1): the sim lacks a page or a box the body may touch, so nothing is predicted — inputs
   * are still recorded and sent, and the body is the last snapshot's (followed) until this is false again; the next
   * snapshot then replays the unacknowledged inputs as usual.
   */
  follow = false;

  /** api: the Wasm sim; maxPending: the replay buffer cap (tuning input_pending_max) */
  constructor(api: SimApi, readonly maxPending = 64) {
    this.pred = new Predictor(api);
  }

  /** Makes the next record, predicts it and returns it (to be sent). */
  push(buttons: number, yaw: number, pitch: number, slot: number, gx: number, gz: number, noStep = false): InputRec {
    const r: Pending = { seq: this.nextSeq++, buttons, yaw, pitch, slot, gx, gz, noStep };
    this.pending.push(r);
    // the server keeps no more than this either; older records can never be acknowledged usefully
    if (this.pending.length > this.maxPending) this.pending.splice(0, this.pending.length - this.maxPending);
    if (this.ready) this.apply(r);
    return r;
  }

  private apply(r: Pending): void {
    if (this.follow) return;
    if (this.dead) {
      this.pred.step(0, this.pred.state[S.Yaw], 0, DEAD_MODS);
      return;
    }
    const m = r.noStep && !this.mods.noStep ? { ...this.mods, noStep: true } : this.mods;
    this.pred.step(r.buttons, r.yaw, r.pitch, m);
  }

  /**
   * Applies a snapshot of the own body. Returns false (and changes nothing)
   * for a snapshot older than one already applied.
   */
  onSnapshot(tick: number, ackSeq: number, body: ArrayLike<number>, mods: Mods, dead: boolean): boolean {
    if (tick <= this.lastTick || ackSeq < this.lastAck) return false;
    this.lastTick = tick;
    this.lastAck = ackSeq;
    this.mods = mods;
    this.dead = dead;
    let k = 0;
    while (k < this.pending.length && this.pending[k].seq <= ackSeq) k++;
    this.pending.splice(0, k);
    this.pred.state.set(body);
    this.ready = true;
    for (const r of this.pending) this.apply(r);
    return true;
  }

  /** The last n records, oldest first (for the redundant datagram). */
  latest(n: number): InputRec[] {
    return this.pending.slice(Math.max(0, this.pending.length - n));
  }
}

/**
 * The fixed-rate input clock: adds a frame's dtMs to the accumulator and
 * returns how many client ticks to run. Long frames are not clamped (no input
 * time is lost) but at most maxCatchup ticks run at once (the server's
 * input_catchup_max); time beyond that is dropped, keeping the remainder.
 */
export function advanceTicks(acc: number, dtMs: number, tickMs: number, maxCatchup: number): { ticks: number; acc: number } {
  acc += Math.max(0, dtMs);
  let ticks = Math.floor(acc / tickMs);
  if (ticks > maxCatchup) {
    ticks = maxCatchup;
    acc = acc % tickMs;
  } else acc -= ticks * tickMs;
  return { ticks, acc };
}
