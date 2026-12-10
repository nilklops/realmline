// 押しっぱなしで連続攻撃: holding the attack button keeps attacking (the server
// casts the selected slot again at the skill's rhythm while BtnCast stays
// down; server/holdcast.go). Off, the client sends a held button as a
// one-tick press, so one press is one cast as before.

export const HOLD_REPEAT_KEY = 'rw.holdRepeat';

let cached: boolean | null = null;

/** the remembered setting (on when unset or unreadable) */
export function loadHoldRepeat(read: (k: string) => string | null = (k) => localStorage.getItem(k)): boolean {
  try {
    return read(HOLD_REPEAT_KEY) !== '0';
  } catch {
    return true;
  }
}

/** the setting, read once and then kept (saveHoldRepeat updates it) */
export function holdRepeat(): boolean {
  return (cached ??= loadHoldRepeat());
}

export function saveHoldRepeat(on: boolean): void {
  cached = on;
  try { localStorage.setItem(HOLD_REPEAT_KEY, on ? '1' : '0'); } catch { /* private mode: not remembered */ }
}

/** the buttons to send: with the setting off a held cast button is down for its first tick only */
export function castButtons(buttons: number, castBit: number, rising: boolean, repeat: boolean): number {
  return repeat || rising ? buttons : buttons & ~castBit;
}
