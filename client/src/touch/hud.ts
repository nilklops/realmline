// The war's touch HUD (spec "Touch controls", plan Task 2): a floating stick on the left 45 % of the
// screen, a camera drag on the rest, the skill slots as a 2×4 grid at the bottom right with the action
// buttons beside them, a bar of jump / step / crouch under them, a ≡ menu for the rare keys, and the
// build confirm buttons while placing. Every control drives the same Input as the keyboard and mouse
// (press = the keyboard path, look = mouse-look, setCast = the held left button), so the scene's onKey
// and the sim see exactly what a PC player would send. Everything is released on pointercancel, blur,
// a hidden page and an orientation change (no stuck key or cast after rotating the phone).
import { BuildConfirm } from '../build';
import { ACTION_KEYS, type ActionId } from '../hud/actionbar';
import { type Quality, qualityPicker } from '../quality';
import { el } from '../ui/kit';
import { stickKeys } from './stick';
import { kitTip } from '../ui/tip';

export interface TouchAction {
  /** the key code it presses (Input.press / the scene's onKey) */
  code: string;
  label: string;
  /** a glyph on the button */
  icon?: string;
  /** on the always-visible bar, or in the ≡ menu */
  where: 'bar' | 'menu';
  /** a second key the same button sends (step: Q when the stick points left) */
  alt?: string;
}

/**
 * Every key a touch player reaches besides the stick (WASD), the skill slots (1–8) and the build
 * confirm buttons (R, Esc). X/B/T/F/G are the action bar's own buttons (hud/actionbar.ts), taken over by
 * the touch HUD; the others are drawn here.
 */
export const TOUCH_ACTIONS: TouchAction[] = [
  { code: 'Space', label: 'ジャンプ', icon: '▲', where: 'bar' },
  { code: 'KeyE', alt: 'KeyQ', label: 'ステップ', icon: '≫', where: 'bar' },
  { code: 'KeyC', label: 'しゃがむ', icon: '▼', where: 'bar' },
  { code: 'KeyX', label: '採掘', where: 'bar' },
  { code: 'KeyB', label: '建築', where: 'bar' },
  { code: 'KeyT', label: '召喚', where: 'bar' },
  { code: 'KeyF', label: '回復品 F（長押しで切替）', where: 'bar' },
  { code: 'KeyG', label: '回復品 G（長押しで切替）', where: 'bar' },
  { code: 'KeyV', label: '倉庫', where: 'menu' },
  { code: 'KeyZ', label: '結晶を渡す', where: 'menu' },
  { code: 'KeyP', label: '編成', where: 'menu' },
  { code: 'KeyM', label: '地図', where: 'menu' },
  { code: 'KeyH', label: '設定・操作', where: 'menu' },
  { code: 'KeyK', label: '音を消す・戻す', where: 'menu' },
];

/** the ≡ menu's entries without the hidden key codes */
export const touchMenuActions = (hide: readonly string[] = []): TouchAction[] => TOUCH_ACTIONS.filter((x) => x.where === 'menu' && !hide.includes(x.code));

/** the stick's radius (CSS px): a push of the full radius is full speed */
export const STICK_RADIUS = 60;
/** a stick pushed this far (× its radius, past the knob's rim) forward-ish sprints (Shift on a PC) */
export const SPRINT_PUSH = 1.2;
/** the left share of the screen where a touch starts the stick (the rest turns the camera) */
const STICK_ZONE = 0.45;
/** F/G held this long switch the item (Shift+F/G on a PC) instead of using it */
const LONG_PRESS_MS = 450;
/** a camera-side touch that moves less than this (CSS px) and lifts within TAP_MS is a tap */
const TAP_SLOP = 10;
const TAP_MS = 350;

/** the part of Input the touch HUD drives (Input itself in the game) */
export interface TouchInput {
  press(code: string, down: boolean, opts?: { shift?: boolean }): boolean;
  click(): boolean;
  setCast(on: boolean): void;
  /** held sprint (the stick pushed past its rim); optional for stand-ins */
  setSprint?(on: boolean): void;
  look(dx: number, dy: number): void;
  isHeld(code: string): boolean;
  releaseAll(): void;
}

export interface TouchHudOpts {
  /** a ≡ menu entry was tapped: the scene presses its key */
  onMenu?(code: string): void;
  /** draw the ≡ menu (the war's rare keys); the town has none (default true) */
  menu?: boolean;
  /** a short tap on the camera side, not a drag (client px): the town picks the player under it */
  onTap?(x: number, y: number): void;
  /** CombatHud's skill bar (.k-slot[data-slot]): moved into the 2×4 grid, given back on dispose */
  slots?: HTMLElement;
  /** ActionBar's root (buttons with data-act): moved beside the slots, given back on dispose */
  actionBar?: HTMLElement;
  /** camera turn per CSS px of drag (the mouse's pixel scale × this) */
  lookSensitivity?: number;
  /** the ≡ menu's 「画質 高 中 低」 row: the preset shown at first, and a pick (the menu stays open) */
  quality?: { current: Quality; onPick(q: Quality): void };
  /** key codes left out of the ≡ menu (a PvE mode: 倉庫, 結晶を渡す; pveui.ts matchUi) */
  hideCodes?: readonly string[];
  /** the ≡ menu's 「性能表示」 entry: shows / hides the performance overlay */
  onPerf?(): void;
}

interface PEvent {
  pointerId: number;
  clientX: number;
  clientY: number;
  target: unknown;
  preventDefault(): void;
  stopPropagation?(): void;
}

const now = (): number => globalThis.performance?.now() ?? Date.now();

const ACT_CODE = (id: ActionId): string => `Key${ACTION_KEYS[id]}`;

/** the data-<key> value on the element or the nearest ancestor up to (not past) stop */
function dataUp(t: unknown, key: 'slot' | 'act', stop: HTMLElement): string | undefined {
  for (let e = t as HTMLElement | null; e && e !== stop.parentElement; e = e.parentElement) {
    const v = e.dataset?.[key];
    if (v !== undefined) return v;
    if (e === stop) break;
  }
  return undefined;
}

/** the HUD root's world-space layers (screen-projected plates and floats; the town's plates): drawn under the touch controls */
export const WORLD_LAYERS = ['plates', 'floats', 'th-plates'];

/**
 * puts the touch layer right after the last world-space layer in parent (so it draws above the plates and
 * below everything after them: crosshair, regions); with no world layer it goes first
 */
function placeAboveWorld(parent: HTMLElement, layer: HTMLElement): void {
  const kids = Array.from(parent.children).filter((c) => c !== layer);
  const world = kids.filter((c) => WORLD_LAYERS.some((k) => c.classList.contains(k))).pop();
  if (world) world.after(layer);
  else parent.prepend(layer);
}

export class TouchHud {
  readonly root: HTMLElement;
  /** the stick's last deflection along x (−1..1 and beyond): the step button's direction */
  stickX = 0;
  private readonly abort = new AbortController();
  private readonly stickEl: HTMLElement;
  private readonly knobEl: HTMLElement;
  private readonly menuEl: HTMLElement | null = null;
  private qualityRow: { set(q: Quality): void } | null = null;
  private readonly crouchEl: HTMLElement;
  private readonly confirm: BuildConfirm;
  private readonly home: [HTMLElement, HTMLElement | null][] = [];
  private stick: { id: number; x: number; y: number; keys: string[] } | null = null;
  private lookPtr: { id: number; x: number; y: number; x0: number; y0: number; t0: number; moved: number } | null = null;
  /** pointers holding a skill slot (the cast stays held until the last one is up) */
  private casting = new Set<number>();
  /** pointers holding a key down until they lift (jump, step) */
  private holds = new Map<number, string>();
  /** F/G pointers waiting to tell a tap from a long press */
  private items = new Map<number, { code: string; timer: ReturnType<typeof setTimeout> | null }>();
  private placing = false;
  private crouchOn = false;
  private readonly sens: number;

  /** marks the ≡ menu's quality button (a change made elsewhere) */
  setQuality(q: Quality): void {
    this.qualityRow?.set(q);
  }

  constructor(parent: HTMLElement, private readonly input: TouchInput, private readonly opts: TouchHudOpts) {
    this.sens = opts.lookSensitivity ?? 1;
    const signal = this.abort.signal;
    const on = (t: EventTarget | { addEventListener: EventTarget['addEventListener'] }, type: string, f: (e: PEvent) => void) =>
      t.addEventListener(type, f as unknown as EventListener, { signal } as AddEventListenerOptions);

    // in the HUD's stack: above the world-space layers (name / construction plates, damage floats), so a
    // plate never covers a button, and under the match HUD's regions (panels, offers, the minimap)
    this.root = el('div', 'touch-hud', parent);
    placeAboveWorld(parent, this.root);
    // the catch-all layer under the controls: stick on the left, camera drag on the right; it also keeps
    // the canvas from getting the browser's compatibility mousedown (a tap must not cast or lock the pointer)
    const pad = el('div', 't-pad', this.root);
    on(pad, 'pointerdown', (e) => this.padDown(e));
    this.stickEl = el('div', 't-stick', this.root);
    this.knobEl = el('div', 't-knob', this.stickEl);

    // ≡ menu, top left (the war's)
    if (opts.menu !== false) {
      const menuBtn = el('button', 't-menu-btn', this.root, '≡');
      menuBtn.type = 'button';
      kitTip(menuBtn, 'メニュー', true);
      const menuEl = el('div', 'k-panel t-menu', this.root);
      this.menuEl = menuEl;
      for (const a of touchMenuActions(opts.hideCodes)) {
        const it = el('button', 'k-row t-menu-item', menuEl, a.label);
        it.type = 'button';
        it.dataset.code = a.code;
        it.addEventListener('click', () => {
          menuEl.classList.remove('on');
          opts.onMenu?.(a.code);
        });
      }
      if (opts.quality) this.qualityRow = qualityPicker(menuEl, opts.quality.current, (q) => opts.quality!.onPick(q));
      if (opts.onPerf) {
        const it = el('button', 'k-row t-menu-item', menuEl, '性能表示');
        it.type = 'button';
        it.dataset.code = 'perf';
        it.addEventListener('click', () => {
          menuEl.classList.remove('on');
          opts.onPerf?.();
        });
      }
      menuBtn.addEventListener('click', () => menuEl.classList.toggle('on'));
    }

    // bottom right: [slots 2×4][actions] over [crouch][step][jump]
    const cluster = el('div', 't-cluster', this.root);
    const top = el('div', 't-top', cluster);
    const slotBox = el('div', 't-slots', top);
    const actBox = el('div', 't-acts', top);
    const bar = el('div', 't-bar', cluster);
    if (opts.slots) {
      this.home.push([opts.slots, opts.slots.parentElement]);
      slotBox.appendChild(opts.slots);
      on(opts.slots, 'pointerdown', (e) => this.slotDown(e, opts.slots!));
    }
    if (opts.actionBar) {
      this.home.push([opts.actionBar, opts.actionBar.parentElement]);
      actBox.appendChild(opts.actionBar);
      on(opts.actionBar, 'pointerdown', (e) => this.actDown(e, opts.actionBar!));
    }
    let crouch: HTMLElement | null = null;
    for (const code of ['KeyC', 'KeyE', 'Space']) {
      const a = TOUCH_ACTIONS.find((x) => x.code === code)!;
      const b = el('button', `t-btn t-${code === 'Space' ? 'jump' : code === 'KeyE' ? 'step' : 'crouch'}`, bar);
      b.type = 'button';
      b.dataset.code = code;
      el('span', 't-ic', b, a.icon ?? '');
      el('span', 't-lbl', b, a.label);
      on(b, 'pointerdown', (e) => this.btnDown(e, code));
      if (code === 'KeyC') crouch = b;
    }
    this.crouchEl = crouch!;

    // build placing: 建てる (the click), 回転 (R), やめる (Esc)
    this.confirm = new BuildConfirm(this.root, {
      place: () => this.input.click(),
      rotate: () => this.tap('KeyR'),
      cancel: () => this.tap('Escape'),
    });

    const doc = parent.ownerDocument;
    on(doc, 'pointermove', (e) => this.ptrMove(e));
    on(doc, 'pointerup', (e) => this.ptrUp(e));
    on(doc, 'pointercancel', (e) => this.ptrUp(e, true));
    const w = globalThis.window as Window | undefined;
    if (w) {
      on(w, 'blur', () => this.releaseAll());
      on(w, 'orientationchange', () => this.releaseAll());
      // screen.orientation is missing on older iOS (orientationchange covers it there)
      const so = (w as { screen?: { orientation?: ScreenOrientation } }).screen?.orientation as Partial<ScreenOrientation> | undefined;
      if (typeof so?.addEventListener === 'function') on(so as ScreenOrientation, 'change', () => this.releaseAll());
    }
    on(doc, 'visibilitychange', () => {
      if ((doc as Document).visibilityState === 'hidden') this.releaseAll();
    });
  }

  /** per frame: build confirm while placing, the crouch toggle's light (writes only on change) */
  update(s: { placing: boolean }): void {
    this.placing = s.placing;
    this.confirm.show(s.placing);
    const c = this.input.isHeld('KeyC');
    if (c !== this.crouchOn) {
      this.crouchOn = c;
      this.crouchEl.classList.toggle('on', c);
    }
  }

  /** lets go of the stick, the cast, held buttons and pending item presses, then of every key in Input */
  releaseAll(): void {
    this.endStick();
    this.lookPtr = null;
    if (this.casting.size) {
      this.casting.clear();
      this.input.setCast(false);
    }
    for (const code of this.holds.values()) this.input.press(code, false);
    this.holds.clear();
    for (const it of this.items.values()) if (it.timer) clearTimeout(it.timer);
    this.items.clear();
    this.input.releaseAll();
  }

  dispose(): void {
    this.releaseAll();
    this.abort.abort();
    for (const [e, home] of this.home) home?.appendChild(e);
    this.root.remove();
  }

  // ------------------------------------------------------------ pointers

  private padDown(e: PEvent): void {
    e.preventDefault();
    this.menuEl?.classList.remove('on');
    const w = (this.root as HTMLElement).clientWidth || globalThis.window?.innerWidth || 0;
    if (!this.stick && e.clientX < w * STICK_ZONE) {
      this.stick = { id: e.pointerId, x: e.clientX, y: e.clientY, keys: [] };
      this.stickX = 0;
      this.stickEl.style.left = `${e.clientX}px`;
      this.stickEl.style.top = `${e.clientY}px`;
      this.knobEl.style.transform = '';
      this.stickEl.classList.add('on');
    } else if (!this.lookPtr) this.lookPtr = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: now(), moved: 0 };
  }

  private slotDown(e: PEvent, bar: HTMLElement): void {
    const s = dataUp(e.target, 'slot', bar);
    if (s === undefined) return;
    e.preventDefault();
    e.stopPropagation?.();
    const code = `Digit${Number(s) + 1}`;
    const taken = this.input.press(code, true);
    this.input.press(code, false);
    // a number key the scene took (a building type, a summon) selects only, as on a PC; placing never casts
    if (taken || this.placing) return;
    this.casting.add(e.pointerId);
    this.input.setCast(true);
  }

  private actDown(e: PEvent, bar: HTMLElement): void {
    const id = dataUp(e.target, 'act', bar) as ActionId | undefined;
    if (!id) return;
    e.preventDefault(); // no compatibility mousedown: the ActionBar's own handler must not run as well
    e.stopPropagation?.();
    const code = ACT_CODE(id);
    if (id !== 'F' && id !== 'G') {
      this.tap(code);
      return;
    }
    const it: { code: string; timer: ReturnType<typeof setTimeout> | null } = { code, timer: null };
    it.timer = setTimeout(() => {
      it.timer = null;
      this.tap(code, true);
    }, LONG_PRESS_MS);
    this.items.set(e.pointerId, it);
  }

  private btnDown(e: PEvent, code: string): void {
    e.preventDefault();
    e.stopPropagation?.();
    if (code === 'KeyC') {
      this.input.press('KeyC', !this.input.isHeld('KeyC'));
      return;
    }
    const k = code === 'KeyE' && this.stickX < 0 ? 'KeyQ' : code;
    this.input.press(k, true);
    this.holds.set(e.pointerId, k);
  }

  private ptrMove(e: PEvent): void {
    const st = this.stick;
    if (st && e.pointerId === st.id) {
      const dx = (e.clientX - st.x) / STICK_RADIUS, dy = (e.clientY - st.y) / STICK_RADIUS;
      this.stickX = dx;
      const m = Math.hypot(dx, dy), k = m > 1 ? 1 / m : 1;
      this.knobEl.style.transform = `translate(${dx * k * STICK_RADIUS}px, ${dy * k * STICK_RADIUS}px)`;
      const keys = stickKeys(dx, dy);
      for (const c of st.keys) if (!keys.includes(c)) this.input.press(c, false);
      for (const c of keys) if (!st.keys.includes(c)) this.input.press(c, true);
      st.keys = keys;
      const sprint = m >= SPRINT_PUSH && keys.includes('KeyW');
      this.input.setSprint?.(sprint);
      this.stickEl.classList.toggle('sprint', sprint);
      return;
    }
    const lp = this.lookPtr;
    if (lp && e.pointerId === lp.id) {
      this.input.look((e.clientX - lp.x) * this.sens, (e.clientY - lp.y) * this.sens);
      lp.moved = Math.max(lp.moved, Math.hypot(e.clientX - lp.x0, e.clientY - lp.y0));
      lp.x = e.clientX;
      lp.y = e.clientY;
    }
  }

  private ptrUp(e: PEvent, cancelled = false): void {
    const id = e.pointerId;
    if (this.stick?.id === id) this.endStick();
    const lp = this.lookPtr;
    if (lp?.id === id) {
      this.lookPtr = null;
      if (!cancelled && this.opts.onTap && lp.moved < TAP_SLOP && now() - lp.t0 < TAP_MS) this.opts.onTap(lp.x0, lp.y0);
    }
    if (this.casting.delete(id) && this.casting.size === 0) this.input.setCast(false);
    const h = this.holds.get(id);
    if (h !== undefined) {
      this.holds.delete(id);
      this.input.press(h, false);
    }
    const it = this.items.get(id);
    if (it) {
      this.items.delete(id);
      if (it.timer) {
        clearTimeout(it.timer);
        this.tap(it.code);
      }
    }
  }

  private endStick(): void {
    const st = this.stick;
    if (!st) return;
    this.stick = null;
    this.stickX = 0;
    for (const c of st.keys) this.input.press(c, false);
    this.input.setSprint?.(false);
    this.stickEl.classList.remove('on');
    this.stickEl.classList.remove('sprint');
  }

  /** a key down and straight up again (an onKey action, a one-tick tap) */
  private tap(code: string, shift = false): void {
    this.input.press(code, true, shift ? { shift } : undefined);
    this.input.press(code, false);
  }
}
