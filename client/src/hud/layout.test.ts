import { describe, expect, it } from 'vitest';
import { uiScale } from '../ui/kit';
import { touchUiScale } from './layout';

describe('touchUiScale', () => {
  it('fits phones (844×390, 932×430) at a readable scale below the PC floor; PC sizes are unchanged', () => {
    expect(touchUiScale(844, 390)).toBe(0.65);
    expect(touchUiScale(932, 430)).toBe(0.75);
    expect(touchUiScale(568, 320)).toBe(0.6);
    expect(touchUiScale(1366, 1024)).toBe(1.1);
    expect(touchUiScale(4000, 3000)).toBe(1.25);
    // the PC scale stays as it was
    expect(uiScale(844, 390)).toBe(0.75);
    expect(uiScale(1280, 720)).toBe(1);
  });
});
