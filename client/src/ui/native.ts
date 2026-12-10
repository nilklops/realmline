// The browser's own UI kept out of the game's screens: the game's hover tooltips (tip.ts), no right-click menu
// (except in a text field, where paste lives) and no drag ghost of an icon image. Installed once at boot (main.ts).
import { installTips } from './tip';

/** a text field: the browser's menu stays there (paste, IME) */
function isField(t: unknown): boolean {
  const tag = (t as { tagName?: string } | null)?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA';
}

export function installGameChrome(doc: Document): void {
  installTips(doc);
  doc.addEventListener('contextmenu', (e) => {
    if (!isField(e.target)) e.preventDefault();
  });
  doc.addEventListener('dragstart', (e) => {
    if (!isField(e.target)) e.preventDefault();
  });
}
