import { describe, expect, it } from 'vitest';
import { NATIONS, nationColor, nationName, nationShort } from './nations';

describe('nations', () => {
  it('two nations; out of range is 無所属', () => {
    expect(NATIONS).toHaveLength(2);
    expect(nationName(0)).toBe(NATIONS[0].name);
    expect(nationName(-1)).toBe('無所属');
    expect(nationShort(1)).toBe(NATIONS[1].short);
    expect(nationColor(5)).toBe('#9aa0a6');
  });
});
