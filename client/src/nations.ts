// The two nations (data/nations.json, the same file the match reads: renaming a nation is a data-only swap).
// Nation i fights as team i in a nation war; a battle room's war has no nations (-1) and shows the team names.
import nationsJson from '../../data/nations.json';

export interface Nation { id: string; name: string; short: string; capital: string; color: string; emblem: string; flavour: string }

export const NATIONS: readonly Nation[] = nationsJson.nations;

export const nationOf = (i: number): Nation | null => (i >= 0 && i < NATIONS.length ? NATIONS[i] : null);
export const nationName = (i: number): string => nationOf(i)?.name ?? '無所属';
export const nationShort = (i: number): string => nationOf(i)?.short ?? '—';
export const nationColor = (i: number): string => nationOf(i)?.color ?? '#9aa0a6';
