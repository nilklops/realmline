// The camera-look preferences of the 設定 panel: 「マウス感度」 (pointer-lock / right-drag mouse look),
// 「タッチ感度」 (the camera drag on a touch screen) and 「上下反転」 (both). Remembered in localStorage and
// read by Input on every move, so a change applies at once (in the lobby and in a war alike).

export interface LookPrefs {
  /** × the mouse's camera turn (1 = the original feel) */
  mouse: number;
  /** × the touch drag's camera turn */
  touch: number;
  /** pitch inverted (moving up looks down) */
  invertY: boolean;
}

export const SENS_MIN = 0.2;
export const SENS_MAX = 3;
const KEY = 'rw.look';

const clampSens = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(SENS_MAX, Math.max(SENS_MIN, n)) : 1;
};

function load(): LookPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { mouse: 1, touch: 1, invertY: false };
    const o = JSON.parse(raw) as Partial<LookPrefs>;
    return { mouse: clampSens(o.mouse ?? 1), touch: clampSens(o.touch ?? 1), invertY: o.invertY === true };
  } catch {
    return { mouse: 1, touch: 1, invertY: false };
  }
}

let prefs: LookPrefs | null = null;

/** the current preferences (loaded once, then kept in memory) */
export function lookPrefs(): Readonly<LookPrefs> {
  return (prefs ??= load());
}

/** changes some preferences, applies them at once and remembers them */
export function setLookPrefs(p: Partial<LookPrefs>): Readonly<LookPrefs> {
  const cur = lookPrefs();
  prefs = {
    mouse: p.mouse === undefined ? cur.mouse : clampSens(p.mouse),
    touch: p.touch === undefined ? cur.touch : clampSens(p.touch),
    invertY: p.invertY ?? cur.invertY,
  };
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private mode: this page only */ }
  return prefs;
}

/** tests: forget the in-memory copy (the next read loads localStorage again) */
export function resetLookPrefsCache(): void {
  prefs = null;
}

/** a sensitivity as the slider's number: 「1.0×」 */
export const sensText = (v: number): string => `${v.toFixed(1)}×`;
