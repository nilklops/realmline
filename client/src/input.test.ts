import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Input, type InputEvents } from './input';
import { Btn } from './predict';
import { setLookPrefs } from './lookprefs';

type L = (e: unknown) => void;

/** an event target for Input: listeners by type (the abort signal is honoured) */
class Target {
  private ls = new Map<string, L[]>();
  addEventListener(t: string, f: L, opts?: { signal?: AbortSignal }): void {
    if (opts?.signal?.aborted) return;
    const list = this.ls.get(t) ?? this.ls.set(t, []).get(t)!;
    list.push(f);
    opts?.signal?.addEventListener('abort', () => list.splice(list.indexOf(f), 1));
  }
  fire(t: string, e: Record<string, unknown> = {}): void {
    for (const f of [...(this.ls.get(t) ?? [])]) f({ preventDefault() {}, ...e });
  }
}

class FakeDocument extends Target {
  pointerLockElement: unknown = null;
  visibilityState: 'visible' | 'hidden' = 'visible';
  exitPointerLock(): void {
    this.pointerLockElement = null;
  }
}

class FakeEl extends Target {
  constructor(readonly ownerDocument: FakeDocument) {
    super();
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 800, height: 400 };
  }
  requestPointerLock(): void {
    this.ownerDocument.pointerLockElement = this;
  }
}

let win: Target;
let doc: FakeDocument;
let el: FakeEl;
beforeEach(() => {
  win = new Target();
  vi.stubGlobal('window', win);
  doc = new FakeDocument();
  el = new FakeEl(doc);
});
afterEach(() => vi.unstubAllGlobals());

const make = (ev: InputEvents = {}) => new Input(el as unknown as HTMLElement, ev);

describe('Input.press (touch drives the keyboard path)', () => {
  it('Digit3 selects slot 2 and calls onSlot(2)', () => {
    const onSlot = vi.fn();
    const inp = make({ onSlot });
    inp.press('Digit3', true);
    expect(inp.slot).toBe(2);
    expect(onSlot).toHaveBeenCalledWith(2);
  });

  it('KeyB reaches onKey; a consumed key does not move', () => {
    const seen: string[] = [];
    const inp = make({ onKey: (c) => (seen.push(c), c === 'KeyB') });
    inp.press('KeyB', true);
    inp.press('KeyW', true);
    expect(seen).toEqual(['KeyB', 'KeyW']);
    expect(inp.buttons()).toBe(Btn.Fwd);
  });

  it('onKey sees no repeats and no key-ups', () => {
    const seen: string[] = [];
    const inp = make({ onKey: (c) => void seen.push(c) as unknown as boolean });
    inp.press('KeyB', true, { repeat: true });
    inp.press('KeyB', false);
    expect(seen).toEqual([]);
  });

  it('Space latches Jump for one tick even when released before it', () => {
    const inp = make();
    inp.press('Space', true);
    inp.press('Space', false);
    expect(inp.buttons() & Btn.Jump).toBe(Btn.Jump);
    expect(inp.buttons() & Btn.Jump).toBe(0);
  });

  it('F/G reach onItem with shift', () => {
    const onItem = vi.fn();
    const inp = make({ onItem });
    inp.press('KeyG', true, { shift: true });
    expect(onItem).toHaveBeenCalledWith('G', true);
  });

  it('a held key keeps its button until released', () => {
    const inp = make();
    inp.press('KeyA', true);
    expect(inp.buttons()).toBe(Btn.Left);
    expect(inp.buttons()).toBe(Btn.Left);
    inp.press('KeyA', false);
    expect(inp.buttons()).toBe(0);
  });

  it('a keyboard keydown takes the same path', () => {
    const onSlot = vi.fn();
    const inp = make({ onSlot });
    doc.fire('keydown', { code: 'Digit5', target: el, repeat: false, ctrlKey: false, metaKey: false, shiftKey: false });
    expect(onSlot).toHaveBeenCalledWith(4);
    doc.fire('keydown', { code: 'KeyD', target: el, repeat: false });
    expect(inp.buttons()).toBe(Btn.Right);
    doc.fire('keyup', { code: 'KeyD', target: el });
    expect(inp.buttons()).toBe(0);
  });

  it('while suspended only onKey sees presses', () => {
    const onKey = vi.fn(() => false);
    const inp = make({ onKey });
    inp.suspend(true);
    inp.press('KeyW', true);
    expect(onKey).toHaveBeenCalledWith('KeyW', expect.anything());
    inp.suspend(false);
    expect(inp.buttons()).toBe(0);
  });
});

describe('Input.suspend and the pointer lock', () => {
  it('a dialog closing takes the pointer back when the game had it', () => {
    const inp = make();
    el.requestPointerLock();
    inp.suspend(true);
    expect(doc.pointerLockElement).toBe(null);
    inp.suspend(true); // the scene syncs again while the dialog stays open
    inp.suspend(false);
    expect(doc.pointerLockElement).toBe(el);
  });

  it('no lock after a dialog that opened with the cursor out', () => {
    const inp = make();
    inp.suspend(true);
    inp.suspend(false);
    expect(doc.pointerLockElement).toBe(null);
  });

  it('no lock in cursor aim mode', () => {
    const inp = make();
    el.requestPointerLock();
    inp.suspend(true);
    inp.setAimMode('cursor');
    inp.suspend(false);
    expect(doc.pointerLockElement).toBe(null);
  });
});

describe('a temporary cursor (Alt from mouse-look) used for a dialog', () => {
  const alt = () => doc.fire('keydown', { code: 'AltLeft', target: el, repeat: false });
  const click = () => el.fire('mousedown', { button: 0 });

  it('Alt → dialog → close → the next click goes back to mouse-look and does not cast', () => {
    const modes: string[] = [];
    const onClick = vi.fn(() => false);
    const inp = make({ onAimMode: (m) => modes.push(m), onClick });
    click(); // lock
    expect(doc.pointerLockElement).toBe(el);
    alt();
    expect(inp.aimMode).toBe('cursor');
    expect(doc.pointerLockElement).toBe(null);
    inp.suspend(true); // ⚙ 設定
    inp.suspend(false); // ✕ / H / Esc
    expect(inp.aimMode).toBe('cursor'); // still the cursor until the player clicks the game
    click();
    expect(inp.aimMode).toBe('lock');
    expect(doc.pointerLockElement).toBe(el);
    expect(modes).toEqual(['cursor', 'lock']); // the HUD's aim label follows
    expect(onClick).not.toHaveBeenCalled();
    expect(inp.buttons() & Btn.Cast).toBe(0);
    // and from now on a click casts as usual
    click();
    expect(inp.buttons() & Btn.Cast).toBe(Btn.Cast);
  });

  it('a click while the dialog is still open does nothing', () => {
    const inp = make();
    click();
    alt();
    inp.suspend(true);
    click();
    expect(inp.aimMode).toBe('cursor');
    expect(doc.pointerLockElement).toBe(null);
  });

  it('Alt without a dialog stays a cursor: clicks cast at the cursor', () => {
    const inp = make();
    click();
    alt();
    click();
    expect(inp.aimMode).toBe('cursor');
    expect(doc.pointerLockElement).toBe(null);
    expect(inp.buttons() & Btn.Cast).toBe(Btn.Cast);
  });

  it('Alt back to mouse-look forgets the temporary cursor', () => {
    const inp = make();
    click();
    alt();
    alt(); // lock again (the next click locks the pointer)
    inp.setAimMode('cursor'); // e.g. the town picks the cursor
    inp.suspend(true);
    inp.suspend(false);
    click();
    expect(inp.aimMode).toBe('cursor');
    expect(inp.buttons() & Btn.Cast).toBe(Btn.Cast);
  });

  it('a chosen cursor (not Alt from mouse-look) is kept after a dialog', () => {
    const inp = make();
    inp.setAimMode('cursor');
    inp.suspend(true);
    inp.suspend(false);
    click();
    expect(inp.aimMode).toBe('cursor');
    expect(doc.pointerLockElement).toBe(null);
    expect(inp.buttons() & Btn.Cast).toBe(Btn.Cast);
  });
});

describe('Input.look / setCast', () => {
  it('look adds to the pending camera rotation', () => {
    const inp = make();
    inp.look(3, -2);
    inp.look(1.5, 1);
    expect(inp.dx).toBe(4.5);
    expect(inp.dy).toBe(-1);
  });

  it('setCast(true) holds Cast until setCast(false)', () => {
    const inp = make();
    inp.setCast(true);
    expect(inp.buttons() & Btn.Cast).toBe(Btn.Cast);
    expect(inp.buttons() & Btn.Cast).toBe(Btn.Cast);
    inp.setCast(false);
    expect(inp.buttons() & Btn.Cast).toBe(0);
  });

  it('a quick cast tap is latched for one tick', () => {
    const inp = make();
    inp.setCast(true);
    inp.setCast(false);
    expect(inp.buttons() & Btn.Cast).toBe(Btn.Cast);
    expect(inp.buttons() & Btn.Cast).toBe(0);
  });

  it('no cast while a dialog is open', () => {
    const inp = make();
    inp.suspend(true);
    inp.setCast(true);
    inp.suspend(false);
    expect(inp.buttons() & Btn.Cast).toBe(0);
  });
});

describe('releasing everything', () => {
  it('releasesAllOnCancel: held keys and cast are cleared by releaseAll()', () => {
    const inp = make();
    inp.press('KeyW', true);
    inp.press('KeyD', true);
    inp.press('KeyC', true);
    inp.setCast(true);
    inp.buttons(); // the taps' latch is spent
    inp.releaseAll();
    expect(inp.buttons()).toBe(0);
  });

  it('releasesOnBlur: window blur calls releaseAll()', () => {
    const inp = make();
    const spy = vi.spyOn(inp, 'releaseAll');
    inp.press('KeyW', true);
    inp.setCast(true);
    inp.buttons();
    win.fire('blur');
    expect(spy).toHaveBeenCalled();
    expect(inp.buttons()).toBe(0);
  });

  it('the page being hidden releases everything', () => {
    const inp = make();
    inp.press('KeyS', true);
    inp.setCast(true);
    inp.buttons();
    doc.visibilityState = 'hidden';
    doc.fire('visibilitychange');
    expect(inp.buttons()).toBe(0);
  });

  it('dispose takes the blur listener off', () => {
    const inp = make();
    const spy = vi.spyOn(inp, 'releaseAll');
    inp.dispose();
    win.fire('blur');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Input.press result, click, isHeld (touch HUD)', () => {
  it('press says whether onKey took the key; isHeld follows held keys', () => {
    const inp = make({ onKey: (c) => c === 'Digit1' });
    expect(inp.press('Digit1', true)).toBe(true);
    expect(inp.slot).toBe(0);
    expect(inp.press('Digit2', true)).toBe(false);
    expect(inp.slot).toBe(1);
    expect(inp.press('KeyC', true)).toBe(false);
    expect(inp.isHeld('KeyC')).toBe(true);
    inp.press('KeyC', false);
    expect(inp.isHeld('KeyC')).toBe(false);
  });

  it('click runs onClick only (no cast), never while suspended', () => {
    let clicks = 0;
    const inp = make({ onClick: () => (clicks++, true) });
    expect(inp.click()).toBe(true);
    expect(inp.buttons() & Btn.Cast).toBe(0);
    inp.suspend(true);
    expect(inp.click()).toBe(false);
    expect(clicks).toBe(1);
  });
});

describe('the radio wheel over a dialog (the 出撃準備 screen)', () => {
  it('while the wheel captures, Tab never reaches the browser (no focus moves), repeats and key-up included, even suspended', () => {
    const prevented: string[] = [];
    const tab = (type: string, repeat = false) => doc.fire(type, { code: 'Tab', repeat, target: { tagName: 'BUTTON' }, preventDefault: () => prevented.push(`${type}${repeat ? '+r' : ''}`) });
    const opened: string[] = [];
    const inp = make({ onKey: (c) => (c === 'Tab' ? (opened.push('open'), true) : false), onKeyUp: (c) => opened.push(`up:${c}`) });
    inp.suspend(true); // the prep screen is open
    tab('keydown');
    expect(opened).toEqual(['open']);
    expect(prevented).toEqual(['keydown']);
    inp.capture = { move() {}, click() {} }; // the wheel opened
    tab('keydown', true);
    tab('keydown', true);
    tab('keyup');
    expect(prevented).toEqual(['keydown', 'keydown+r', 'keydown+r', 'keyup']);
    expect(opened).toEqual(['open', 'up:Tab']);
    // the wheel closed: Tab in a dialog is the dialog's again (onKey decides; a repeat is left alone)
    inp.capture = null;
    prevented.length = 0;
    tab('keydown', true);
    expect(prevented).toEqual([]);
  });
});

describe('sprint and look sensitivity', () => {
  afterEach(() => {
    setLookPrefs({ mouse: 1, touch: 1, invertY: false });
  });

  it('held Shift (either) is Btn.Sprint; Shift+F still switches the item', () => {
    const onItem = vi.fn();
    const inp = make({ onItem });
    doc.fire('keydown', { code: 'ShiftLeft', shiftKey: true });
    doc.fire('keydown', { code: 'KeyW' });
    expect(inp.buttons() & (Btn.Sprint | Btn.Fwd)).toBe(Btn.Sprint | Btn.Fwd);
    doc.fire('keydown', { code: 'KeyF', shiftKey: true });
    expect(onItem).toHaveBeenCalledWith('F', true);
    doc.fire('keyup', { code: 'ShiftLeft' });
    expect(inp.buttons() & Btn.Sprint).toBe(0);
    doc.fire('keydown', { code: 'ShiftRight', shiftKey: true });
    expect(inp.buttons() & Btn.Sprint).toBe(Btn.Sprint);
    inp.releaseAll();
    expect(inp.buttons() & Btn.Sprint).toBe(0);
  });

  it('setSprint (touch stick at its rim) holds Sprint; a dialog drops it', () => {
    const inp = make();
    inp.setSprint(true);
    expect(inp.buttons() & Btn.Sprint).toBe(Btn.Sprint);
    inp.suspend(true);
    inp.suspend(false);
    expect(inp.buttons() & Btn.Sprint).toBe(0);
  });

  it('マウス感度 scales mouse-look, タッチ感度 the touch look, 上下反転 flips the pitch', () => {
    const inp = make();
    el.fire('mousedown', { button: 0 }); // locks the pointer
    doc.pointerLockElement = el;
    setLookPrefs({ mouse: 2, touch: 0.5 });
    doc.fire('mousemove', { clientX: 0, clientY: 0, movementX: 10, movementY: 4 });
    expect([inp.dx, inp.dy]).toEqual([20, 8]);
    inp.dx = inp.dy = 0;
    setLookPrefs({ invertY: true });
    doc.fire('mousemove', { clientX: 0, clientY: 0, movementX: 1, movementY: 4 });
    expect([inp.dx, inp.dy]).toEqual([2, -8]);
    inp.dx = inp.dy = 0;
    inp.look(10, 10);
    expect([inp.dx, inp.dy]).toEqual([5, -5]);
  });
});
