// The game's own drop-down (kitSelect), in place of <select> whose opened list the browser draws. A kit button shows
// the value and a caret; it opens a gold-framed list under it. Keys: ↑/↓ move, Enter/Space pick, Esc/Tab close;
// a click (or tap) outside closes it. onChange runs only when the value really changes.
import { el } from './kit';

export interface SelectOption {
  value: string;
  label: string;
}

export interface KitSelect {
  /** the wrapper (.k-select): the button and, while open, the list */
  readonly root: HTMLElement;
  readonly button: HTMLButtonElement;
  value: string;
  disabled: boolean;
  readonly isOpen: boolean;
  setOptions(options: SelectOption[], value?: string): void;
  open(): void;
  close(): void;
}

function inside(t: unknown, root: unknown): boolean {
  for (let n = t as { parentElement?: unknown } | null; n; n = (n.parentElement ?? null) as typeof n) if (n === root) return true;
  return false;
}

/** the list's tallest (CSS px; kit.css .k-select-list max-height) */
const LIST_MAX = 260;

/**
 * keeps an opened list on screen (a phone in landscape is ~375 px tall): under the button when it fits there, else
 * above it when there is more room above (.up), its height cut to the room it has (it scrolls)
 */
export function fitList(list: HTMLElement, button: HTMLElement, win: { innerHeight: number } | null | undefined): void {
  const r = button.getBoundingClientRect?.();
  if (!r || !win) return;
  const below = win.innerHeight - r.bottom - 8, above = r.top - 8;
  const want = Math.min(LIST_MAX, list.scrollHeight || LIST_MAX);
  const up = below < want && above > below;
  list.classList.toggle('up', up);
  const room = Math.floor(Math.min(LIST_MAX, Math.max(up ? above : below, 96)));
  if (room < LIST_MAX) list.style.maxHeight = `${room}px`;
}

/** a kit drop-down in `parent` (extra class `cls` on the wrapper) with `options`, showing `value` */
export function kitSelect(parent: HTMLElement, options: SelectOption[], value: string, onChange: (v: string) => void, cls = ''): KitSelect {
  const doc = parent.ownerDocument;
  const root = el('div', cls ? `k-select ${cls}` : 'k-select', parent);
  const button = el('button', 'k-select-btn', root);
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  const lbl = el('span', 'k-select-lbl', button);
  el('span', 'k-select-caret', button, '▾');
  let opts = options.slice();
  let cur = value;
  let list: HTMLElement | null = null;
  let hi = -1;
  let ac: AbortController | null = null;

  const show = () => {
    const o = opts.find((x) => x.value === cur);
    lbl.textContent = o?.label ?? '';
  };
  const mark = () => {
    if (!list) return;
    Array.from(list.children as unknown as ArrayLike<HTMLElement>).forEach((c, i) => {
      c.classList.toggle('hi', i === hi);
      c.setAttribute('aria-selected', String(opts[i]?.value === cur));
      if (i === hi) (c as { scrollIntoView?: (o: unknown) => void }).scrollIntoView?.({ block: 'nearest' });
    });
  };
  const pick = (i: number) => {
    const o = opts[i];
    close();
    button.focus();
    if (!o || o.value === cur) return;
    cur = o.value;
    show();
    onChange(cur);
  };
  const open = () => {
    if (list || button.disabled || opts.length === 0) return;
    list = el('div', 'k-select-list', root);
    list.setAttribute('role', 'listbox');
    opts.forEach((o, i) => {
      const it = el('div', `k-select-opt${o.value === cur ? ' on' : ''}`, list!, o.label);
      it.setAttribute('role', 'option');
      it.dataset.value = o.value;
      it.addEventListener('click', (e) => { (e as Event).stopPropagation?.(); pick(i); });
      it.addEventListener('pointerenter', () => { hi = i; mark(); });
    });
    fitList(list, button, doc.defaultView);
    hi = Math.max(0, opts.findIndex((o) => o.value === cur));
    mark();
    button.setAttribute('aria-expanded', 'true');
    root.classList.add('open');
    ac = new AbortController();
    // a press anywhere outside closes it (capture: before whatever that press does)
    doc.addEventListener('pointerdown', (e) => {
      if (!inside((e as Event).target, root)) close();
    }, { signal: ac.signal, capture: true } as AddEventListenerOptions);
  };
  const close = () => {
    if (!list) return;
    ac?.abort();
    ac = null;
    list.remove();
    list = null;
    hi = -1;
    button.setAttribute('aria-expanded', 'false');
    root.classList.remove('open');
  };
  button.addEventListener('click', () => (list ? close() : open()));
  button.addEventListener('keydown', (ev) => {
    const e = ev as KeyboardEvent;
    const k = e.key;
    const keep = () => {
      e.preventDefault?.();
      e.stopPropagation?.();
    };
    if (!list) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') {
        keep();
        open();
      }
      return;
    }
    if (k === 'ArrowDown') { keep(); hi = Math.min(opts.length - 1, hi + 1); mark(); }
    else if (k === 'ArrowUp') { keep(); hi = Math.max(0, hi - 1); mark(); }
    else if (k === 'Home') { keep(); hi = 0; mark(); }
    else if (k === 'End') { keep(); hi = opts.length - 1; mark(); }
    else if (k === 'Enter' || k === ' ') { keep(); pick(hi); }
    else if (k === 'Escape') { keep(); close(); }
    else if (k === 'Tab') close();
  });
  show();

  return {
    root,
    button,
    get value() { return cur; },
    set value(v: string) { cur = v; show(); },
    get disabled() { return button.disabled; },
    set disabled(d: boolean) { button.disabled = d; root.classList.toggle('disabled', d); if (d) close(); },
    get isOpen() { return !!list; },
    setOptions(o: SelectOption[], v?: string) {
      close();
      opts = o.slice();
      cur = v ?? (opts.some((x) => x.value === cur) ? cur : opts[0]?.value ?? '');
      show();
    },
    open,
    close,
  };
}
