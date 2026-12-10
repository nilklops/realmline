import { describe, expect, it } from 'vitest';
import { castButtons, loadHoldRepeat } from './holdrepeat';
import { Btn } from './predict';

describe('holdRepeat', () => {
  it('is on unless stored as 0', () => {
    expect(loadHoldRepeat(() => null)).toBe(true);
    expect(loadHoldRepeat(() => '1')).toBe(true);
    expect(loadHoldRepeat(() => '0')).toBe(false);
    expect(loadHoldRepeat(() => { throw new Error('blocked'); })).toBe(true);
  });

  it('off: a held cast button is sent for its first tick only', () => {
    const b = Btn.Cast | Btn.Fwd;
    expect(castButtons(b, Btn.Cast, true, false)).toBe(b);
    expect(castButtons(b, Btn.Cast, false, false)).toBe(Btn.Fwd);
    expect(castButtons(b, Btn.Cast, false, true)).toBe(b);
  });
});
