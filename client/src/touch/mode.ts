// Touch mode: whether this page shows the touch HUD. The setting (ui.input,
// stored as ryoiki.input) can force PC or touch; on auto a phone — a coarse
// primary pointer and no fine one — is touch, and so is a device with no fine
// pointer once it has been touched. A PC with a touchscreen (coarse and fine)
// keeps the PC UI unless touch is chosen in the setting.

export type InputSetting = 'auto' | 'pc' | 'touch';

export interface TouchEnv {
  setting: InputSetting;
  /** matchMedia('(pointer: coarse)').matches */
  coarse: boolean;
  /** matchMedia('(pointer: fine)').matches */
  fine: boolean;
  /** a pointerdown with pointerType 'touch' has been seen on this page */
  sawTouch: boolean;
}

export function touchMode(env: TouchEnv): boolean {
  if (env.setting === 'pc') return false;
  if (env.setting === 'touch') return true;
  if (env.fine) return false;
  return env.coarse || env.sawTouch;
}

/** <html data-input="touch|pc"> drives the CSS of the HUD */
export function applyInputMode(doc: Pick<Document, 'documentElement'>, touch: boolean): void {
  doc.documentElement.setAttribute('data-input', touch ? 'touch' : 'pc');
}

/** the stored setting (localStorage ryoiki.input), 'auto' when unset, unknown or blocked */
export function inputSetting(read: (k: string) => string | null = (k) => localStorage.getItem(k)): InputSetting {
  try {
    const v = read('ryoiki.input');
    return v === 'pc' || v === 'touch' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

/** this page's environment for touchMode (sawTouch: a touch pointerdown was seen) */
export function pageTouchEnv(sawTouch = false): TouchEnv {
  const mm = (q: string) => (typeof matchMedia === 'function' ? matchMedia(q).matches : false);
  return { setting: inputSetting(), coarse: mm('(pointer: coarse)'), fine: mm('(pointer: fine)'), sawTouch };
}

/** the word for a press in UI text: タップ on a touch page (<html data-input="touch">), else クリック */
export function pressWord(doc: { documentElement?: { getAttribute?(k: string): string | null } | null } | undefined = typeof document === 'undefined' ? undefined : document): 'タップ' | 'クリック' {
  return doc?.documentElement?.getAttribute?.('data-input') === 'touch' ? 'タップ' : 'クリック';
}
