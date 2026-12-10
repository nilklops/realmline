// The tutorial's first-time flag (spec 2026-12-09-tutorial-stage-design.md "Lobby"): localStorage
// ryoiki.tutorial.done is set once the player finished or left the tutorial. Until then the lobby shows its card
// big (「はじめての方へ」); afterwards a small button. Never forced. Storage may be unavailable (private mode):
// then the tutorial simply always looks new.

export const TUT_DONE_KEY = 'ryoiki.tutorial.done';

type Store = Pick<Storage, 'getItem' | 'setItem'> | null;

function local(): Store {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** whether the player has finished (or left) the tutorial on this device */
export function tutorialDone(s: Store = local()): boolean {
  try {
    return !!s?.getItem(TUT_DONE_KEY);
  } catch {
    return false;
  }
}

/** remembers that the tutorial was finished ('done') or left ('quit') */
export function markTutorial(how: 'done' | 'quit', s: Store = local()): void {
  try {
    // a finish is never overwritten by a later quit
    if (how === 'quit' && s?.getItem(TUT_DONE_KEY) === 'done') return;
    s?.setItem(TUT_DONE_KEY, how);
  } catch {
    /* memory only */
  }
}

/** the lobby card: big for a first-time player, a small button afterwards */
export interface TutorialCard {
  big: boolean;
  title: string;
  note: string;
  button: string;
}

export function tutorialCard(done: boolean): TutorialCard {
  return done
    ? { big: false, title: '', note: '', button: 'チュートリアル' }
    : {
        big: true,
        title: 'はじめての方へ　チュートリアル',
        note: '動き方から戦争の勝ち方まで、ひとりで練習できます（約 10 分）',
        button: 'チュートリアルをはじめる',
      };
}

/** the lobby's line after a tutorial match ends */
export function tutorialBackNotice(kind: 'done' | 'cancelled' | 'ticket' | 'error' | 'left', msg = ''): string {
  if (kind === 'done') return 'チュートリアルを終えました。部屋をつくるか、部屋に入って戦いましょう';
  return `${msg || 'チュートリアルを続けられませんでした'}　ロビーに戻りました`;
}
