import { describe, expect, it } from 'vitest';
import { TUT_DONE_KEY, markTutorial, tutorialBackNotice, tutorialCard, tutorialDone } from './flag';

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe('tutorial flag', () => {
  it('starts not done, set by a finish or a quit; a quit never overwrites a finish', () => {
    const s = mem();
    expect(tutorialDone(s)).toBe(false);
    markTutorial('quit', s);
    expect(tutorialDone(s)).toBe(true);
    expect(s.m.get(TUT_DONE_KEY)).toBe('quit');
    markTutorial('done', s);
    markTutorial('quit', s);
    expect(s.m.get(TUT_DONE_KEY)).toBe('done');
  });

  it('survives storage that throws or is missing', () => {
    const bad = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
    expect(tutorialDone(bad)).toBe(false);
    expect(() => markTutorial('done', bad)).not.toThrow();
    expect(tutorialDone(null)).toBe(false);
  });

  it('the lobby card is big for a first-timer, a small button after', () => {
    expect(tutorialCard(false)).toMatchObject({ big: true, title: 'はじめての方へ　チュートリアル', button: 'チュートリアルをはじめる' });
    expect(tutorialCard(true)).toMatchObject({ big: false, button: 'チュートリアル' });
    expect(tutorialBackNotice('done')).toContain('チュートリアルを終えました');
    expect(tutorialBackNotice('error', '切れました')).toContain('切れました');
  });
});
