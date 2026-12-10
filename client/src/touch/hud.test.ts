import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILD_CONFIRM_KEYS } from '../build';
import { FakeDoc, type FakeEl } from '../fakedom';
import { SPRINT_PUSH, STICK_RADIUS, TOUCH_ACTIONS, TouchHud, type TouchInput } from './hud';

const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');

/** the key codes a function body reacts to: `case 'X'`, `code === 'X'` and `k === 'X'` */
function codesIn(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/case '(\w+)'|(?:code|k) === '(\w+)'/g)) out.add(m[1] ?? m[2]);
  return [...out];
}

/** the body of `private <name>(` up to the next method at the same indent */
function method(file: string, name: string): string {
  const s = src(file);
  const i = s.indexOf(`  private ${name}(`);
  expect(i).toBeGreaterThan(0);
  const j = s.indexOf('\n  }\n', i);
  return s.slice(i, j);
}

describe('parityChecklist', () => {
  // every key the war reacts to on a PC, as the brief lists it
  const PC_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyQ', 'KeyE', 'KeyC', 'KeyX', 'KeyB', 'KeyT', 'KeyF', 'KeyG', 'KeyV', 'KeyZ', 'KeyP', 'KeyM', 'KeyH', 'KeyK', 'KeyY', 'KeyN', ...[1, 2, 3, 4, 5, 6, 7, 8].map((d) => `Digit${d}`), 'Escape'];
  const covered = new Map<string, string>();
  for (const a of TOUCH_ACTIONS) {
    covered.set(a.code, `${a.where}: ${a.label}`);
    if (a.alt) covered.set(a.alt, `${a.where}: ${a.label}`);
  }
  for (const k of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) covered.set(k, 'stick');
  for (let d = 1; d <= 8; d++) covered.set(`Digit${d}`, 'skill slot (build/summon rows pick by tap too)');
  covered.set('Digit9', 'summon menu rows (tap)');
  for (const [k, label] of Object.entries(BUILD_CONFIRM_KEYS)) covered.set(k, `build confirm: ${label}`);
  covered.set('KeyY', 'trade offer button 受け取る');
  covered.set('KeyN', 'trade offer button 断る');
  covered.set('KeyJ', 'tutorial panel button この手順をとばす (hud/tutorial.ts)');
  // n/a on touch: the aim is always the lock style (screen centre); Tab only has its browser default blocked
  const NA = new Set(['AltLeft', 'AltRight', 'Tab']);

  it('covers every key the brief lists', () => {
    for (const k of PC_KEYS) expect(covered.has(k), k).toBe(true);
  });

  it('covers every key scene.ts onKey and MINE_KEY handle', () => {
    const keys = codesIn(method('../scene.ts', 'onKey'));
    expect(keys.length).toBeGreaterThanOrEqual(12);
    keys.push(/MINE_KEY[^=]*=\s*\{\s*code:\s*'(\w+)'/.exec(src('../hud/minetoggle.ts'))?.[1] ?? 'missing MINE_KEY');
    for (const k of keys) expect(covered.has(k) || NA.has(k), k).toBe(true);
  });

  it('covers every key Input handles itself', () => {
    const keys = codesIn(method('../input.ts', 'apply') + method('../input.ts', 'key'));
    expect(keys).toContain('Space');
    for (const k of keys) expect(covered.has(k) || NA.has(k), k).toBe(true);
  });

  it('puts the rare actions in the ≡ menu and the rest on the bar', () => {
    const where = Object.fromEntries(TOUCH_ACTIONS.map((a) => [a.code, a.where]));
    expect(where).toMatchObject({ Space: 'bar', KeyE: 'bar', KeyC: 'bar', KeyX: 'bar', KeyB: 'bar', KeyT: 'bar', KeyF: 'bar', KeyG: 'bar' });
    expect(where).toMatchObject({ KeyV: 'menu', KeyZ: 'menu', KeyP: 'menu', KeyM: 'menu', KeyH: 'menu', KeyK: 'menu' });
  });
});

// ------------------------------------------------------------------ the HUD with a fake Input

type Call = [string, ...unknown[]];

function fakeInput(consume: (code: string) => boolean = () => false): TouchInput & { calls: Call[]; held: Set<string> } {
  const calls: Call[] = [];
  const held = new Set<string>();
  return {
    calls,
    held,
    press(code: string, down: boolean, opts?: { shift?: boolean }) {
      calls.push(['press', code, down, ...(opts?.shift ? ['shift'] : [])]);
      if (down) held.add(code);
      else held.delete(code);
      return down && consume(code);
    },
    click() {
      calls.push(['click']);
      return true;
    },
    setCast(on: boolean) {
      calls.push(['cast', on]);
    },
    look(dx: number, dy: number) {
      calls.push(['look', dx, dy]);
    },
    isHeld: (code: string) => held.has(code),
    releaseAll() {
      calls.push(['releaseAll']);
      held.clear();
    },
  };
}

let doc: FakeDoc;
let win: { ls: Map<string, ((e: unknown) => void)[]>; addEventListener: (t: string, f: (e: unknown) => void) => void; innerWidth: number; innerHeight: number };
const g = globalThis as Record<string, unknown>;
const was = { document: g.document, window: g.window };
beforeEach(() => {
  doc = new FakeDoc();
  g.document = doc;
  win = { ls: new Map(), addEventListener(t, f) { (this.ls.get(t) ?? this.ls.set(t, []).get(t)!).push(f); }, innerWidth: 1000, innerHeight: 400 };
  g.window = win;
});
afterEach(() => {
  g.document = was.document;
  g.window = was.window;
  vi.useRealTimers();
});

const fireWin = (t: string) => { for (const f of win.ls.get(t) ?? []) f({}); };

/** a skill bar like CombatHud's: .k-slot elements with data-slot and an icon inside */
function slotBar(): FakeEl {
  const bar = doc.createElement('div');
  bar.className = 'k-panel mh-slots';
  for (let i = 0; i < 8; i++) {
    const s = doc.createElement('div');
    s.className = 'k-slot';
    s.dataset.slot = String(i);
    const ic = doc.createElement('span');
    ic.className = 'k-ic';
    s.appendChild(ic);
    bar.appendChild(s);
  }
  return bar;
}

/** an action bar like ActionBar's: buttons with data-act */
function actBar(): FakeEl {
  const bar = doc.createElement('div');
  bar.className = 'actbar';
  for (const id of ['mine', 'build', 'summon', 'F', 'G']) {
    const cell = doc.createElement('div');
    const b = doc.createElement('button');
    b.className = 'k-slot act-btn';
    b.dataset.act = id;
    cell.appendChild(b);
    bar.appendChild(cell);
  }
  return bar;
}

function mount(inp = fakeInput()) {
  const menu: string[] = [];
  const slots = slotBar();
  const acts = actBar();
  const slotHost = doc.createElement('div');
  slotHost.appendChild(slots);
  const actHost = doc.createElement('div');
  actHost.appendChild(acts);
  const hud = new TouchHud(doc.body as unknown as HTMLElement, inp as never, {
    onMenu: (c) => menu.push(c),
    slots: slots as unknown as HTMLElement,
    actionBar: acts as unknown as HTMLElement,
  });
  const root = hud.root as unknown as FakeEl;
  const btn = (code: string) => root.all().find((e) => e.dataset.code === code)!;
  return { hud, inp, menu, slots, acts, root, btn, slotHost, actHost };
}

/** a pointerdown on e, bubbling up through its ancestors (the HUD listens on the bars) */
const down = (e: FakeEl, id: number, x = 0, y = 0) => {
  let stopped = false;
  const ev = { pointerId: id, clientX: x, clientY: y, target: e, stopPropagation: () => { stopped = true; } };
  for (let t: FakeEl | null = e; t && !stopped; t = t.parent) t.dispatch('pointerdown', ev);
};
const move = (id: number, x: number, y: number) => doc.dispatch('pointermove', { pointerId: id, clientX: x, clientY: y });
const up = (id: number, t = 'pointerup') => doc.dispatch(t, { pointerId: id });

describe('buildConfirmButtons', () => {
  it('shows 建てる / 回転 / やめる only while placing', () => {
    const { hud, root } = mount();
    const box = root.find('build-confirm')!;
    expect(box.classList.contains('on')).toBe(false);
    hud.update({ placing: true });
    expect(box.classList.contains('on')).toBe(true);
    expect(box.findAll('k-btn').map((b) => b.textContent)).toEqual(['建てる', '回転', 'やめる']);
    hud.update({ placing: false });
    expect(box.classList.contains('on')).toBe(false);
  });

  it('建てる is the click (onClick), やめる is Escape, 回転 is R', () => {
    const { hud, root, inp } = mount();
    hud.update({ placing: true });
    const [place, rot, stop] = root.find('build-confirm')!.findAll('k-btn');
    place.dispatch('click');
    expect(inp.calls).toEqual([['click']]);
    rot.dispatch('click');
    stop.dispatch('click');
    expect(inp.calls.slice(1)).toEqual([['press', 'KeyR', true], ['press', 'KeyR', false], ['press', 'Escape', true], ['press', 'Escape', false]]);
  });
});

describe('slotHoldCasts', () => {
  it('pointerdown selects the slot and holds the cast, pointerup lets go', () => {
    const { slots, inp } = mount();
    const icon = slots.children[2].children[0];
    down(icon, 5);
    expect(inp.calls).toEqual([['press', 'Digit3', true], ['press', 'Digit3', false], ['cast', true]]);
    move(5, 10, 10);
    up(5);
    expect(inp.calls.at(-1)).toEqual(['cast', false]);
  });

  it('pointercancel lets go too; a second finger on another slot keeps the cast until both are up', () => {
    const { slots, inp } = mount();
    down(slots.children[0], 1);
    down(slots.children[1], 2);
    up(1, 'pointercancel');
    expect(inp.calls.filter((c) => c[0] === 'cast')).toEqual([['cast', true], ['cast', true]]);
    up(2);
    expect(inp.calls.at(-1)).toEqual(['cast', false]);
  });

  it('no cast when the number key was taken (build type, summon pick) or while placing', () => {
    const consumed = mount(fakeInput((c) => c.startsWith('Digit')));
    down(consumed.slots.children[0], 1);
    expect(consumed.inp.calls.some((c) => c[0] === 'cast')).toBe(false);
    const placing = mount();
    placing.hud.update({ placing: true });
    down(placing.slots.children[0], 1);
    expect(placing.inp.calls.some((c) => c[0] === 'cast')).toBe(false);
  });
});

describe('TouchHud controls', () => {
  it('the stick floats where the thumb lands on the left and holds WASD', () => {
    const { root, inp, hud } = mount();
    const pad = root.find('t-pad')!;
    down(pad, 1, 100, 300);
    const stick = root.find('t-stick')!;
    expect(stick.classList.contains('on')).toBe(true);
    expect([stick.style.left, stick.style.top]).toEqual(['100px', '300px']);
    move(1, 100, 300 - STICK_RADIUS);
    expect(inp.calls).toEqual([['press', 'KeyW', true]]);
    move(1, 100 + STICK_RADIUS, 300 - STICK_RADIUS);
    expect(inp.calls.slice(1)).toEqual([['press', 'KeyD', true]]);
    move(1, 100 + STICK_RADIUS, 300);
    expect(inp.calls.slice(2)).toEqual([['press', 'KeyW', false]]);
    expect(hud.stickX).toBeGreaterThan(0);
    up(1);
    expect(inp.calls.slice(3)).toEqual([['press', 'KeyD', false]]);
    expect(stick.classList.contains('on')).toBe(false);
    expect(inp.held.size).toBe(0);
  });

  it('the stick pushed past its rim forward sprints (Shift on a PC); back inside or lifted stops', () => {
    const { root, inp } = mount();
    const sprint: boolean[] = [];
    inp.setSprint = (on) => sprint.push(on);
    const pad = root.find('t-pad')!;
    down(pad, 1, 100, 300);
    const stick = root.find('t-stick')!;
    move(1, 100, 300 - STICK_RADIUS);
    expect(sprint.at(-1)).toBe(false);
    move(1, 100, 300 - STICK_RADIUS * SPRINT_PUSH - 2);
    expect(sprint.at(-1)).toBe(true);
    expect(stick.classList.contains('sprint')).toBe(true);
    move(1, 100, 300 + STICK_RADIUS * 2); // backwards: no sprint
    expect(sprint.at(-1)).toBe(false);
    move(1, 100 + STICK_RADIUS * 2, 300 - STICK_RADIUS * 2); // forward diagonal
    expect(sprint.at(-1)).toBe(true);
    up(1);
    expect(sprint.at(-1)).toBe(false);
    expect(stick.classList.contains('sprint')).toBe(false);
  });

  it('a drag on the right turns the camera', () => {
    const { root, inp } = mount();
    const pad = root.find('t-pad')!;
    down(pad, 3, 800, 200);
    move(3, 812, 195);
    move(3, 820, 195);
    up(3);
    move(3, 900, 100);
    expect(inp.calls).toEqual([['look', 12, -5], ['look', 8, 0]]);
  });

  it('jump holds Space; step sends E (neutral, right) or Q (stick left); crouch toggles C', () => {
    const { root, btn, inp } = mount();
    down(btn('Space'), 1);
    expect(inp.held.has('Space')).toBe(true);
    up(1);
    expect(inp.held.has('Space')).toBe(false);
    down(btn('KeyE'), 2);
    up(2);
    expect(inp.calls.slice(2)).toEqual([['press', 'KeyE', true], ['press', 'KeyE', false]]);
    const pad = root.find('t-pad')!;
    down(pad, 3, 100, 300);
    move(3, 100 - STICK_RADIUS, 300);
    down(btn('KeyE'), 4);
    up(4);
    expect(inp.calls.slice(-2)).toEqual([['press', 'KeyQ', true], ['press', 'KeyQ', false]]);
    up(3);
    down(btn('KeyC'), 5);
    up(5);
    expect(inp.held.has('KeyC')).toBe(true);
    down(btn('KeyC'), 6);
    expect(inp.held.has('KeyC')).toBe(false);
  });

  it('action buttons press their keys; F/G: tap uses, a long press switches (shift)', () => {
    vi.useFakeTimers();
    const { acts, inp } = mount();
    const b = (id: string) => acts.all().find((e) => e.dataset.act === id)!;
    down(b('build'), 1);
    up(1);
    expect(inp.calls).toEqual([['press', 'KeyB', true], ['press', 'KeyB', false]]);
    inp.calls.length = 0;
    down(b('F'), 2);
    expect(inp.calls).toEqual([]);
    up(2);
    expect(inp.calls).toEqual([['press', 'KeyF', true], ['press', 'KeyF', false]]);
    inp.calls.length = 0;
    down(b('G'), 3);
    vi.advanceTimersByTime(600);
    expect(inp.calls).toEqual([['press', 'KeyG', true, 'shift'], ['press', 'KeyG', false]]);
    up(3);
    expect(inp.calls.length).toBe(2);
  });

  it('≡ opens the menu; an entry calls onMenu with its key and closes it', () => {
    const { root, menu } = mount();
    const panel = root.find('t-menu')!;
    expect(panel.classList.contains('on')).toBe(false);
    root.find('t-menu-btn')!.dispatch('click');
    expect(panel.classList.contains('on')).toBe(true);
    const items = panel.findAll('t-menu-item');
    expect(items.map((i) => i.dataset.code)).toEqual(TOUCH_ACTIONS.filter((a) => a.where === 'menu').map((a) => a.code));
    items.find((i) => i.dataset.code === 'KeyV')!.dispatch('click');
    expect(menu).toEqual(['KeyV']);
    expect(panel.classList.contains('on')).toBe(false);
  });

  it('≡ menu: 「画質 高 中 低」 picks a preset and stays open; 「性能表示」 calls onPerf and closes', () => {
    const picked: string[] = [];
    let perf = 0;
    const hud = new TouchHud(doc.body as unknown as HTMLElement, fakeInput() as never, {
      onMenu: () => {}, quality: { current: 'low', onPick: (q) => picked.push(q) }, onPerf: () => perf++,
    });
    const root = hud.root as unknown as FakeEl;
    const panel = root.find('t-menu')!;
    root.find('t-menu-btn')!.dispatch('click');
    const row = panel.find('q-pick')!;
    expect(row.textContent).toBe('画質高中低');
    const qb = row.findAll('q-btn');
    expect(qb.find((b) => b.classList.contains('on'))!.dataset.q).toBe('low');
    qb.find((b) => b.dataset.q === 'mid')!.dispatch('click');
    expect(picked).toEqual(['mid']);
    expect(panel.classList.contains('on')).toBe(true);
    hud.setQuality('high');
    expect(qb.find((b) => b.classList.contains('on'))!.dataset.q).toBe('high');
    const pe = panel.findAll('t-menu-item').find((i) => i.dataset.code === 'perf')!;
    expect(pe.textContent).toBe('性能表示');
    pe.dispatch('click');
    expect(perf).toBe(1);
    expect(panel.classList.contains('on')).toBe(false);
    hud.dispose();
  });

  it('rotating the phone or losing focus lets go of the stick and the cast', () => {
    const { root, slots, inp } = mount();
    down(root.find('t-pad')!, 1, 100, 300);
    move(1, 100, 300 - STICK_RADIUS);
    down(slots.children[0], 2);
    fireWin('orientationchange');
    expect(inp.calls.slice(-3)).toEqual([['press', 'KeyW', false], ['cast', false], ['releaseAll']]);
    expect(root.find('t-stick')!.classList.contains('on')).toBe(false);
    // the stick's old pointer no longer moves anything
    inp.calls.length = 0;
    move(1, 100, 300 + STICK_RADIUS);
    up(2);
    expect(inp.calls).toEqual([]);
    down(root.find('t-pad')!, 3, 100, 300);
    move(3, 100, 300 - STICK_RADIUS);
    fireWin('blur');
    expect(inp.held.size).toBe(0);
  });

  it('dispose takes the HUD and its document listeners away and gives the bars back', () => {
    const { hud, root, slots, acts, inp, slotHost, actHost } = mount();
    expect(slots.parent?.className).toContain('t-slots');
    expect(acts.parent?.className).toContain('t-acts');
    hud.dispose();
    expect(root.parent).toBeNull();
    expect(slots.parent).toBe(slotHost);
    expect(acts.parent).toBe(actHost);
    inp.calls.length = 0;
    move(1, 0, 0);
    up(1);
    expect(inp.calls).toEqual([]);
  });
});

describe('touchLayerOverPlates', () => {
  it('sits above the plates and floats and under the regions, in a real CombatHud root', async () => {
    const { CombatHud } = await import('../hud/combat');
    const { defaultLoadout } = await import('../master');
    const asHtml = doc.body as unknown as HTMLElement;
    const hud = new CombatHud(asHtml, defaultLoadout('vanguard'), 8, { family: 'styles', id: 'vanguard', label: 'x' }, () => {});
    // a name plate and a construction plate made before and after the touch HUD
    hud.plate(1, 'ナギ', 1, 50, 100, 700, 300, true);
    const touch = new TouchHud(hud.root, fakeInput() as never, { onMenu: () => {}, slots: hud.slotsEl });
    hud.plate(2, 'A防衛塔 建築中', 0, 1, 10, 760, 320, true, 'bplate');
    const kids = (hud.root as unknown as FakeEl).children;
    const at = (cls: string) => kids.findIndex((c) => c.classList.contains(cls));
    const layer = kids.indexOf(touch.root as unknown as FakeEl);
    expect(at('plates')).toBeGreaterThanOrEqual(0);
    expect(layer).toBeGreaterThan(at('plates'));
    expect(layer).toBeGreaterThan(at('floats'));
    expect(layer).toBeLessThan(at('hud-region'));
    // every plate stays inside the plates layer (drawn under the controls)
    const plates = kids[at('plates')];
    expect(plates.children.length).toBe(2);
    // the cluster, the ≡ button and menu, build confirm and the pad all live in that one layer
    const root = touch.root as unknown as FakeEl;
    for (const c of ['t-pad', 't-cluster', 't-menu-btn', 't-menu', 'build-confirm']) expect(root.find(c), c).toBeDefined();
    expect(root.children[0].classList.contains('t-pad')).toBe(true);
    touch.dispose();
  });

  it('goes first when the parent has no world layer', () => {
    const p = doc.createElement('div');
    const other = doc.createElement('div');
    other.className = 'hud-region';
    p.appendChild(other);
    const t = new TouchHud(p as unknown as HTMLElement, fakeInput() as never, { onMenu: () => {} });
    expect(p.children[0]).toBe(t.root as unknown as FakeEl);
  });

  it('the world layers carry no z-index (DOM order decides) and the touch layer none either', () => {
    const style = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    const kit = readFileSync(new URL('../ui/kit.css', import.meta.url), 'utf8');
    const rule = (css: string, sel: string) => css.split('\n').filter((l) => l.startsWith(sel))[0] ?? '';
    expect(rule(style, '.floats, .plates')).not.toMatch(/z-index/);
    expect(rule(kit, '.touch-hud {')).not.toMatch(/z-index/);
  });
});

describe('touchLabelsBacked', () => {
  it('the action labels in the touch cluster have a solid backing (no plate text shows through)', () => {
    const kit = readFileSync(new URL('../ui/kit.css', import.meta.url), 'utf8');
    const rule = kit.split('\n').find((l) => l.startsWith('.t-acts .act-lbl {')) ?? '';
    expect(rule).toMatch(/background:\s*rgba\(14, 12, 18, 0\.[6-9]\d*\)/);
  });
});

describe('town touch controls (same stick and look, no ≡ menu, tap on the view)', () => {
  const townHud = (onTap?: (x: number, y: number) => void) => {
    const inp = fakeInput();
    const hud = new TouchHud(doc.body as unknown as HTMLElement, inp as never, { menu: false, onTap });
    return { hud, inp, root: hud.root as unknown as FakeEl };
  };

  it('menu: false draws no ≡ button and no menu; the stick and the jump / step / crouch bar stay', () => {
    const { root, inp } = townHud();
    expect(root.find('t-menu-btn')).toBeUndefined();
    expect(root.find('t-menu')).toBeUndefined();
    expect(root.find('t-jump')).toBeDefined();
    down(root.find('t-pad')!, 1, 100, 300);
    move(1, 100, 300 - STICK_RADIUS);
    expect(inp.calls).toContainEqual(['press', 'KeyW', true]);
  });

  it('a short tap on the camera side calls onTap where it landed; a drag turns the camera and is no tap', () => {
    const taps: [number, number][] = [];
    const { root, inp } = townHud((x, y) => taps.push([x, y]));
    const pad = root.find('t-pad')!;
    down(pad, 3, 700, 200);
    move(3, 703, 202);
    up(3);
    expect(taps).toEqual([[700, 200]]);
    down(pad, 4, 700, 200);
    move(4, 760, 200);
    up(4);
    expect(taps).toHaveLength(1);
    expect(inp.calls).toContainEqual(['look', 60, 0]);
    // a cancelled touch is no tap either
    down(pad, 5, 650, 150);
    up(5, 'pointercancel');
    expect(taps).toHaveLength(1);
  });

  it('in the town HUD it sits above the town plates (th-plates) as well', () => {
    const p = doc.createElement('div');
    for (const c of ['th-plates', 'th-cross', 'hud-region']) {
      const e = doc.createElement('div');
      e.className = c;
      p.appendChild(e);
    }
    const t = new TouchHud(p as unknown as HTMLElement, fakeInput() as never, { menu: false });
    expect(p.children.map((c) => c.className)).toEqual(['th-plates', 'touch-hud', 'th-cross', 'hud-region']);
    t.dispose();
  });
});
