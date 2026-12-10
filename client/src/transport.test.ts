import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type LinkHandlers, TransportPicker, WS_CLOSE_BASE, WS_KEEPALIVE_MS, WT_READY_MS, chooseTransport, decodeWS, encodeWS, forcedTransport, openLink,
  serverTransport, wsUrl, decodeBundle, withBundle, WT_FAILED_KEY, WT_FORGET_MS, TRANSPORT_PREF_KEY, offerOf, withGateKey, loadTransportPref, FirstSnapshot, FIRST_SNAPSHOT_MS,
} from './transport';

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

interface Fixture {
  valid: { name: string; kind: number; payload: string; message: string }[];
  invalid: { name: string; message: string }[];
  bundles: { name: string; parts: { kind: number; payload: string }[]; message: string }[];
}
const fx: Fixture = JSON.parse(readFileSync(new URL('./fixtures/wsframes.json', import.meta.url), 'utf8'));

describe('chooseTransport', () => {
  const rows: [Parameters<typeof chooseTransport>[0], 'wt' | 'ws'][] = [
    [{ hasWT: true, forced: null, wtFailures: 0 }, 'wt'], // WebTransport stays the primary path
    [{ hasWT: true, forced: null, wtFailures: 1 }, 'wt'],
    [{ hasWT: true, forced: null, wtFailures: 2 }, 'ws'], // 2 failures in this page
    [{ hasWT: true, forced: null, wtFailures: 7 }, 'ws'],
    [{ hasWT: false, forced: null, wtFailures: 0 }, 'ws'], // no WebTransport (older iOS)
    [{ hasWT: true, forced: 'ws', wtFailures: 0 }, 'ws'], // ?transport=ws
    [{ hasWT: true, forced: 'wt', wtFailures: 5 }, 'wt'], // ?transport=wt forbids WS
    [{ hasWT: false, forced: 'wt', wtFailures: 0 }, 'wt'], // forced: the page shows the WebTransport error
    [{ hasWT: true, forced: null, wtFailures: 0, preferred: 'ws' }, 'ws'], // the server's default (-transport ws)
    [{ hasWT: true, forced: null, wtFailures: 0, preferred: 'wt' }, 'wt'], // -transport wt: WebTransport first
    [{ hasWT: true, forced: 'wt', wtFailures: 0, preferred: 'ws' }, 'wt'], // ?transport=wt beats the server's ws
    [{ hasWT: true, forced: 'ws', wtFailures: 0, preferred: 'wt' }, 'ws'], // ?transport=ws beats the server's wt
  ];
  for (const [env, want] of rows) it(`${JSON.stringify(env)} → ${want}`, () => expect(chooseTransport(env)).toBe(want));
});

describe('forcedTransport', () => {
  it('reads ?transport=ws|wt, anything else is not forced', () => {
    expect(forcedTransport('?transport=ws')).toBe('ws');
    expect(forcedTransport('?town&transport=wt&debug')).toBe('wt');
    expect(forcedTransport('?transport=tcp')).toBeNull();
    expect(forcedTransport('')).toBeNull();
  });
});

describe('serverTransport', () => {
  it("is /info's transport: ws when it says ws, wt when it says wt or nothing (an older server)", () => {
    expect(serverTransport({ transport: 'ws' })).toBe('ws');
    expect(serverTransport({ transport: 'wt' })).toBe('wt');
    expect(serverTransport({})).toBe('wt');
    expect(serverTransport({ transport: 'udp' })).toBe('wt');
  });
});

describe('TransportPicker', () => {
  it("follows the server's default once /info is read", () => {
    const p = new TransportPicker(true, null);
    expect(p.pick()).toBe('wt');
    p.preferred = 'ws';
    expect(p.pick()).toBe('ws');
    expect(p.wsUrlFor('wss://g/ws')).toBe('wss://g/ws');
    const forced = new TransportPicker(true, 'wt');
    forced.preferred = 'ws';
    expect(forced.pick()).toBe('wt');
  });

  it('counts consecutive WebTransport failures of the page; an open WebTransport session resets them', () => {
    const p = new TransportPicker(true, null);
    expect(p.pick()).toBe('wt');
    p.wtFailed();
    expect(p.pick()).toBe('wt');
    p.opened('wt');
    p.wtFailed();
    expect(p.pick()).toBe('wt'); // not consecutive
    p.wtFailed();
    expect(p.pick()).toBe('ws');
    p.opened('ws');
    expect(p.pick()).toBe('ws'); // a WS session says nothing about WebTransport
  });

  it('gives the worker no WS URL when ?transport=wt forbids WS', () => {
    expect(new TransportPicker(true, 'wt').wsUrlFor('wss://g/ws')).toBeNull();
    expect(new TransportPicker(true, null).wsUrlFor('wss://g/ws')).toBe('wss://g/ws');
  });
});

/** a Storage stand-in (localStorage) */
function memStore(): Storage & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return {
    m, length: 0, clear: () => m.clear(), key: () => null,
    getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k),
  };
}

describe('a war offer (both: WebTransport first, the WebSocket after it fails)', () => {
  it('reads the offer of a sortie', () => {
    expect(offerOf({ offer: 'both' })).toBe('both');
    expect(offerOf({ offer: 'ws' })).toBe('ws');
    expect(offerOf({ offer: 'wt' })).toBe('wt');
    expect(offerOf({})).toBeNull();
    expect(offerOf({ offer: 'udp' })).toBeNull();
  });

  it('both: WebTransport first; WS at once without WebTransport in the browser', () => {
    const p = new TransportPicker(true, null, memStore());
    p.preferred = 'ws'; // the lobby's own sessions go over the WebSocket: says nothing about the war
    expect(p.pickFor('both')).toBe('wt');
    expect(p.wsUrlFor('wss://g/m/9431/ws', 'both')).toBe('wss://g/m/9431/ws');
    expect(new TransportPicker(false, null, memStore()).pickFor('both')).toBe('ws');
    expect(p.pickFor('ws')).toBe('ws');
    expect(p.pickFor(null)).toBe('ws'); // no offer: the page's choice (pick)
  });

  it('wt only: WebTransport and no WebSocket URL', () => {
    const p = new TransportPicker(true, null, memStore());
    expect(p.pickFor('wt')).toBe('wt');
    expect(p.wsUrlFor('wss://g/ws', 'wt')).toBeNull();
  });

  it('remembers a WebTransport failure in this browser for a day; an opened WebTransport session forgets it', () => {
    let now = 1_000_000;
    const st = memStore();
    const p = new TransportPicker(true, null, st, () => now);
    p.wtFailed();
    expect(st.m.get(WT_FAILED_KEY)).toBe(String(now));
    expect(p.pickFor('both')).toBe('ws');
    // a new page (reload, next day's join) reads it back
    now += WT_FORGET_MS - 1;
    const q = new TransportPicker(true, null, st, () => now);
    expect(q.remembered).toBe(true);
    expect(q.pickFor('both')).toBe('ws');
    now += 1;
    expect(q.remembered).toBe(false);
    expect(q.pickFor('both')).toBe('wt');
    q.wtFailed();
    q.opened('wt');
    expect(st.m.has(WT_FAILED_KEY)).toBe(false);
    expect(q.pickFor('both')).toBe('wt');
    // a page without storage remembers in memory
    const r = new TransportPicker(true, null, null, () => now);
    r.wtFailed();
    expect(r.pickFor('both')).toBe('ws');
  });

  it("the page's own servers (pick) keep counting this page's failures only", () => {
    const st = memStore();
    st.setItem(WT_FAILED_KEY, String(Date.now()));
    const p = new TransportPicker(true, null, st);
    expect(p.pick()).toBe('wt');
    expect(p.pickFor('both')).toBe('ws');
  });

  it('the settings (通信方式) force a war: ws, or wt with no WebSocket; ?transport= beats them', () => {
    const st = memStore();
    const p = new TransportPicker(true, null, st);
    expect(p.pref).toBe('auto');
    p.setPref('ws');
    expect(st.m.get(TRANSPORT_PREF_KEY)).toBe('ws');
    expect(p.pickFor('both')).toBe('ws');
    expect(p.pick()).toBe('wt'); // the lobby's own session is not forced by the setting
    p.setPref('wt');
    p.wtFailed();
    p.wtFailed();
    expect(p.pickFor('both')).toBe('wt');
    expect(p.pickFor('ws')).toBe('wt');
    expect(p.wsUrlFor('wss://g/ws', 'both')).toBeNull();
    expect(p.wsUrlFor('wss://g/ws')).toBe('wss://g/ws');
    p.setPref('auto');
    expect(st.m.has(TRANSPORT_PREF_KEY)).toBe(false);
    expect(loadTransportPref(st)).toBe('auto');
    st.setItem(TRANSPORT_PREF_KEY, 'quic');
    expect(loadTransportPref(st)).toBe('auto');
    st.setItem(TRANSPORT_PREF_KEY, 'wt');
    const q = new TransportPicker(true, 'ws', st);
    expect(q.pref).toBe('wt');
    expect(q.pickFor('both')).toBe('ws');
  });

  it('gives an opened WebTransport session up when no snapshot comes in FIRST_SNAPSHOT_MS', () => {
    vi.useFakeTimers();
    try {
      let stalls = 0;
      const w = new FirstSnapshot(() => stalls++);
      expect(w.opened('wt', true)).toBe(true);
      vi.advanceTimersByTime(FIRST_SNAPSHOT_MS - 1);
      expect(stalls).toBe(0);
      expect(w.datagram()).toBe(true); // the first datagram confirms WebTransport
      expect(w.datagram()).toBe(false);
      vi.advanceTimersByTime(FIRST_SNAPSHOT_MS * 2);
      expect(stalls).toBe(0);
      expect(w.opened('wt', true)).toBe(true);
      vi.advanceTimersByTime(FIRST_SNAPSHOT_MS);
      expect(stalls).toBe(1);
      expect(w.watching).toBe(false);
      // a WebSocket session, or WebTransport with nothing to fall back to, is not watched
      expect(w.opened('ws', true)).toBe(false);
      expect(w.opened('wt', false)).toBe(false);
      w.opened('wt', true);
      w.cancel();
      vi.advanceTimersByTime(FIRST_SNAPSHOT_MS * 2);
      expect(stalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts the gate key on the WebTransport URL (encoded), nothing without one', () => {
    expect(withGateKey('https://play1.example.jp:4710/play', 'ab+c/d.e=')).toBe('https://play1.example.jp:4710/play?k=ab%2Bc%2Fd.e%3D');
    expect(withGateKey('https://h:1/play?x=1', 'p')).toBe('https://h:1/play?x=1&k=p');
    expect(withGateKey('https://h:1/play', null)).toBe('https://h:1/play');
    expect(withGateKey('https://h:1/play', '')).toBe('https://h:1/play');
  });
});

describe('wsUrl', () => {
  const https = { protocol: 'https:', host: 'game.example' };
  const http = { protocol: 'http:', host: 'localhost:8166' };
  it('is wss on https pages and ws on http pages, on the page host, plus the path', () => {
    expect(wsUrl('', https)).toBe('wss://game.example/ws');
    expect(wsUrl('/m/8181', https)).toBe('wss://game.example/m/8181/ws');
    expect(wsUrl('', http)).toBe('ws://localhost:8166/ws');
    expect(wsUrl('/m/8180', http)).toBe('ws://localhost:8166/m/8180/ws');
  });
  it('follows a ?server= / vite-dev base', () => {
    expect(wsUrl('http://localhost:8166', http)).toBe('ws://localhost:8166/ws');
    expect(wsUrl('http://localhost:8166/m/8180', http)).toBe('ws://localhost:8166/m/8180/ws');
    expect(wsUrl('https://10.0.0.2:8443', https)).toBe('wss://10.0.0.2:8443/ws');
  });
});

describe('WS framing (fixture shared with wtserve/ws_test.go)', () => {
  for (const c of fx.valid) {
    it(`round trip: ${c.name}`, () => {
      expect(toHex(encodeWS(c.kind, hex(c.payload)))).toBe(c.message);
      const d = decodeWS(hex(c.message));
      expect(d.kind).toBe(c.kind);
      expect(toHex(d.payload)).toBe(c.payload);
    });
  }
  for (const c of fx.invalid) it(`rejects: ${c.name}`, () => expect(() => decodeWS(hex(c.message))).toThrow());
});

// --- fakes -----------------------------------------------------------------

class FakeWT {
  static all: FakeWT[] = [];
  static readyMode: 'never' | 'resolve' | 'reject' = 'never';
  ready: Promise<void>;
  closed: Promise<{ reason?: string; closeCode?: number }>;
  closedCalls: unknown[] = [];
  private closeResolve!: (v: { reason?: string; closeCode?: number }) => void;
  sentDgrams: Uint8Array[] = [];
  streamWritten: Uint8Array[] = [];
  private streamCtl!: ReadableStreamDefaultController<Uint8Array>;
  private dgramCtl!: ReadableStreamDefaultController<Uint8Array>;
  datagrams: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
  constructor(readonly url: string, readonly opts: unknown) {
    FakeWT.all.push(this);
    this.ready = FakeWT.readyMode === 'resolve' ? Promise.resolve() : FakeWT.readyMode === 'reject' ? Promise.reject(new Error('handshake failed')) : new Promise(() => {});
    this.closed = new Promise((r) => (this.closeResolve = r));
    this.datagrams = {
      readable: new ReadableStream({ start: (c) => { this.dgramCtl = c; } }),
      writable: new WritableStream({ write: (b) => { this.sentDgrams.push(b); } }),
    };
  }
  async createBidirectionalStream() {
    return {
      readable: new ReadableStream<Uint8Array>({ start: (c) => { this.streamCtl = c; } }),
      writable: new WritableStream<Uint8Array>({ write: (b) => { this.streamWritten.push(b); } }),
    };
  }
  close(info?: { closeCode?: number; reason?: string }) {
    this.closedCalls.push(info);
    this.closeResolve({ reason: info?.reason, closeCode: info?.closeCode });
  }
  serverStream(b: Uint8Array) { this.streamCtl.enqueue(b); }
  serverDatagram(b: Uint8Array) { this.dgramCtl.enqueue(b); }
}

class FakeWS {
  static all: FakeWS[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  binaryType = 'blob';
  bufferedAmount = 0;
  sent: Uint8Array[] = [];
  closedWith: [number?, string?][] = [];
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor(readonly url: string) { FakeWS.all.push(this); }
  send(b: Uint8Array) {
    if (this.readyState !== 1) throw new Error('not open');
    this.sent.push(b.slice());
  }
  close(code?: number, reason?: string) {
    this.closedWith.push([code, reason]);
    this.readyState = 3;
  }
  // test side
  open() { this.readyState = 1; this.onopen?.(); }
  serverMsg(b: Uint8Array) { this.onmessage?.({ data: b.slice().buffer }); }
  serverClose(code: number, reason = '') { this.readyState = 3; this.onclose?.({ code, reason }); }
}

const env = () => ({ WebTransport: FakeWT as unknown as typeof WebTransport, WebSocket: FakeWS as unknown as typeof WebSocket });
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function handlers() {
  const h = {
    stream: [] as string[], dgrams: [] as string[], closed: [] as [string, number | undefined][], fallbacks: [] as string[],
  };
  const lh: LinkHandlers = {
    onStream: (b) => h.stream.push(toHex(b)),
    onDatagram: (b) => h.dgrams.push(toHex(b)),
    onClosed: (reason, code) => h.closed.push([reason, code]),
    onFallback: (why) => h.fallbacks.push(why),
  };
  return { h, lh };
}

describe('openLink', () => {
  beforeEach(() => {
    FakeWT.all = [];
    FakeWS.all = [];
    FakeWT.readyMode = 'never';
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const opts = { url: 'https://play.example:4566/play', wsUrl: 'wss://game.example/ws' as string | null, hash: '', transport: 'wt' as const };

  it(`falls back to WS when WebTransport ready does not resolve within ${WT_READY_MS} ms`, async () => {
    const { h, lh } = handlers();
    let link: Awaited<ReturnType<typeof openLink>> | null = null;
    void openLink(opts, lh, env()).then((l) => (link = l));
    await vi.advanceTimersByTimeAsync(WT_READY_MS - 1);
    expect(FakeWT.all).toHaveLength(1);
    expect(FakeWS.all).toHaveLength(0); // still waiting for WebTransport
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWT.all[0].closedCalls).toHaveLength(1); // the stuck attempt is given up
    expect(h.fallbacks).toHaveLength(1);
    expect(FakeWS.all).toHaveLength(1);
    expect(FakeWS.all[0].url).toBe('wss://game.example/ws?b=1'); // bundles asked for
    FakeWS.all[0].open();
    await flush();
    expect(link).not.toBeNull();
    expect(link!.transport).toBe('ws');
    expect(h.closed).toEqual([]); // the given-up WebTransport does not end the link
  });

  it('stays on WebTransport when ready comes in time', async () => {
    FakeWT.readyMode = 'resolve';
    const { h, lh } = handlers();
    const link = await openLink(opts, lh, env());
    expect(link.transport).toBe('wt');
    await vi.advanceTimersByTimeAsync(10000);
    expect(FakeWS.all).toHaveLength(0);
    expect(h.fallbacks).toEqual([]);
    // stream bytes and datagrams both ways
    const wt = FakeWT.all[0];
    await link.write(hex('0102'));
    link.datagram(hex('0a0b'));
    await flush();
    expect(wt.streamWritten.map(toHex)).toEqual(['0102']);
    expect(wt.sentDgrams.map(toHex)).toEqual(['0a0b']);
    wt.serverStream(hex('ff'));
    wt.serverDatagram(hex('ee'));
    await flush();
    expect(h.stream).toEqual(['ff']);
    expect(h.dgrams).toEqual(['ee']);
    link.close(0, 'bye');
    await flush();
    expect(h.closed).toEqual([['bye', 0]]);
  });

  it('falls back to WS at once when the WebTransport handshake fails', async () => {
    FakeWT.readyMode = 'reject';
    const { h, lh } = handlers();
    void openLink(opts, lh, env());
    await flush();
    expect(h.fallbacks).toHaveLength(1);
    expect(FakeWS.all).toHaveLength(1);
  });

  it('with WS forbidden (no wsUrl) waits for WebTransport as before and never dials WS', async () => {
    FakeWT.readyMode = 'reject';
    const { lh } = handlers();
    await expect(openLink({ ...opts, wsUrl: null }, lh, env())).rejects.toThrow(/handshake failed/);
    FakeWT.readyMode = 'never';
    let settled = false;
    void openLink({ ...opts, wsUrl: null }, lh, env()).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(WT_READY_MS * 3);
    expect(settled).toBe(false); // the page's reconnect timing decides
    expect(FakeWS.all).toHaveLength(0);
  });

  it('uses WS when the browser has no WebTransport', async () => {
    const { h, lh } = handlers();
    const p = openLink(opts, lh, { WebSocket: FakeWS as unknown as typeof WebSocket });
    await flush();
    expect(FakeWS.all).toHaveLength(1);
    expect(h.fallbacks).toHaveLength(1);
    FakeWS.all[0].open();
    expect((await p).transport).toBe('ws');
  });

  it('transport ws goes straight to WS', async () => {
    const { h, lh } = handlers();
    const p = openLink({ ...opts, transport: 'ws' }, lh, env());
    expect(FakeWT.all).toHaveLength(0);
    FakeWS.all[0].open();
    expect((await p).transport).toBe('ws');
    expect(h.fallbacks).toEqual([]);
  });

  it('a WS that does not open rejects the link', async () => {
    const { lh } = handlers();
    const p = openLink({ ...opts, transport: 'ws' }, lh, env());
    FakeWS.all[0].serverClose(1006);
    await expect(p).rejects.toThrow(/WebSocket/);
  });

  it('WS link: kinds both ways, close codes 4000+n', async () => {
    const { h, lh } = handlers();
    const p = openLink({ ...opts, transport: 'ws' }, lh, env());
    const ws = FakeWS.all[0];
    ws.open();
    const link = await p;
    expect(ws.binaryType).toBe('arraybuffer');
    await link.write(hex('011f'));
    expect(link.datagram(hex('0102'))).toBe(true);
    expect(ws.sent.map(toHex)).toEqual(['00011f', '010102']);
    ws.serverMsg(hex('00aabb'));
    ws.serverMsg(hex('01ccdd'));
    ws.serverMsg(hex('00')); // an empty stream message: the server's keepalive
    expect(h.stream).toEqual(['aabb']);
    expect(h.dgrams).toEqual(['ccdd']);
    // a bundle: its parts in order, as if they came one by one (an empty stream part is skipped)
    ws.serverMsg(hex('02' + '0001ee' + '0102f0f1' + '0000' + '000111'));
    expect(h.stream).toEqual(['aabb', 'ee', '11']);
    expect(h.dgrams).toEqual(['ccdd', 'f0f1']);
    // inputs are resent with every datagram: a backed-up socket drops them instead of queueing
    ws.bufferedAmount = 1 << 20;
    expect(link.datagram(hex('09'))).toBe(false);
    expect(ws.sent).toHaveLength(2);
    link.close(7, 'dead');
    expect(ws.closedWith).toEqual([[WS_CLOSE_BASE + 7, 'dead']]);
    ws.serverClose(WS_CLOSE_BASE + 7, 'dead');
    expect(h.closed).toEqual([['dead', 7]]);
  });

  it(`WS link: an empty stream message every ${WS_KEEPALIVE_MS} ms while open (under Cloudflare's 100 s idle timeout)`, async () => {
    expect(WS_KEEPALIVE_MS).toBeLessThan(100_000);
    const { lh } = handlers();
    const p = openLink({ ...opts, transport: 'ws' }, lh, env());
    const ws = FakeWS.all[0];
    ws.open();
    await p;
    await vi.advanceTimersByTimeAsync(WS_KEEPALIVE_MS - 1);
    expect(ws.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.sent.map(toHex)).toEqual(['00']);
    await vi.advanceTimersByTimeAsync(WS_KEEPALIVE_MS);
    expect(ws.sent).toHaveLength(2);
    ws.serverClose(1006);
    await vi.advanceTimersByTimeAsync(WS_KEEPALIVE_MS * 3);
    expect(ws.sent).toHaveLength(2); // stopped with the link
  });

  it('WS link: a server close code n arrives as n; a network loss has no code; a bad message ends the link', async () => {
    for (const [code, want] of [[4006, 6], [1006, undefined]] as const) {
      const { h, lh } = handlers();
      const p = openLink({ ...opts, transport: 'ws' }, lh, env());
      const ws = FakeWS.all[FakeWS.all.length - 1];
      ws.open();
      await p;
      ws.serverClose(code, 'x');
      expect(h.closed).toEqual([['x', want]]);
    }
    const { h, lh } = handlers();
    const p = openLink({ ...opts, transport: 'ws' }, lh, env());
    const ws = FakeWS.all[FakeWS.all.length - 1];
    ws.open();
    await p;
    ws.serverMsg(hex('05'));
    expect(ws.closedWith).toEqual([[WS_CLOSE_BASE + 1, 'bad message']]);
    expect(h.closed).toHaveLength(1);
    ws.serverClose(WS_CLOSE_BASE + 1, 'bad message');
    expect(h.closed).toHaveLength(1); // reported once
  });
});

// --- the worker itself -------------------------------------------------------

describe('net.worker transport seam', () => {
  const posted: { t: string; [k: string]: unknown }[] = [];
  let onmessage: ((e: { data: unknown }) => void) | null = null;
  beforeEach(async () => {
    FakeWT.all = [];
    FakeWS.all = [];
    FakeWT.readyMode = 'never';
    posted.length = 0;
    vi.useFakeTimers();
    vi.resetModules();
    const fakeSelf = {
      postMessage: (m: { t: string }) => posted.push(m),
      set onmessage(f: ((e: { data: unknown }) => void) | null) { onmessage = f; },
      get onmessage() { return onmessage; },
    };
    vi.stubGlobal('self', fakeSelf);
    vi.stubGlobal('WebTransport', FakeWT);
    vi.stubGlobal('WebSocket', FakeWS);
    await import('./net.worker');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it(`falls back to WS when WebTransport ready does not resolve within ${WT_READY_MS} ms and says so`, async () => {
    onmessage!({ data: { t: 'connect', url: 'https://h:4566/play', wsUrl: 'ws://h:8166/ws', hash: '', transport: 'wt' } });
    await vi.advanceTimersByTimeAsync(WT_READY_MS);
    expect(posted.map((m) => m.t)).toEqual(['fallback']);
    FakeWS.all[0].open();
    await flush();
    expect(posted[1]).toEqual({ t: 'open', transport: 'ws' });
    // the reliable stream: a JSON command goes out as kind-0 frame bytes, a JSON frame comes back
    onmessage!({ data: { t: 'json', m: { t: 'bye' } } });
    await flush();
    expect(toHex(FakeWS.all[0].sent[0]).slice(0, 4)).toBe('0001'); // kind 0, then netframe type 1 (JSON)
    const frame = fx.valid.find((c) => c.kind === 0 && c.payload)!;
    FakeWS.all[0].serverMsg(hex(frame.message));
    FakeWS.all[0].serverMsg(hex('01' + 'abcd'));
    await flush();
    expect(posted[2]).toEqual({ t: 'json', m: { t: 'join', name: 'テスト' } });
    expect(posted[3].t).toBe('dgram');
    FakeWS.all[0].serverClose(4006, 'replaced');
    expect(posted[4]).toEqual({ t: 'closed', reason: 'replaced', code: 6, transport: 'ws' });
  });

  it('opens over WebTransport when it is ready in time', async () => {
    FakeWT.readyMode = 'resolve';
    onmessage!({ data: { t: 'connect', url: 'https://h:4566/play', wsUrl: 'ws://h:8166/ws', hash: '', transport: 'wt' } });
    await flush();
    expect(posted).toEqual([{ t: 'open', transport: 'wt' }]);
  });
});

describe('WS bundles (wtserve WSKindBundle)', () => {
  it('splits the fixture bundle into its parts, in order', () => {
    expect(fx.bundles.length).toBeGreaterThan(0);
    for (const b of fx.bundles) {
      const m = hex(b.message);
      expect(m[0]).toBe(2);
      const parts = decodeBundle(m.subarray(1));
      expect(parts.map((p) => ({ kind: p.kind, payload: toHex(p.payload) }))).toEqual(b.parts);
    }
  });
  it('throws on a malformed bundle', () => {
    for (const bad of ['0205', '00', '0005aa', '01ffffffffff', '0280']) expect(() => decodeBundle(hex(bad))).toThrow();
    expect(decodeBundle(new Uint8Array(0))).toEqual([]);
  });
  it('asks for bundles in the URL', () => {
    expect(withBundle('wss://a.b/m/8181/ws')).toBe('wss://a.b/m/8181/ws?b=1');
    expect(withBundle('ws://a/ws?x=1')).toBe('ws://a/ws?x=1&b=1');
  });
});
