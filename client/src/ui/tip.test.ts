import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDoc, type FakeEl } from '../fakedom';
import { TIP_DELAY_MS, TIP_LONG_PRESS_MS, TIP_TOUCH_KEEP_MS, installTips, kitTip, tipTarget } from './tip';

describe('kit tooltip', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  let doc: FakeDoc;
  beforeEach(() => {
    doc = new FakeDoc();
    g.document = doc;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    g.document = was;
  });
  const H = (e: FakeEl) => e as unknown as HTMLElement;
  const box = () => doc.body.find('k-hover');

  it('kitTip writes data-tip (no title=), and aria-label when it is the only name', () => {
    const a = doc.createElement('button');
    kitTip(H(a), '向きを変える', true);
    expect(a.dataset.tip).toBe('向きを変える');
    expect(a.getAttribute('aria-label')).toBe('向きを変える');
    expect(a.title).toBe('');
    const b = doc.createElement('span');
    kitTip(H(b), '採掘');
    expect(b.getAttribute('aria-label')).toBeNull();
    kitTip(H(b), '');
    expect(b.dataset.tip).toBeUndefined();
  });

  it('tipTarget finds the nearest tipped ancestor and takes a stray title= over', () => {
    const outer = doc.createElement('div');
    const inner = doc.createElement('span');
    outer.appendChild(inner);
    kitTip(H(outer), 'outer');
    expect(tipTarget(inner)).toBe(outer);
    const t = doc.createElement('button');
    t.title = '設定（H・Esc）';
    expect(tipTarget(t)).toBe(t);
    expect(t.title).toBe('');
    expect(t.dataset.tip).toBe('設定（H・Esc）');
    expect(t.getAttribute('aria-label')).toBe('設定（H・Esc）');
  });

  it('shows the box near the pointer after the rest; hides it on leave and on a press', () => {
    installTips(doc as unknown as Document);
    const b = doc.createElement('button');
    doc.body.appendChild(b);
    kitTip(H(b), '出撃');
    doc.dispatch('pointerover', { target: b, pointerType: 'mouse', clientX: 100, clientY: 50 });
    vi.advanceTimersByTime(TIP_DELAY_MS - 10);
    expect(box()).toBeUndefined();
    vi.advanceTimersByTime(20);
    expect(box()!.textContent).toBe('出撃');
    expect(box()!.classList.contains('k-tip')).toBe(true);
    expect(box()!.style.display).toBe('');
    expect(box()!.style.left).toBe('114px');
    expect(box()!.style.top).toBe('70px');
    doc.dispatch('pointerout', { target: b, relatedTarget: doc.body });
    expect(box()!.style.display).toBe('none');
    doc.dispatch('pointerover', { target: b, pointerType: 'mouse', clientX: 100, clientY: 50 });
    vi.advanceTimersByTime(TIP_DELAY_MS);
    expect(box()!.style.display).toBe('');
    doc.dispatch('pointerdown', { target: b });
    expect(box()!.style.display).toBe('none');
  });

  it('a leave before the rest shows nothing; touch never shows one', () => {
    installTips(doc as unknown as Document);
    const b = doc.createElement('button');
    doc.body.appendChild(b);
    kitTip(H(b), 'x');
    doc.dispatch('pointerover', { target: b, pointerType: 'mouse' });
    doc.dispatch('pointerout', { target: b, relatedTarget: null });
    vi.advanceTimersByTime(TIP_DELAY_MS * 2);
    expect(box()).toBeUndefined();
    doc.dispatch('pointerover', { target: b, pointerType: 'touch' });
    vi.advanceTimersByTime(TIP_DELAY_MS * 2);
    expect(box()).toBeUndefined();
  });

  it('touch: a long press shows the box above the finger, kept after the lift, and that lift is no tap', () => {
    installTips(doc as unknown as Document);
    const b = doc.createElement('button');
    doc.body.appendChild(b);
    kitTip(H(b), 'UDP が通らない回線向け');
    const down = { target: b, pointerType: 'touch', clientX: 200, clientY: 200 };
    // a short tap: nothing, and its click goes through
    doc.dispatch('pointerdown', down);
    vi.advanceTimersByTime(100);
    doc.dispatch('pointerup', down);
    let stopped = 0;
    const click = () => doc.dispatch('click', { target: b, preventDefault: () => stopped++, stopPropagation: () => {} });
    click();
    expect(stopped).toBe(0);
    vi.advanceTimersByTime(TIP_LONG_PRESS_MS * 2);
    expect(box()).toBeUndefined();
    // a finger that slides away (a scroll): nothing
    doc.dispatch('pointerdown', down);
    doc.dispatch('pointermove', { ...down, clientY: 240 });
    vi.advanceTimersByTime(TIP_LONG_PRESS_MS * 2);
    expect(box()).toBeUndefined();
    doc.dispatch('pointerup', down);
    // held: the box, above the finger
    doc.dispatch('pointerdown', down);
    vi.advanceTimersByTime(TIP_LONG_PRESS_MS + 10);
    expect(box()!.textContent).toBe('UDP が通らない回線向け');
    expect(box()!.style.display).toBe('');
    expect(parseFloat(box()!.style.top)).toBeLessThan(200);
    doc.dispatch('pointerup', down);
    doc.dispatch('pointerout', { target: b, pointerType: 'touch', relatedTarget: null });
    click();
    expect(stopped).toBe(1);
    expect(box()!.style.display).toBe('');
    vi.advanceTimersByTime(TIP_TOUCH_KEEP_MS + 10);
    expect(box()!.style.display).toBe('none');
    // the next tap is a tap
    doc.dispatch('pointerdown', down);
    doc.dispatch('pointerup', down);
    click();
    expect(stopped).toBe(1);
  });
});

describe('installGameChrome', () => {
  it('blocks the right-click menu and drag ghosts outside text fields', async () => {
    const { installGameChrome } = await import('./native');
    const doc = new FakeDoc();
    installGameChrome(doc as unknown as Document);
    let n = 0;
    const ev = (target: unknown) => ({ target, preventDefault: () => n++ });
    doc.dispatch('contextmenu', ev(doc.createElement('div')));
    doc.dispatch('dragstart', ev(doc.createElement('img')));
    expect(n).toBe(2);
    doc.dispatch('contextmenu', ev(doc.createElement('input')));
    expect(n).toBe(2);
  });
});
