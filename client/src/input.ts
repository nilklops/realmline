// Keyboard and mouse (GDD §9): WASD move, Shift (held) sprint, Space jump, Q/E step, C crouch,
// 1–8 select a skill slot, left click cast, Alt switch aiming mode, F/G
// recovery items (Shift: switch item), wheel zoom. War keys (B build, R
// rotate, Z trade, V warehouse, X mining toggle, P preparation, M map, Y/N answer, Tab radio wheel (held), Esc) go to
// onKey first; a consumed key does not move the character. While a dialog is
// open (suspended) only onKey sees keys and the mouse does nothing.
//
// Aiming modes:
//   'lock'   — the pointer is locked; the mouse turns the camera and the aim
//              is the screen centre (the default).
//   'cursor' — a free cursor; the aim follows it and dragging with the right
//              button turns the camera.
// A cursor taken by Alt from mouse-look is temporary once a dialog opens in it (Alt, then ⚙ 設定): after the
// dialog closes, the next left click on the game goes back to mouse-look (and locks the pointer) without
// casting. Alt alone stays a cursor until Alt again; a cursor chosen otherwise is kept.
// Taps shorter than a client tick are latched so a quick Q/E or click is
// still sent for one tick.
//
// Touch drives the same Input: press() is the keyboard path (onKey, latch,
// slot, items), look() the mouse-look, setCast() the held left button. Held
// keys and the cast are all released on window blur and when the page is
// hidden (releaseAll), so a rotated phone or an opened keyboard leaves nothing
// stuck.
import { Btn } from './predict';
import { lookPrefs } from './lookprefs';
import { LookFilter } from './lookfilter';

export type AimMode = 'lock' | 'cursor';

export interface InputEvents {
  onSlot?(slot: number): void;
  onAimMode?(m: AimMode): void;
  onItem?(key: 'F' | 'G', shift: boolean): void;
  /** a key press (no repeats); true = consumed. A touch press passes a stand-in event. */
  onKey?(code: string, e: KeyboardEvent): boolean;
  /** a left click in the game view; true = consumed (no cast), e.g. placing a building */
  onClick?(): boolean;
  /** a key came up (the radio wheel's held key) */
  onKeyUp?(code: string): void;
}

export class Input {
  private held = new Set<string>();
  private latch = 0;
  private mouseDown = false;
  private rightDown = false;
  /** a touch skill slot is held (setCast) */
  private touchCast = false;
  /** touch: the move stick is pushed to its rim (setSprint) */
  private touchSprint = false;
  slot = 0;
  aimMode: AimMode = 'lock';
  /** pending camera rotation (pixels) and zoom (wheel steps) */
  dx = 0;
  dy = 0;
  wheel = 0;
  /** cursor position in normalised device coordinates (-1..1) */
  ndcX = 0;
  ndcY = 0;
  /** test hook: buttons forced on (OR-ed) */
  forced = 0;
  /** a dialog is open: no movement, no casts, no pointer lock */
  suspended = false;
  /** drops pointer-lock movement spikes (lookfilter.ts) */
  readonly lookFilter = new LookFilter();
  /** the radio wheel is open: mouse movement goes to it (not the camera) and a left click is its, not a cast */
  capture: { move(dx: number, dy: number): void; click(): void } | null = null;

  /** every listener is added with this signal: dispose() takes them all off */
  private readonly abort = new AbortController();
  /** the pointer was locked when a dialog opened: lock it again when the dialog closes */
  private relock = false;
  /** Alt turned mouse-look into a cursor: the aim mode to go back to (null = the cursor is the player's choice) */
  private beforeAlt: AimMode | null = null;
  /** a dialog opened while in that temporary cursor: the first click on the game after it goes back to beforeAlt */
  private uiUsed = false;

  constructor(private readonly el: HTMLElement, private readonly ev: InputEvents = {}) {
    const doc = el.ownerDocument;
    const signal = this.abort.signal;
    // a lock change (lock, unlock, relock after Alt or a dialog), focus or page change: the next moves settle
    // (Chromium reports a jump on the first moves after one; lookfilter.ts)
    const settle = () => this.lookFilter.reset(performance.now());
    doc.addEventListener('pointerlockchange', settle, { signal });
    window.addEventListener('focus', settle, { signal });
    doc.addEventListener('keydown', (e) => this.key(e, true), { signal });
    doc.addEventListener('keyup', (e) => this.key(e, false), { signal });
    window.addEventListener('blur', () => this.releaseAll(), { signal });
    doc.addEventListener(
      'visibilitychange',
      () => {
        if (doc.visibilityState === 'hidden') this.releaseAll();
        else settle();
      },
      { signal },
    );
    el.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    el.addEventListener('mousedown', (e) => {
      if (this.suspended) return;
      if (this.capture) {
        if (e.button === 0) this.capture.click();
        return;
      }
      if (e.button === 0) {
        if (this.beforeAlt && this.uiUsed) {
          // the cursor was out for a dialog (Alt, then ⚙ …): this click only takes mouse-look back, no cast
          this.setAimMode(this.beforeAlt);
          if (this.aimMode === 'lock') this.lock();
          return;
        }
        if (this.aimMode === 'lock' && doc.pointerLockElement !== el) {
          this.lock();
          return;
        }
        if (this.ev.onClick?.()) return;
        this.mouseDown = true;
        this.latch |= Btn.Cast;
      } else if (e.button === 2) this.rightDown = true;
    }, { signal });
    doc.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
      else if (e.button === 2) this.rightDown = false;
    }, { signal });
    doc.addEventListener('mousemove', (e) => {
      const r = el.getBoundingClientRect();
      this.ndcX = ((e.clientX - r.left) / r.width) * 2 - 1;
      this.ndcY = -(((e.clientY - r.top) / r.height) * 2 - 1);
      if (this.capture) {
        this.capture.move(e.movementX, e.movementY);
        return;
      }
      if ((this.aimMode === 'lock' && doc.pointerLockElement === el) || (this.aimMode === 'cursor' && this.rightDown)) {
        // a spike no hand made (lookfilter.ts) is dropped before the sensitivity
        if (!this.lookFilter.accept(e.movementX, e.movementY, e.timeStamp ?? performance.now())) return;
        // 設定 「マウス感度」「上下反転」 (lookprefs.ts), read live
        const lp = lookPrefs();
        this.dx += e.movementX * lp.mouse;
        this.dy += e.movementY * lp.mouse * (lp.invertY ? -1 : 1);
      }
    }, { signal });
    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.wheel += Math.sign(e.deltaY);
      },
      { passive: false, signal },
    );
  }

  /** Takes every listener off (the scene is gone): no key reaches onKey any more. */
  dispose(): void {
    this.suspend(true);
    this.abort.abort();
  }

  private lock(): void {
    try {
      const r = this.el.requestPointerLock() as unknown as Promise<void> | undefined;
      r?.catch?.(() => {});
    } catch {
      /* not allowed here (e.g. headless) */
    }
  }

  /** opens/closes a dialog: releases the pointer and drops held keys */
  suspend(on: boolean): void {
    const was = this.suspended;
    this.suspended = on;
    this.held.clear();
    this.latch = 0;
    this.mouseDown = this.rightDown = this.touchCast = this.touchSprint = false;
    const doc = this.el.ownerDocument;
    if (on && !was) {
      if (this.beforeAlt) this.uiUsed = true;
      // remember whether the game had the pointer, to take it back when the dialog closes
      this.relock = doc.pointerLockElement === this.el;
      if (this.relock) doc.exitPointerLock();
    } else if (!on && was) {
      // the dialog closed (its key or its close button: a user gesture): back to mouse-look at once,
      // instead of leaving the cursor out until the next click. If the browser refuses (Esc, its
      // re-lock cooldown), the next click locks as before.
      if (this.relock && this.aimMode === 'lock' && doc.pointerLockElement !== this.el) this.lock();
      this.relock = false;
    }
  }

  /** Lets go of every held key, mouse button and touch cast (blur, hidden page, pointercancel). */
  releaseAll(): void {
    this.held.clear();
    this.mouseDown = this.rightDown = this.touchCast = this.touchSprint = false;
  }

  /** Turns the camera as a mouse move of (dx, dy) pixels would (touch look), × the 設定 タッチ感度. */
  look(dx: number, dy: number): void {
    if (this.suspended) return;
    // 設定 「タッチ感度」「上下反転」 (lookprefs.ts)
    const lp = lookPrefs();
    this.dx += dx * lp.touch;
    this.dy += dy * lp.touch * (lp.invertY ? -1 : 1);
  }

  /** Holds or lets go of the sprint button (touch: the move stick at its rim). */
  setSprint(on: boolean): void {
    this.touchSprint = on && !this.suspended;
  }

  /** Holds or lets go of the cast button (a touch skill slot); a quick tap still casts for one tick. */
  setCast(on: boolean): void {
    if (on && this.suspended) return;
    if (on && !this.touchCast) this.latch |= Btn.Cast;
    this.touchCast = on;
  }

  /** A key going down or up, from the keyboard or a touch control: the same path either way.
   * Returns true when onKey consumed it (e.g. a number key picking a building, not a skill). */
  press(code: string, down: boolean, opts: { shift?: boolean; repeat?: boolean } = {}): boolean {
    return this.apply(code, down, opts.shift ?? false, opts.repeat ?? false, null);
  }

  /** whether a key is held now (the touch crouch toggle) */
  isHeld(code: string): boolean {
    return this.held.has(code);
  }

  /** A left click in the game view without the cast (touch 「建てる」): onClick only; true = consumed. */
  click(): boolean {
    if (this.suspended) return false;
    return !!this.ev.onClick?.();
  }

  setAimMode(m: AimMode): void {
    this.beforeAlt = null;
    this.uiUsed = false;
    this.aimMode = m;
    const doc = this.el.ownerDocument;
    if (m === 'cursor' && doc.pointerLockElement === this.el) doc.exitPointerLock();
    this.ev.onAimMode?.(m);
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    // browser shortcuts (Ctrl/Cmd+R, +C …) are left to the browser: onKey never sees them
    this.apply(e.code, down, e.shiftKey, e.repeat, e, e.ctrlKey || e.metaKey);
  }

  /** press() and the keyboard: e is null for a touch press (no browser default to prevent) */
  private apply(k: string, down: boolean, shift: boolean, repeat: boolean, e: KeyboardEvent | null, shortcut = false): boolean {
    // the radio wheel is open (held Tab): its key never moves the focus, not even its repeats over a dialog
    if (k === 'Tab' && this.capture) e?.preventDefault();
    if (!down) this.ev.onKeyUp?.(k);
    if (down && !repeat && !shortcut && this.ev.onKey?.(k, e ?? standIn(k, shift))) {
      e?.preventDefault();
      return true;
    }
    if (this.suspended) {
      this.held.delete(k);
      return false;
    }
    if (k === 'AltLeft' || k === 'AltRight') {
      e?.preventDefault();
      if (down && !repeat) {
        const was = this.aimMode;
        this.setAimMode(was === 'lock' ? 'cursor' : 'lock');
        // lock → cursor by Alt is a temporary cursor: after a dialog, the next click goes back to mouse-look
        if (was === 'lock') this.beforeAlt = 'lock';
      }
      return false;
    }
    if (down) {
      if (!this.held.has(k)) {
        if (k === 'KeyQ') this.latch |= Btn.StepL;
        if (k === 'KeyE') this.latch |= Btn.StepR;
        if (k === 'Space') this.latch |= Btn.Jump;
      }
      this.held.add(k);
      const d = /^Digit([1-8])$/.exec(k);
      if (d) {
        this.slot = Number(d[1]) - 1;
        this.ev.onSlot?.(this.slot);
      }
      if ((k === 'KeyF' || k === 'KeyG') && !repeat) this.ev.onItem?.(k === 'KeyF' ? 'F' : 'G', shift);
      if (k === 'Space' || k === 'Tab') e?.preventDefault();
    } else this.held.delete(k);
    return false;
  }

  /** Buttons for this tick (consumes latched taps). */
  buttons(): number {
    if (this.suspended) {
      this.latch = 0;
      return this.forced;
    }
    const h = this.held;
    let b = this.latch | this.forced;
    this.latch = 0;
    if (h.has('KeyW')) b |= Btn.Fwd;
    if (h.has('KeyS')) b |= Btn.Back;
    if (h.has('KeyA')) b |= Btn.Left;
    if (h.has('KeyD')) b |= Btn.Right;
    if (h.has('Space')) b |= Btn.Jump;
    if (h.has('KeyQ')) b |= Btn.StepL;
    if (h.has('KeyE')) b |= Btn.StepR;
    if (h.has('KeyC')) b |= Btn.Crouch;
    if (h.has('ShiftLeft') || h.has('ShiftRight') || this.touchSprint) b |= Btn.Sprint;
    if (this.mouseDown || this.touchCast) b |= Btn.Cast;
    return b;
  }

  /** Test hook: a one-tick tap of these buttons. */
  tap(b: number): void {
    this.latch |= b;
  }
}

/** the KeyboardEvent onKey receives for a touch press (handlers read only the code) */
function standIn(code: string, shiftKey: boolean): KeyboardEvent {
  return { code, key: '', shiftKey, repeat: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {} } as unknown as KeyboardEvent;
}
