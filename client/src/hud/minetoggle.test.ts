import { describe, expect, it } from 'vitest';
import { Btn } from '../predict';
import { MINE_KEY, MINE_STOP_TEXT, MineToggle, type MineCtx } from './minetoggle';

const at: MineCtx = { alive: true, summoned: false, onGround: true, node: 'live' };

/** a toggle that is mining */
const started = () => {
  const t = new MineToggle();
  expect(t.press(at)).toEqual({ on: true });
  return t;
};

describe('mining toggle', () => {
  it('starts on a press near a live node and keeps crouch held until pressed again', () => {
    const t = started();
    expect(t.on).toBe(true);
    for (let i = 0; i < 5; i++) {
      expect(t.tick(0, false, at)).toBeNull();
      expect(t.buttons(0)).toBe(Btn.Crouch);
    }
    expect(t.press(at)).toEqual({ on: false, stop: 'key' });
    expect(t.on).toBe(false);
    expect(t.buttons(0)).toBe(0);
  });

  it('holding C still works without the toggle (buttons pass through)', () => {
    const t = new MineToggle();
    expect(t.buttons(Btn.Crouch)).toBe(Btn.Crouch);
    expect(t.tick(Btn.Crouch, false, at)).toBeNull();
    expect(t.on).toBe(false);
  });

  it('refuses to start where the server would not mine', () => {
    const t = new MineToggle();
    expect(t.press({ ...at, node: null })).toEqual({ on: false, refused: 'none' });
    expect(t.press({ ...at, node: 'dry' })).toEqual({ on: false, refused: 'dry' });
    expect(t.press({ ...at, alive: false })).toEqual({ on: false, refused: 'dead' });
    expect(t.press({ ...at, summoned: true })).toEqual({ on: false, refused: 'summoned' });
    expect(t.press({ ...at, onGround: false })).toEqual({ on: false, refused: 'air' });
    expect(t.on).toBe(false);
  });

  const causes: [string, number, boolean, Partial<MineCtx>, string][] = [
    ['W', Btn.Fwd, false, {}, 'move'],
    ['S', Btn.Back, false, {}, 'move'],
    ['A', Btn.Left, false, {}, 'move'],
    ['D', Btn.Right, false, {}, 'move'],
    ['jump', Btn.Jump, false, {}, 'jump'],
    ['step left', Btn.StepL, false, {}, 'step'],
    ['step right', Btn.StepR, false, {}, 'step'],
    ['a cast press', Btn.Cast, true, {}, 'cast'],
    ['leaving range', 0, false, { node: null }, 'range'],
    ['the node running dry', 0, false, { node: 'dry' }, 'dry'],
    ['dying', 0, false, { alive: false }, 'dead'],
    ['summoning', 0, false, { summoned: true }, 'summoned'],
  ];
  for (const [what, b, rising, ctx, stop] of causes)
    it(`stops on ${what} and sends no crouch that tick`, () => {
      const t = started();
      expect(t.tick(b, rising, { ...at, ...ctx })).toBe(stop);
      expect(t.on).toBe(false);
      expect(t.buttons(b)).toBe(b);
      expect(t.tick(b, rising, { ...at, ...ctx })).toBeNull(); // reported once
    });

  it('a held cast button (no new press) does not stop it', () => {
    const t = started();
    expect(t.tick(Btn.Cast, false, at)).toBeNull();
    expect(t.on).toBe(true);
  });

  it('an interrupting hit stops it; a hit while not mining reports nothing', () => {
    const t = started();
    expect(t.hit()).toBe('hit');
    expect(t.on).toBe(false);
    expect(t.hit()).toBeNull();
  });

  it('every stop cause has a Japanese text, and the key is X (C stays crouch, F/G are items)', () => {
    for (const k of ['key', 'move', 'jump', 'step', 'cast', 'hit', 'range', 'dry', 'dead', 'summoned'] as const) expect(MINE_STOP_TEXT[k]).toMatch(/[ぁ-んァ-ヶ一-龠]/);
    expect(MINE_KEY).toEqual({ code: 'KeyX', label: 'X' });
  });
});
