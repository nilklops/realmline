import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeDoc, type FakeEl } from '../fakedom';
import { kitConfirm, onDialogs, openDialogs } from './dialog';

const flush = async () => { for (let i = 0; i < 3; i++) await Promise.resolve(); };

describe('kitConfirm', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  let doc: FakeDoc;
  beforeAll(() => { doc = new FakeDoc(); g.document = doc; });
  afterAll(() => { g.document = was; });
  const body = () => doc.body as unknown as HTMLElement;
  const dlg = () => doc.body.find('k-confirm');
  const key = (k: string) => {
    let stopped = false, prevented = false;
    doc.dispatch('keydown', { key: k, code: k, stopPropagation: () => { stopped = true; }, preventDefault: () => { prevented = true; } });
    return { stopped, prevented };
  };

  it('builds a kit modal: panel, title, text, two kit buttons; the yes button resolves true and counts back to 0', async () => {
    let changes = 0;
    const off = onDialogs(() => changes++);
    const p = kitConfirm(body(), { title: '確認', text: 'チュートリアルをやめますか？', ok: 'やめる', cancel: '続ける', danger: true });
    const d = dlg()!;
    expect(d.classList.contains('k-modal')).toBe(true);
    expect(d.getAttribute('aria-modal')).toBe('true');
    expect(d.find('k-panel')).toBeDefined();
    expect(d.find('k-title')!.textContent).toBe('確認');
    expect(d.find('k-confirm-text')!.textContent).toBe('チュートリアルをやめますか？');
    const yes = d.find('k-confirm-yes')!, no = d.find('k-confirm-no')!;
    expect(yes.classList.contains('k-btn')).toBe(true);
    expect(no.classList.contains('k-btn')).toBe(true);
    expect(yes.textContent).toContain('やめる');
    expect(no.textContent).toContain('続ける');
    expect(yes.classList.contains('k-danger')).toBe(true);
    expect(doc.activeElement).toBe(yes); // focus starts on the yes button (Enter)
    expect(openDialogs()).toBe(1);
    expect(changes).toBe(1);
    yes.dispatch('click');
    expect(await p).toBe(true);
    expect(dlg()).toBeUndefined();
    expect(openDialogs()).toBe(0);
    expect(changes).toBe(2);
    off();
  });

  it('the no button resolves false', async () => {
    const p = kitConfirm(body(), { text: 'x' });
    dlg()!.find('k-confirm-no')!.dispatch('click');
    expect(await p).toBe(false);
    expect(openDialogs()).toBe(0);
  });

  it('Enter is yes, Esc is no; the keys never reach the game (propagation stopped)', async () => {
    const a = kitConfirm(body(), { text: 'a' });
    const k = key('Enter');
    expect(k.stopped && k.prevented).toBe(true);
    expect(await a).toBe(true);
    const b = kitConfirm(body(), { text: 'b' });
    expect(key('Escape').stopped).toBe(true);
    expect(await b).toBe(false);
    // any other key is kept from the game too, and does not close it
    const c = kitConfirm(body(), { text: 'c' });
    expect(key('KeyW').stopped).toBe(true);
    expect(dlg()).toBeDefined();
    key('Escape');
    await c;
    expect(openDialogs()).toBe(0);
    // closed: keys pass again
    expect(key('KeyW').stopped).toBe(false);
  });

  it('Tab keeps focus on the two buttons; Enter on the no button is no', async () => {
    const p = kitConfirm(body(), { text: 't' });
    const d = dlg()!;
    const yes = d.find('k-confirm-yes')!, no = d.find('k-confirm-no')!;
    key('Tab');
    expect(doc.activeElement).toBe(no);
    key('Tab');
    expect(doc.activeElement).toBe(yes);
    key('Tab');
    key('Enter');
    expect(await p).toBe(false);
  });

  it('a click outside the panel (on the backdrop) is no; a click inside it is not', async () => {
    const p = kitConfirm(body(), { text: 'o' });
    const d = dlg()!;
    d.find('k-confirm-text')!.dispatch('click', { target: d.find('k-confirm-text') });
    d.dispatch('click', { target: d.find('k-confirm-text') }); // bubbled from inside
    await flush();
    expect(dlg()).toBeDefined();
    d.dispatch('click'); // the backdrop itself
    expect(await p).toBe(false);
    expect(openDialogs()).toBe(0);
  });

  it('stacked: the newest takes the keys; the count follows both', async () => {
    const a = kitConfirm(body(), { text: 'first' });
    const b = kitConfirm(body(), { text: 'second' });
    expect(openDialogs()).toBe(2);
    key('Enter');
    expect(await b).toBe(true);
    expect(openDialogs()).toBe(1);
    key('Escape');
    expect(await a).toBe(false);
    expect(openDialogs()).toBe(0);
    expect(doc.body.findAll('k-confirm')).toHaveLength(0);
  });

  it('writes the text with textContent only (FakeEl throws on innerHTML)', async () => {
    const p = kitConfirm(body(), { text: '<b>x</b>' });
    expect(dlg()!.find('k-confirm-text')!.textContent).toBe('<b>x</b>');
    key('Escape');
    await p;
  });
});
