// Every picture of the rooms page's screens in one
// place. They are real in-game renders (nothing painted over), so
// the screens promise exactly what the game looks like. Each kind has several shots; the page shows one at random
// (artFor: one pick per kind per page load, so the title and the menus behind it match; the loading screen draws
// a fresh one each time). An empty list: the screens draw a CSS gradient instead.
const A = (names: string[]) => names.map((n) => `/art/${n}.webp`);

export const ART = {
  key: A(['key-1', 'key-2', 'key-3']),
  cardWar: A(['card-war-1', 'card-war-2']),
  cardRange: A(['card-range-1', 'card-range-2']),
  cardTutorial: A(['card-tutorial-1', 'card-tutorial-2']),
  loading: A(['loading-1-1', 'loading-1-2', 'loading-2-1', 'loading-2-2']),
  /** the logo's emblem art (none: the typeset name stands on its gold band) */
  emblem: null as string | null,
};

export type ArtKind = 'key' | 'cardWar' | 'cardRange' | 'cardTutorial';

const picked = new Map<ArtKind, string | null>();

/** a random pick from a list (null when empty), never `last` when there is another */
export function pickFrom(list: readonly string[], rand: () => number = Math.random, last?: string | null): string | null {
  if (!list.length) return null;
  const pool = list.length > 1 && last ? list.filter((x) => x !== last) : list;
  return pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))];
}

/** this page load's picture of a kind (picked once, then the same every time) */
export function artFor(kind: ArtKind, rand: () => number = Math.random): string | null {
  if (!picked.has(kind)) picked.set(kind, pickFrom(ART[kind], rand));
  return picked.get(kind) ?? null;
}

let lastLoading: string | null = null;
/** a fresh loading picture each time, not the one shown last */
export function loadingArt(rand: () => number = Math.random): string | null {
  lastLoading = pickFrom(ART.loading, rand, lastLoading) ?? artFor('key', rand);
  return lastLoading;
}

/** tests: forget this page load's picks */
export function resetArtPicks(): void {
  picked.clear();
  lastLoading = null;
}
