// The game's own confirm dialog (kitConfirm) and the shared count of open kit dialogs. No browser confirm()/alert():
// a native box breaks the immersion and its look is the browser's. While a kit dialog is open the game input waits
// exactly like it does for the other dialogs: the battle scene's syncModal reads openDialogs() and listens with
// onDialogs(), so the pointer is released and no key or click reaches the game.
import { el, kitButton } from './kit';

let open = 0;
const listeners = new Set<() => void>();

/** how many kit dialogs (kitConfirm) are open right now */
export function openDialogs(): number {
  return open;
}

/** calls fn whenever a kit dialog opens or closes; returns the unsubscribe */
export function onDialogs(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

function bump(d: number): void {
  open = Math.max(0, open + d);
  for (const f of [...listeners]) f();
}

export interface ConfirmOpts {
  title?: string;
  text: string;
  /** the yes button's label (Enter) */
  ok?: string;
  /** the no button's label (Esc) */
  cancel?: string;
  /** the yes button reads as a warning (red edge): leaving, discarding */
  danger?: boolean;
}

/** the open confirms, newest last: only the newest takes keys */
const stack: unknown[] = [];

/**
 * a kit confirm: a dim backdrop with a gold-framed panel, the text and two kit buttons. Resolves true for the yes
 * button / Enter, false for the no button / Esc / a click outside the panel. Tab moves between the two buttons only.
 * Every key is kept from the game while it is open.
 */
export function kitConfirm(parent: HTMLElement, o: ConfirmOpts): Promise<boolean> {
  const doc = parent.ownerDocument;
  const me = {};
  stack.push(me);
  const ac = new AbortController();
  const root = el('div', 'k-modal k-confirm', parent);
  root.setAttribute('role', 'alertdialog');
  root.setAttribute('aria-modal', 'true');
  const box = el('div', 'k-panel k-confirm-box', root);
  if (o.title) el('div', 'k-title', box, o.title);
  const body = el('div', 'k-body', box);
  const text = el('p', 'k-confirm-text', body, o.text);
  text.id = `k-confirm-${Math.random().toString(36).slice(2, 8)}`;
  root.setAttribute('aria-describedby', text.id);
  const row = el('div', 'k-confirm-row', body);
  const no = kitButton(row, o.cancel ?? '続ける', 'ghost', 'Esc');
  no.classList.add('k-confirm-no');
  const yes = kitButton(row, o.ok ?? 'OK', 'primary', 'Enter');
  yes.classList.add('k-confirm-yes');
  if (o.danger) yes.classList.add('k-danger');
  const was = doc.activeElement as HTMLElement | null;
  bump(1);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const close = (v: boolean) => {
      if (done) return;
      done = true;
      ac.abort();
      stack.splice(stack.indexOf(me), 1);
      root.remove();
      if (was && was !== doc.body && (was as { isConnected?: boolean }).isConnected) was.focus?.();
      bump(-1);
      resolve(v);
    };
    yes.addEventListener('click', (e) => { (e as Event).stopPropagation?.(); close(true); }, { signal: ac.signal });
    no.addEventListener('click', (e) => { (e as Event).stopPropagation?.(); close(false); }, { signal: ac.signal });
    // a click on the backdrop (outside the panel) is a no
    root.addEventListener('click', (e) => {
      if ((e as Event).target === root) close(false);
    }, { signal: ac.signal });
    doc.addEventListener('keydown', (ev) => {
      if (stack[stack.length - 1] !== me) return;
      const e = ev as KeyboardEvent;
      // the dialog owns the keyboard: nothing reaches the game's listeners (they are on the document, bubbling)
      e.stopPropagation?.();
      (e as { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.();
      const k = e.key ?? e.code;
      if (k === 'Escape') {
        e.preventDefault?.();
        close(false);
      } else if (k === 'Enter' || k === 'NumpadEnter') {
        e.preventDefault?.();
        close(doc.activeElement !== (no as unknown));
      } else if (k === ' ' || e.code === 'Space') {
        e.preventDefault?.();
        close(doc.activeElement !== (no as unknown));
      } else if (k === 'Tab' || k === 'ArrowLeft' || k === 'ArrowRight') {
        // focus stays on the two buttons
        e.preventDefault?.();
        (doc.activeElement === (yes as unknown) ? no : yes).focus();
      }
    }, { signal: ac.signal, capture: true } as AddEventListenerOptions);
    yes.focus();
  });
}
