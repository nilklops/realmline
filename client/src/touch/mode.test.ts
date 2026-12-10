import { describe, expect, it } from 'vitest';
import { applyInputMode, touchMode } from './mode';

type Env = Parameters<typeof touchMode>[0];
const env = (o: Partial<Env>): Env => ({ setting: 'auto', coarse: false, fine: false, sawTouch: false, ...o });

describe('touchMode', () => {
  it('auto: a phone (coarse, not fine) is touch', () => expect(touchMode(env({ coarse: true }))).toBe(true));
  it('auto: a PC (fine) is pc', () => expect(touchMode(env({ fine: true }))).toBe(false));
  it('auto: a first touch switches a non-fine device to touch', () => expect(touchMode(env({ sawTouch: true }))).toBe(true));
  it('auto: a touch-screen PC (coarse && fine) keeps the PC UI, even after a touch', () => {
    expect(touchMode(env({ coarse: true, fine: true }))).toBe(false);
    expect(touchMode(env({ coarse: true, fine: true, sawTouch: true }))).toBe(false);
  });
  it('auto: nothing known is pc', () => expect(touchMode(env({}))).toBe(false));

  it('setting overrides everything', () => {
    for (const coarse of [false, true])
      for (const fine of [false, true])
        for (const sawTouch of [false, true]) {
          expect(touchMode({ setting: 'pc', coarse, fine, sawTouch })).toBe(false);
          expect(touchMode({ setting: 'touch', coarse, fine, sawTouch })).toBe(true);
        }
  });
});

describe('applyInputMode', () => {
  it('sets data-input on <html>', () => {
    const attrs: Record<string, string> = {};
    const doc = { documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) } } as unknown as Document;
    applyInputMode(doc, true);
    expect(attrs['data-input']).toBe('touch');
    applyInputMode(doc, false);
    expect(attrs['data-input']).toBe('pc');
  });
});

describe('inputSetting', () => {
  it('reads ryoiki.input, auto when unset, unknown or blocked', async () => {
    const { inputSetting } = await import('./mode');
    expect(inputSetting((k) => (k === 'ryoiki.input' ? 'touch' : null))).toBe('touch');
    expect(inputSetting(() => 'pc')).toBe('pc');
    expect(inputSetting(() => null)).toBe('auto');
    expect(inputSetting(() => 'phone')).toBe('auto');
    expect(inputSetting(() => { throw new Error('denied'); })).toBe('auto');
  });
});

describe('pressWord', () => {
  it('タップ on a touch page, クリック otherwise', async () => {
    const { pressWord } = await import('./mode');
    const page = (v: string | null) => ({ documentElement: { getAttribute: () => v } });
    expect(pressWord(page('touch'))).toBe('タップ');
    expect(pressWord(page('pc'))).toBe('クリック');
    expect(pressWord(page(null))).toBe('クリック');
    expect(pressWord(undefined)).toBe('クリック');
  });
});
