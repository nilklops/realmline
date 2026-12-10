import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeDoc, type FakeEl } from '../fakedom';
import { HOME_SCREEN_TEXT, LANDSCAPE_TEXT, OrientHint, enterLandscape, isAndroid, isIOS, landscapeOnTouch, needsLandscapeHint } from './orient';

describe('needsLandscapeHint', () => {
  it.each([
    // w, h, touch → hint
    [390, 844, true, true], // phone held upright
    [844, 390, true, false], // phone in landscape
    [430, 932, true, true],
    [932, 430, true, false],
    [600, 600, true, false], // square: playable
    [390, 844, false, false], // a narrow PC window is never told to rotate
    [1280, 720, false, false],
    [768, 1024, true, true], // a tablet upright too
  ])('%i×%i touch=%s → %s', (w, h, touch, want) => {
    expect(needsLandscapeHint(w, h, touch)).toBe(want);
  });
});

describe('platform', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Mobile/15E148 Safari/604.1';
  const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
  it('tells iOS (an iPad says Macintosh but has touch points) and Android apart', () => {
    expect(isIOS(IPHONE, 5)).toBe(true);
    expect(isIOS(IPAD, 5)).toBe(true);
    expect(isIOS(IPAD, 0)).toBe(false); // a real Mac
    expect(isIOS(ANDROID, 5)).toBe(false);
    expect(isAndroid(ANDROID)).toBe(true);
    expect(isAndroid(IPHONE)).toBe(false);
  });
});

describe('OrientHint', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  let doc: FakeDoc;
  beforeAll(() => { doc = new FakeDoc(); g.document = doc; });
  afterAll(() => { g.document = was; });

  it('shows 「横向きにしてください」 only in portrait on a touch screen', () => {
    const h = new OrientHint(doc.body as unknown as HTMLElement, { ios: false, standalone: false });
    const root = h.root as unknown as FakeEl;
    expect(root.textContent).toContain(LANDSCAPE_TEXT);
    expect(root.textContent).not.toContain(HOME_SCREEN_TEXT);
    h.update(390, 844, true);
    expect(root.classList.contains('on')).toBe(true);
    h.update(844, 390, true);
    expect(root.classList.contains('on')).toBe(false);
    h.update(390, 844, false);
    expect(root.classList.contains('on')).toBe(false);
  });

  it('on iOS (not yet a home-screen app) recommends adding it to the home screen', () => {
    const ios = new OrientHint(doc.body as unknown as HTMLElement, { ios: true, standalone: false });
    expect((ios.root as unknown as FakeEl).textContent).toContain(HOME_SCREEN_TEXT);
    expect(HOME_SCREEN_TEXT).toMatch(/ホーム画面に追加/);
    const app = new OrientHint(doc.body as unknown as HTMLElement, { ios: true, standalone: true });
    expect((app.root as unknown as FakeEl).textContent).not.toContain(HOME_SCREEN_TEXT);
  });
});

describe('enterLandscape', () => {
  it('asks for fullscreen, then locks the orientation to landscape', async () => {
    const calls: string[] = [];
    await enterLandscape(
      { requestFullscreen: async () => void calls.push('fullscreen') },
      { lock: async (o: string) => void calls.push(`lock ${o}`) },
    );
    expect(calls).toEqual(['fullscreen', 'lock landscape']);
  });

  it('ignores every refusal (thrown or rejected) and missing APIs', async () => {
    const calls: string[] = [];
    await expect(enterLandscape(
      { requestFullscreen: () => Promise.reject(new Error('denied')) },
      { lock: () => { calls.push('lock'); throw new Error('NotSupportedError'); } },
    )).resolves.toBeUndefined();
    expect(calls).toEqual(['lock']);
    await expect(enterLandscape({ requestFullscreen: () => { throw new TypeError('no'); } }, { lock: () => Promise.reject(new Error('x')) })).resolves.toBeUndefined();
    await expect(enterLandscape({}, undefined)).resolves.toBeUndefined();
  });

  it('landscapeOnTouch: the end of a touch (pointerup, a user activation) goes fullscreen + landscape whenever the page is not fullscreen; a mouse does not', async () => {
    type Ev = { pointerType?: string };
    const ls = new Map<string, (e: Ev) => void>();
    const target = {
      addEventListener: (t: string, f: (e: Ev) => void) => void ls.set(t, f),
      removeEventListener: (t: string) => void ls.delete(t),
    };
    let n = 0;
    let full = false;
    const off = landscapeOnTouch(target, () => full, { requestFullscreen: async () => { n++; full = true; } }, undefined);
    ls.get('pointerup')!({ pointerType: 'mouse' });
    expect(n).toBe(0);
    ls.get('pointerup')!({ pointerType: 'touch' }); // the first tap: in the town or the war alike
    await Promise.resolve();
    expect(n).toBe(1);
    ls.get('pointerup')!({ pointerType: 'touch' }); // already fullscreen: nothing
    await Promise.resolve();
    expect(n).toBe(1);
    full = false; // the player left fullscreen (back gesture), or the browser dropped it
    ls.get('pointerup')!({ pointerType: 'touch' });
    await Promise.resolve();
    expect(n).toBe(2);
    off();
    expect(ls.has('pointerup')).toBe(false);
  });
});
