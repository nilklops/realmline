// A tiny DOM stand-in for the town UI tests (vitest runs in node, without a DOM): elements with
// className, textContent, children, style, a classList and listeners. Setting innerHTML throws, so a
// test proves the UI builds its user text with textContent only.
export class FakeEl {
  className = '';
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  style: Record<string, string> = fakeStyle();
  dataset: Record<string, string> = {};
  value = '';
  type = '';
  disabled = false;
  title = '';
  private text = '';
  private readonly ls = new Map<string, ((e: unknown) => void)[]>();
  onclick: ((e?: unknown) => void) | null = null;
  constructor(readonly tagName: string, readonly ownerDocument: FakeDoc) {}

  /** the DOM's isConnected: under the document's body or html */
  get isConnected(): boolean {
    let e: FakeEl | null = this;
    while (e) {
      if (e === this.ownerDocument.body || e === this.ownerDocument.documentElement) return true;
      e = e.parent;
    }
    return false;
  }
  /** the DOM's parentElement (the touch HUD walks up from an event target) */
  get parentElement(): FakeEl | null {
    return this.parent;
  }

  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.children = [];
    this.text = v;
  }
  set innerHTML(_v: string) {
    throw new Error('innerHTML used');
  }
  get classList() {
    const cls = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (c: string) => cls().includes(c),
      add: (c: string) => { if (!cls().includes(c)) this.className = [...cls(), c].join(' '); },
      remove: (c: string) => { this.className = cls().filter((x) => x !== c).join(' '); },
      toggle: (c: string, on?: boolean) => {
        const want = on ?? !cls().includes(c);
        if (want) this.classList.add(c); else this.classList.remove(c);
        return want;
      },
    };
  }
  appendChild(c: FakeEl): FakeEl {
    c.parent?.removeChild(c);
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...cs: (FakeEl | string)[]): void {
    for (const c of cs) {
      if (typeof c === 'string') {
        const t = new FakeEl('#text', this.ownerDocument);
        t.text = c;
        this.appendChild(t);
      } else this.appendChild(c);
    }
  }
  prepend(c: FakeEl): void {
    this.appendChild(c);
    this.children.unshift(this.children.pop()!);
  }
  /** inserts c right after this in its parent */
  after(c: FakeEl): void {
    const p = this.parent;
    if (!p) return;
    c.parent?.removeChild(c);
    p.children.splice(p.children.indexOf(this) + 1, 0, c);
    c.parent = p;
  }
  removeChild(c: FakeEl): void {
    this.children = this.children.filter((x) => x !== c);
    c.parent = null;
  }
  replaceChildren(...cs: FakeEl[]): void {
    for (const c of this.children) c.parent = null;
    this.children = [];
    this.text = '';
    this.append(...cs);
  }
  remove(): void {
    this.parent?.removeChild(this);
  }
  replaceWith(c: FakeEl): void {
    const p = this.parent;
    if (!p) return;
    c.parent?.removeChild(c);
    p.children[p.children.indexOf(this)] = c;
    c.parent = p;
    this.parent = null;
  }
  addEventListener(t: string, f: (e: unknown) => void, opts?: { signal?: AbortSignal }): void {
    if (opts?.signal?.aborted) return;
    const list = this.ls.get(t) ?? this.ls.set(t, []).get(t)!;
    list.push(f);
    opts?.signal?.addEventListener('abort', () => list.splice(list.indexOf(f), 1));
  }
  dispatch(t: string, e: Record<string, unknown> = {}): void {
    const ev = { preventDefault() {}, stopPropagation() {}, target: this, ...e };
    for (const f of [...(this.ls.get(t) ?? [])]) f(ev);
    if (t === 'click') this.onclick?.(ev);
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
    this.dispatch('focus');
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
    this.dispatch('blur');
  }
  setAttribute(k: string, v: string): void {
    (this as unknown as Record<string, string>)[k] = v;
  }
  getAttribute(k: string): string | null {
    return (this as unknown as Record<string, string>)[k] ?? null;
  }
  /** every element below (depth first) */
  all(): FakeEl[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  find(cls: string): FakeEl | undefined {
    return this.all().find((e) => e.classList.contains(cls));
  }
  findAll(cls: string): FakeEl[] {
    return this.all().filter((e) => e.classList.contains(cls));
  }
}

/** an inline style record that also takes custom properties through setProperty (non-enumerable helpers) */
function fakeStyle(): Record<string, string> {
  const s: Record<string, string> = {};
  Object.defineProperties(s, {
    setProperty: { value: (k: string, v: string) => { s[k] = v; } },
    removeProperty: { value: (k: string) => { delete s[k]; } },
    getPropertyValue: { value: (k: string) => s[k] ?? '' },
  });
  return s;
}

export class FakeDoc {
  activeElement: FakeEl | null = null;
  readonly body = new FakeEl('body', this);
  readonly documentElement = new FakeEl('html', this);
  private readonly ls = new Map<string, ((e: unknown) => void)[]>();
  addEventListener(t: string, f: (e: unknown) => void, opts?: { signal?: AbortSignal }): void {
    if (opts?.signal?.aborted) return;
    const list = this.ls.get(t) ?? this.ls.set(t, []).get(t)!;
    list.push(f);
    opts?.signal?.addEventListener('abort', () => list.splice(list.indexOf(f), 1));
  }
  /** fires a document-level event (pointermove/up/cancel reach the document) */
  dispatch(t: string, e: Record<string, unknown> = {}): void {
    const ev = { preventDefault() {}, stopPropagation() {}, ...e };
    for (const f of [...(this.ls.get(t) ?? [])]) f(ev);
  }
  createElement(tag: string): FakeEl {
    return new FakeEl(tag.toUpperCase(), this);
  }
}

/** a parent element for a UI under test, typed as the HTMLElement the UI expects */
export function fakeParent(): { doc: FakeDoc; parent: FakeEl; asHtml: HTMLElement } {
  const doc = new FakeDoc();
  return { doc, parent: doc.body, asHtml: doc.body as unknown as HTMLElement };
}
