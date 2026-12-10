import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeDoc, type FakeEl } from '../fakedom';
import { FRAMES, closeX, flagEl, gauge, installKit, kitButton, panel, uiScale } from './kit';

describe('kit', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  let doc: FakeDoc;
  beforeAll(() => { doc = new FakeDoc(); g.document = doc; });
  afterAll(() => { g.document = was; });
  const host = () => doc.createElement('div') as FakeEl;
  const H = (e: FakeEl) => e as unknown as HTMLElement;
  const F = (e: unknown) => e as FakeEl;

  it('closeX: a ✕ button (.k-x, 閉じる for screen readers) that runs the close path once per tap', () => {
    const h = host();
    let n = 0;
    const b = F(closeX(H(h), () => n++));
    expect(b.tagName).toBe('BUTTON');
    expect(b.classList.contains('k-x')).toBe(true);
    expect(b.textContent).toBe('✕');
    expect(b.getAttribute('aria-label')).toBe('閉じる');
    expect(b.type).toBe('button');
    b.dispatch('click');
    expect(n).toBe(1);
  });

  it('uiScale', () => {
    expect(uiScale(1280, 720)).toBe(1);
    expect(uiScale(1920, 1080)).toBe(1.5);
    expect(uiScale(2560, 1440)).toBe(2);
    expect(uiScale(1366, 768)).toBe(1);
    expect(uiScale(1024, 576)).toBe(0.75);
    expect(uiScale(2560, 1080)).toBe(1.5);
    expect(uiScale(7680, 4320)).toBe(3);
    expect(uiScale(320, 200)).toBe(0.75);
  });

  it('installKit sets frame urls', () => {
    const got = new Map<string, string>();
    installKit({ setProperty: (k: string, v: string | null) => void got.set(k, v ?? '') }, './');
    expect(got.get('--frame-panel')).toBe('url("./ui/frames/panel.webp")');
    expect(got.get('--frame-slot')).toBe('url("./ui/frames/slot.webp")');
    // batch 3 frame variants: each part has its own image
    expect(got.get('--frame-button')).toBe('url("./ui/frames/button.webp")');
    expect(got.get('--frame-button-pressed')).toBe('url("./ui/frames/button_pressed.webp")');
    expect(got.get('--frame-tab')).toBe('url("./ui/frames/tab.webp")');
    expect(got.get('--frame-tab-on')).toBe('url("./ui/frames/tab_on.webp")');
    expect(got.get('--frame-tooltip')).toBe('url("./ui/frames/tooltip.webp")');
    for (const k of Object.keys(FRAMES)) expect(got.has(`--frame-${k}`)).toBe(true);
    for (const k of ['--flag-0', '--flag-1']) {
      expect(got.get(k)!.startsWith('url("data:image/svg+xml,')).toBe(true);
      // a data-URL SVG only renders with its namespace; quotes stay encoded so url("…") is not cut short
      expect(decodeURIComponent(got.get(k)!.slice(24, -2))).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(got.get(k)!.slice(5, -2)).not.toContain('"');
    }
  });

  it('installKit resolves frame urls against the page (a relative url in a variable resolves against the built stylesheet)', () => {
    const got = new Map<string, string>();
    installKit({ setProperty: (k: string, v: string | null) => void got.set(k, v ?? '') }, './', 'http://localhost:8150/?debug');
    expect(got.get('--frame-panel')).toBe('url("http://localhost:8150/ui/frames/panel.webp")');
    expect(got.get('--frame-slot')).toBe('url("http://localhost:8150/ui/frames/slot.webp")');
  });

  it('kitButton carries the key label', () => {
    const p = host();
    const b = F(kitButton(H(p), '建築', 'ghost', 'B'));
    expect(b.tagName).toBe('BUTTON');
    expect(b.textContent).toContain('建築');
    expect(b.textContent).toContain('B');
    expect(b.classList.contains('k-btn')).toBe(true);
    expect(b.classList.contains('k-ghost')).toBe(true);
    expect(b.find('k-key')!.textContent).toBe('B');
    const plain = F(kitButton(H(p), '閉じる'));
    expect(plain.classList.contains('k-primary')).toBe(true);
    expect(plain.find('k-key')).toBeUndefined();
    expect(p.children).toHaveLength(2);
  });

  it('panel, gauge and flag build plain-text markup', () => {
    const p = host();
    const t = panel(H(p), 'shop', '<b>x</b>');
    expect(F(t.root).className).toBe('k-panel shop');
    expect(F(t.root).find('k-title')!.textContent).toBe('<b>x</b>');
    expect(F(t.body).parent).toBe(F(t.root));
    expect(F(panel(H(p), 'bare').root).find('k-title')).toBeUndefined();
    const gg = gauge(H(p), 'hp', 'HP');
    expect(F(gg.root).classList.contains('k-gauge')).toBe(true);
    expect(F(gg.root).classList.contains('hp')).toBe(true);
    expect(F(gg.root).textContent).toBe('HP');
    for (const e of [gg.fill, gg.trail, gg.num]) expect(F(gg.root).all()).toContain(F(e));
    const f = F(flagEl(H(p), 1));
    expect(f.tagName).toBe('SPAN');
    expect(f.className).toBe('tflag team1');
  });
});
