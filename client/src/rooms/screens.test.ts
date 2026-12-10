import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDoc, type FakeEl } from '../fakedom';
import { type MenuActions, type MenuModel, backdrop, loadingScreen, logo, menuScreen, titleScreen } from './screens';

const g = globalThis as { document?: unknown; matchMedia?: unknown };
let doc: FakeDoc;
let wasDoc: unknown;
let wasMM: unknown;
const H = (e: FakeEl) => e as unknown as HTMLElement;
const F = (e: unknown) => e as FakeEl;
const reduced = (on: boolean) => {
  g.matchMedia = (q: string) => ({ matches: on && q.includes('prefers-reduced-motion') });
};

beforeEach(() => {
  wasDoc = g.document;
  wasMM = g.matchMedia;
  doc = new FakeDoc();
  g.document = doc;
  reduced(false);
});
afterEach(() => {
  g.document = wasDoc;
  g.matchMedia = wasMM;
});

describe('title screen', () => {
  it('calls onStart once, on a click then a key', () => {
    let n = 0;
    const t = F(titleScreen(H(doc.body), () => n++));
    t.dispatch('click');
    doc.dispatch('keydown', { key: 'Enter' });
    expect(n).toBe(1);
  });
  it('a key alone starts it too', () => {
    let n = 0;
    titleScreen(H(doc.body), () => n++);
    doc.dispatch('keydown', { key: 'a' });
    doc.dispatch('keydown', { key: 'b' });
    expect(n).toBe(1);
  });
  it('a title taken off the page (rebuilt) no longer answers keys', () => {
    let n = 0;
    titleScreen(H(doc.body), () => n++);
    doc.body.replaceChildren();
    doc.dispatch('keydown', { key: 'a' });
    expect(n).toBe(0);
  });
  it("its start line is not the room's 開始 button class", () => {
    const t = F(titleScreen(H(doc.body), () => {}));
    expect(t.find('rm-start')).toBeUndefined();
    expect(t.find('rm-title-start')?.textContent).toBe('クリックではじめる');
  });
  it('shows the logo and the start line', () => {
    const t = F(titleScreen(H(doc.body), () => {}));
    expect(t.textContent).toContain('Realmline');
    expect(t.textContent).toContain('クリックではじめる');
  });
  it('a touch page says タップではじめる', () => {
    doc.documentElement.setAttribute('data-input', 'touch');
    try {
      const t = F(titleScreen(H(doc.body), () => {}));
      expect(t.find('rm-title-start')?.textContent).toBe('タップではじめる');
    } finally {
      doc.documentElement.setAttribute('data-input', 'pc');
    }
  });
});

describe('logo', () => {
  it('the typeset name and its reading, without 仮称', () => {
    const l = F(logo(H(doc.body)));
    expect(l.classList.contains('rm-logo')).toBe(true);
    expect(l.find('rm-logo-text')?.textContent).toBe('Realmline');
    expect(l.find('rm-logo-kana')?.textContent).toBe('レルムライン');
    expect(l.textContent).not.toContain('仮称');
  });
});

describe('backdrop', () => {
  it('no picture yet: a gradient, no <img>', () => {
    const b = F(backdrop(H(doc.body), null, 'dim'));
    expect(b.all().some((e) => e.tagName === 'IMG')).toBe(false);
    expect(b.style.backgroundImage).toContain('gradient');
    expect(b.classList.contains('dim')).toBe(true);
  });
  it('a picture goes over the gradient (shown while it loads)', () => {
    const b = F(backdrop(H(doc.body), 'art/key.webp', 'sharp'));
    expect(b.style.backgroundImage).toMatch(/^url\("art\/key\.webp"\), .*gradient/);
  });
  it('reduced motion: no pointer listener for the parallax', () => {
    reduced(true);
    const spy = vi.spyOn(doc, 'addEventListener');
    backdrop(H(doc.body), null, 'sharp');
    expect(spy.mock.calls.filter(([t]) => t === 'pointermove' || t === 'mousemove')).toHaveLength(0);
  });
  it('parallax: one pointer listener per document, however many backdrops', () => {
    const spy = vi.spyOn(doc, 'addEventListener');
    backdrop(H(doc.body), null, 'sharp');
    backdrop(H(doc.body), null, 'dim');
    expect(spy.mock.calls.filter(([t]) => t === 'pointermove')).toHaveLength(1);
    doc.dispatch('pointermove', { clientX: 0, clientY: 0 });
    const px = parseFloat(doc.documentElement.style['--rm-px'] ?? '0');
    expect(Math.abs(px)).toBeLessThanOrEqual(12);
  });
  it('no backdrop on the page (a war runs): the pointer writes nothing', () => {
    backdrop(H(doc.body), null, 'sharp');
    doc.body.replaceChildren();
    doc.dispatch('pointermove', { clientX: 5, clientY: 5 });
    expect(doc.documentElement.style['--rm-px']).toBeUndefined();
  });
});

describe('main menu', () => {
  const model = (over: Partial<MenuModel> = {}): MenuModel => ({
    name: 'ペコ', style: 'guardian', connected: true, tutorialBig: false, tutorial: true, range: true, notice: '', ...over,
  });
  const acts = () => {
    const calls: string[] = [];
    const a: MenuActions = {
      rejoin: () => calls.push('rejoin'), war: () => calls.push('war'), range: () => calls.push('range'),
      tutorial: () => calls.push('tutorial'), settings: () => calls.push('settings'), rename: () => calls.push('rename'),
    };
    return { a, calls };
  };
  const cards = (m: FakeEl) => m.findAll('rm-card');

  it('three cards in order: 戦争に出る / 練習場 / チュートリアル, each calling its action', () => {
    const { a, calls } = acts();
    const m = F(menuScreen(H(doc.body), model(), a));
    const cs = cards(m);
    expect(cs.map((c) => c.find('rm-card-title')?.textContent)).toEqual(['戦争に出る', '練習場', 'チュートリアル']);
    for (const c of cs) c.dispatch('click');
    expect(calls).toEqual(['war', 'range', 'tutorial']);
    expect(m.find('rm-rejoin')).toBeUndefined();
  });

  it('a war to go back to: 「戦いに戻る」 first', () => {
    const { a, calls } = acts();
    const m = F(menuScreen(H(doc.body), model({ rejoin: { label: 'みんなの部屋' } }), a));
    const all = m.find('rm-menu-body')!.all().filter((e) => e.tagName === 'BUTTON');
    expect(all[0].classList.contains('rm-rejoin')).toBe(true);
    expect(all[0].textContent).toContain('戦いに戻る');
    expect(all[0].textContent).toContain('みんなの部屋');
    all[0].dispatch('click');
    expect(calls).toEqual(['rejoin']);
  });

  it('not connected: the server cards are disabled and 接続中… shows', () => {
    const { a, calls } = acts();
    const m = F(menuScreen(H(doc.body), model({ connected: false, rejoin: { label: 'x' } }), a));
    for (const c of cards(m)) expect(c.disabled).toBe(true);
    expect(m.find('rm-rejoin')!.disabled).toBe(true);
    expect(m.textContent).toContain('接続中…');
    for (const c of cards(m)) c.dispatch('click');
    expect(calls).toEqual([]);
    // settings and the name still work
    m.find('rm-menu-settings')!.dispatch('click');
    expect(calls).toEqual(['settings']);
  });

  it('connected: no 接続中…', () => {
    const m = F(menuScreen(H(doc.body), model(), acts().a));
    expect(m.textContent).not.toContain('接続中…');
  });

  it('first time: the tutorial card stands out', () => {
    const hot = F(menuScreen(H(doc.body), model({ tutorialBig: true }), acts().a));
    expect(hot.find('rm-card-tutorial')!.classList.contains('rm-card-hot')).toBe(true);
    const calm = F(menuScreen(H(doc.body), model(), acts().a));
    expect(calm.find('rm-card-tutorial')!.classList.contains('rm-card-hot')).toBe(false);
  });

  it('no range / tutorial offered: their cards are hidden', () => {
    const m = F(menuScreen(H(doc.body), model({ range: false, tutorial: false }), acts().a));
    expect(cards(m).map((c) => c.find('rm-card-title')?.textContent)).toEqual(['戦争に出る']);
  });

  it('the header: name, style and 名前を変える', () => {
    const { a, calls } = acts();
    const m = F(menuScreen(H(doc.body), model(), a));
    const head = m.find('rm-menu-head')!;
    expect(head.textContent).toContain('ペコ');
    expect(head.textContent).toContain('盾衛士');
    const link = m.all().find((e) => e.textContent === '名前を変える')!;
    link.dispatch('click');
    expect(calls).toEqual(['rename']);
  });

  it('a notice shows', () => {
    expect(F(menuScreen(H(doc.body), model(), acts().a)).find('rm-notice')).toBeUndefined();
    const m = F(menuScreen(H(doc.body), model({ notice: '練習場から戻りました' }), acts().a));
    expect(m.find('rm-notice')?.textContent).toBe('練習場から戻りました');
  });
});

describe('loading screen', () => {
  it('shows what loads and the tip, then fades out and goes', () => {
    vi.useFakeTimers();
    try {
      const l = loadingScreen(H(doc.body), 'range', '左クリックを押しっぱなしで連続攻撃');
      const node = doc.body.find('rm-loading')!;
      expect(node.textContent).toContain('練習場');
      expect(node.textContent).toContain('左クリックを押しっぱなしで連続攻撃');
      l.close();
      l.close(); // twice is harmless
      expect(node.classList.contains('out')).toBe(true);
      expect(doc.body.find('rm-loading')).toBeDefined();
      vi.advanceTimersByTime(260);
      expect(doc.body.find('rm-loading')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
  it('names each kind', () => {
    expect(doc.body.children.length).toBe(0);
    loadingScreen(H(doc.body), 'war', 't');
    loadingScreen(H(doc.body), 'tutorial', 't');
    const all = doc.body.findAll('rm-loading').map((e) => e.textContent);
    expect(all[0]).toContain('戦場');
    expect(all[1]).toContain('チュートリアル');
  });
});
