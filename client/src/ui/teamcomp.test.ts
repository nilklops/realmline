import { describe, expect, it } from 'vitest';
import { composition, compositionText } from './teamcomp';

describe('team composition', () => {
  it('counts styles in the offered order, skipping unknown entries', () => {
    const c = composition(['ranger', 'guardian', undefined, 'ranger', '', 'pyromancer', 'guardian', 'guardian'], ['guardian', 'vanguard', 'pyromancer', 'ranger']);
    expect(c).toEqual([{ style: 'guardian', n: 3 }, { style: 'pyromancer', n: 1 }, { style: 'ranger', n: 2 }]);
  });

  it('a style outside the offered list comes last', () => {
    expect(composition(['zz', 'guardian'], ['guardian']).map((e) => e.style)).toEqual(['guardian', 'zz']);
  });

  it('text: names and counts, bots as おまかせ', () => {
    expect(compositionText([{ style: 'guardian', n: 3 }, { style: 'pyromancer', n: 2 }], 4)).toBe('盾衛士×3 火術士×2 おまかせ×4');
    expect(compositionText([], 0)).toBe('');
  });
});
