import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeDoc, type FakeEl } from '../fakedom';
import { fitList, kitSelect } from './select';

const OPTS = [
  { value: 'vale', label: '谷' },
  { value: 'ridge', label: '尾根' },
  { value: 'ford', label: '浅瀬' },
];

describe('kitSelect', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  let doc: FakeDoc;
  beforeAll(() => { doc = new FakeDoc(); g.document = doc; });
  afterAll(() => { g.document = was; });
  const rig = (value = 'ridge') => {
    const changes: string[] = [];
    const s = kitSelect(doc.body as unknown as HTMLElement, OPTS, value, (v) => changes.push(v), 'rm-select');
    const root = s.root as unknown as FakeEl;
    const btn = s.button as unknown as FakeEl;
    const key = (k: string) => {
      let prevented = false;
      btn.dispatch('keydown', { key: k, preventDefault: () => { prevented = true; } });
      return prevented;
    };
    const list = () => root.find('k-select-list');
    const hi = () => list()!.children.findIndex((c) => c.classList.contains('hi'));
    return { s, root, btn, key, list, hi, changes };
  };

  it('a button (not a <select>) showing the value; a click opens a framed list of the options, the current one marked', () => {
    const r = rig();
    expect(r.root.tagName).toBe('DIV');
    expect(r.root.classList.contains('k-select')).toBe(true);
    expect(r.root.classList.contains('rm-select')).toBe(true);
    expect(r.btn.tagName).toBe('BUTTON');
    expect(r.root.find('k-select-lbl')!.textContent).toBe('尾根');
    expect(r.root.all().some((e) => e.tagName === 'SELECT' || e.tagName === 'OPTION')).toBe(false);
    expect(r.list()).toBeUndefined();
    r.btn.dispatch('click');
    expect(r.s.isOpen).toBe(true);
    expect(r.btn.getAttribute('aria-expanded')).toBe('true');
    expect(r.list()!.children.map((c) => c.textContent)).toEqual(['谷', '尾根', '浅瀬']);
    expect(r.list()!.children[1].classList.contains('on')).toBe(true);
    expect(r.hi()).toBe(1);
    // a click on an option picks it, closes the list and runs onChange
    r.list()!.children[2].dispatch('click');
    expect(r.changes).toEqual(['ford']);
    expect(r.s.value).toBe('ford');
    expect(r.root.find('k-select-lbl')!.textContent).toBe('浅瀬');
    expect(r.list()).toBeUndefined();
    // picking the same value again: no change event
    r.btn.dispatch('click');
    r.list()!.children[2].dispatch('click');
    expect(r.changes).toEqual(['ford']);
  });

  it('keyboard: ↓ opens, ↑/↓ move (clamped), Enter picks; Esc closes without a change', () => {
    const r = rig('vale');
    expect(r.key('ArrowDown')).toBe(true);
    expect(r.s.isOpen).toBe(true);
    expect(r.hi()).toBe(0);
    r.key('ArrowUp');
    expect(r.hi()).toBe(0);
    r.key('ArrowDown');
    r.key('ArrowDown');
    r.key('ArrowDown');
    expect(r.hi()).toBe(2);
    r.key('ArrowUp');
    expect(r.hi()).toBe(1);
    r.key('Enter');
    expect(r.changes).toEqual(['ridge']);
    expect(r.s.isOpen).toBe(false);
    expect(doc.activeElement).toBe(r.btn);
    r.key('Enter');
    expect(r.s.isOpen).toBe(true);
    r.key('ArrowDown');
    r.key('Escape');
    expect(r.s.isOpen).toBe(false);
    expect(r.changes).toEqual(['ridge']);
    r.key(' ');
    r.key('Tab');
    expect(r.s.isOpen).toBe(false);
  });

  it('a press outside closes it; a press inside does not', () => {
    const r = rig();
    const other = doc.createElement('div');
    doc.body.appendChild(other);
    r.btn.dispatch('click');
    doc.dispatch('pointerdown', { target: r.list()!.children[0] });
    expect(r.s.isOpen).toBe(true);
    doc.dispatch('pointerdown', { target: other });
    expect(r.s.isOpen).toBe(false);
    expect(r.changes).toEqual([]);
    // closed: its outside listener is gone (a later press does nothing to it)
    doc.dispatch('pointerdown', { target: other });
    expect(r.s.isOpen).toBe(false);
  });

  it('disabled: does not open; setOptions replaces the list and keeps or resets the value', () => {
    const r = rig();
    r.s.disabled = true;
    r.btn.dispatch('click');
    expect(r.s.isOpen).toBe(false);
    expect(r.root.classList.contains('disabled')).toBe(true);
    r.s.disabled = false;
    r.s.setOptions([{ value: 'ridge', label: '尾根' }, { value: 'isle', label: '島' }]);
    expect(r.s.value).toBe('ridge');
    r.s.setOptions([{ value: 'isle', label: '島' }]);
    expect(r.s.value).toBe('isle');
    expect(r.root.find('k-select-lbl')!.textContent).toBe('島');
    r.s.setOptions([]);
    r.btn.dispatch('click');
    expect(r.s.isOpen).toBe(false);
    expect(r.changes).toEqual([]);
  });

  it('an opened list stays on a short (phone) screen: under the button cut to the room there, or above it when that has more room', () => {
    const fake = (scrollHeight: number) => {
      const cls = new Set<string>();
      return { scrollHeight, style: {} as Record<string, string>, classList: { toggle: (c: string, on: boolean) => (on ? cls.add(c) : cls.delete(c)) }, cls };
    };
    const btn = (top: number, bottom: number) => ({ getBoundingClientRect: () => ({ top, bottom }) }) as unknown as HTMLElement;
    // a desktop: room enough under it, nothing changes
    let l = fake(300);
    fitList(l as unknown as HTMLElement, btn(100, 140), { innerHeight: 720 });
    expect(l.cls.has('up')).toBe(false);
    expect(l.style.maxHeight).toBeUndefined();
    // a 375 px phone, the button high: under it, cut to 217 px
    l = fake(400);
    fitList(l as unknown as HTMLElement, btn(108, 150), { innerHeight: 375 });
    expect(l.cls.has('up')).toBe(false);
    expect(l.style.maxHeight).toBe('217px');
    // the button low: above it
    l = fake(400);
    fitList(l as unknown as HTMLElement, btn(280, 320), { innerHeight: 375 });
    expect(l.cls.has('up')).toBe(true);
    expect(l.style.maxHeight).toBeUndefined();
  });
});
