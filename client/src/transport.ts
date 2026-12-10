// The transport seam (docs/deploy/rooms-tunnel.md): one game session is
// a Link, over a WebSocket on the page's HTTP(S) origin (it passes Cloudflare's proxy and Tunnel) or over
// WebTransport (HTTP/3 over UDP, straight to the server: far less late data and jitter on a lossy line).
//
//  - Offer: what the server says a session may use. A page's own servers say it in /info "transport" (ws | wt);
//    a battle room's war says it in the sortie's info.offer (the lobby's -war-transport: both | ws | wt).
//    both (and wt) = WebTransport first, the WebSocket when it fails; ws = the WebSocket only.
//  - pick: the page's own servers (/info default, ?transport=, this page's failures in a row).
//  - pickFor (a war's sessions): forced (?transport=ws|wt, else the settings' 通信方式) beats everything; then the offer; on a
//    WebTransport offer the WebSocket is still taken at once when the browser has no WebTransport, when this page
//    saw WT_FAILS_FOR_WS failures in a row, or when this browser saw WebTransport fail within WT_FORGET_MS
//    (localStorage: the next join of the day does not wait for it again). An opened WebTransport session forgets it.
//  - openLink: a WebTransport attempt whose `ready` does not come within WT_READY_MS (or whose handshake fails) is
//    given up and the same attempt goes on over the WebSocket (onFallback). The caller also gives WebTransport up
//    when the session opened but no datagram came within FIRST_SNAPSHOT_MS (main.ts runMatch).
//  - WS framing (wtserve/ws.go): every binary message is byte 0 = kind (WS_STREAM reliable-stream
//    bytes, WS_DATAGRAM one datagram), then the payload. Close codes are the WebTransport ones:
//    application code n travels as WebSocket status 4000+n. The fixture fixtures/wsframes.json pins
//    the bytes for this file and the Go side. An empty stream message is a keepalive (both sides send
//    one every 30 s, so a proxy's idle timeout, Cloudflare's 100 s, never closes a quiet session).
//
// No DOM: net.worker.ts runs it.
import { wtOptions } from './boot';

export type Transport = 'wt' | 'ws';
/** what a server offers: both = WebTransport first, then the WebSocket */
export type Offer = 'ws' | 'wt' | 'both';
/** the settings' 通信方式: auto = the server's offer */
export type TransportPref = 'auto' | Transport;

/** a WebTransport attempt not ready within this long moves to the WebSocket */
export const WT_READY_MS = 1800;
/** an opened WebTransport session whose first datagram (snapshot) does not come within this long is given up */
export const FIRST_SNAPSHOT_MS = 3000;
/** this many WebTransport failures in a row in this page: later sessions start on the WebSocket */
export const WT_FAILS_FOR_WS = 2;
/** a WebTransport failure is remembered by this browser this long (the next joins go to the WebSocket at once) */
export const WT_FORGET_MS = 24 * 3600_000;
/** localStorage keys: the time of the last WebTransport failure; the settings' 通信方式 */
export const WT_FAILED_KEY = 'ryoiki.wtFailedAt';
export const TRANSPORT_PREF_KEY = 'ryoiki.transport';

/** a session sends an empty stream message this often (wtserve.WSKeepalive) */
export const WS_KEEPALIVE_MS = 30_000;

export function chooseTransport(env: { hasWT: boolean; forced: Transport | null; wtFailures: number; preferred?: Transport; remembered?: boolean }): Transport {
  if (env.forced) return env.forced;
  if (env.preferred === 'ws' || !env.hasWT || env.wtFailures >= WT_FAILS_FOR_WS || env.remembered) return 'ws';
  return 'wt';
}

/** the server's default transport from its /info: 'wt' only when it says so (and from an older server without the field) */
export function serverTransport(info: { transport?: unknown }): Transport {
  return info.transport === 'ws' ? 'ws' : 'wt';
}

/** a sortie's offer (info.offer from the lobby), null when it has none (an older lobby, the town) */
export function offerOf(info: { offer?: unknown }): Offer | null {
  return info.offer === 'ws' || info.offer === 'wt' || info.offer === 'both' ? info.offer : null;
}

/** ?transport=ws forces the WebSocket, ?transport=wt forces WebTransport (and forbids the WebSocket); anything else: null */
export function forcedTransport(search: string): Transport | null {
  const t = new URLSearchParams(search).get('transport');
  return t === 'ws' || t === 'wt' ? t : null;
}

type StoreLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function getKey(s: StoreLike | null, k: string): string | null {
  try {
    return s?.getItem(k) ?? null;
  } catch {
    return null;
  }
}
function setKey(s: StoreLike | null, k: string, v: string | null): void {
  try {
    if (v === null) s?.removeItem(k);
    else s?.setItem(k, v);
  } catch {
    /* storage denied: this page only */
  }
}

/** the settings' 通信方式 (auto when unset or unknown) */
export function loadTransportPref(s: StoreLike | null): TransportPref {
  const v = getKey(s, TRANSPORT_PREF_KEY);
  return v === 'ws' || v === 'wt' ? v : 'auto';
}

export function saveTransportPref(s: StoreLike | null, v: TransportPref): void {
  setKey(s, TRANSPORT_PREF_KEY, v === 'auto' ? null : v);
}

/**
 * The page's transport choice across its sessions (town, rooms, sorties, reconnects): the WebTransport
 * failures in a row (a fallback counts as one, an opened WebTransport session resets them), and this
 * browser's memory of a recent failure (store: localStorage; null = this page only).
 */
export class TransportPicker {
  wtFailures = 0;
  /** the server's default (serverTransport of the first /info): 'wt' until it is known */
  preferred: Transport = 'wt';
  /** the settings' 通信方式 (forced by ?transport= when that is given) */
  pref: TransportPref;
  private memFailedAt = 0;

  constructor(
    readonly hasWT: boolean,
    private readonly queryForced: Transport | null,
    private readonly store: StoreLike | null = null,
    private readonly now: () => number = Date.now,
  ) {
    this.pref = loadTransportPref(store);
  }

  /** ?transport=: forces every session of the page (null = none) */
  get forced(): Transport | null {
    return this.queryForced;
  }

  /** a war's sessions: ?transport= first, else the settings' 通信方式 (null = automatic) */
  get warForced(): Transport | null {
    return this.queryForced ?? (this.pref === 'auto' ? null : this.pref);
  }

  setPref(v: TransportPref): void {
    this.pref = v;
    saveTransportPref(this.store, v);
  }

  /** this browser saw WebTransport fail within WT_FORGET_MS */
  get remembered(): boolean {
    const at = Number(getKey(this.store, WT_FAILED_KEY)) || this.memFailedAt;
    const t = this.now();
    return at > 0 && t - at < WT_FORGET_MS && at <= t + 60_000;
  }

  /** the page's own servers (the lobby, the town): their /info default, ?transport=, this page's failures */
  pick(): Transport {
    return chooseTransport({ hasWT: this.hasWT, forced: this.forced, wtFailures: this.wtFailures, preferred: this.preferred });
  }

  /**
   * The transport to start a war's session on when its lobby offers offer (null: no offer, as pick()): forced
   * (?transport=, the settings) first; ws: the WebSocket; wt: WebTransport only; both: WebTransport unless this
   * browser lacks it or it failed lately (this page twice, or this browser within WT_FORGET_MS).
   */
  pickFor(offer: Offer | null): Transport {
    if (!offer) return this.pick();
    const f = this.warForced;
    if (f) return f;
    if (offer === 'ws' || offer === 'wt') return offer;
    return chooseTransport({ hasWT: this.hasWT, forced: null, wtFailures: this.wtFailures, remembered: this.remembered });
  }

  /** the WS URL to give the worker: null when the WebSocket is not allowed (?transport=wt or the settings' WebTransport; an offer of wt only) */
  wsUrlFor(url: string, offer: Offer | null = null): string | null {
    if (!offer) return this.forced === 'wt' ? null : url;
    const f = this.warForced;
    if (f) return f === 'wt' ? null : url;
    return offer === 'wt' ? null : url;
  }

  wtFailed(): void {
    this.wtFailures++;
    this.memFailedAt = this.now();
    setKey(this.store, WT_FAILED_KEY, String(this.memFailedAt));
  }

  opened(t: Transport): void {
    if (t !== 'wt') return;
    this.wtFailures = 0;
    this.memFailedAt = 0;
    setKey(this.store, WT_FAILED_KEY, null);
  }
}

/**
 * Watches a WebTransport session that opened for its first datagram (a snapshot): none within ms and the
 * session is given up (onStall: the caller goes on over the WebSocket). A WebSocket session, or one without a
 * WebSocket to fall back to, is not watched.
 */
export class FirstSnapshot {
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly onStall: () => void, private readonly ms = FIRST_SNAPSHOT_MS) {}

  /** a session opened: true when it is now watched (WebTransport is confirmed only by its first datagram) */
  opened(t: Transport, canFallBack: boolean): boolean {
    this.cancel();
    if (t !== 'wt' || !canFallBack) return false;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onStall();
    }, this.ms);
    return true;
  }

  /** a datagram arrived: true for the first one of a watched session */
  datagram(): boolean {
    if (!this.timer) return false;
    this.cancel();
    return true;
  }

  get watching(): boolean {
    return this.timer !== null;
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** url with the gate key k= (wtserve/gate.go: a battle ticket or a welcome's pass); url as it is without one */
export function withGateKey(url: string, key: string | null | undefined): string {
  if (!key) return url;
  return url + (url.includes('?') ? '&' : '?') + 'k=' + encodeURIComponent(key);
}

/**
 * The WebSocket URL of a server whose HTTP base is httpBase (boot.ts httpBase, plus /m/<port> for a
 * match): ws(s) on the base's origin, or on the page's host when the base is a same-origin path
 * ('' or /m/<port>) — wss on an https page, ws on an http one.
 */
export function wsUrl(httpBase: string, loc: { protocol: string; host: string }): string {
  if (/^https?:\/\//.test(httpBase)) return httpBase.replace(/^http/, 'ws') + '/ws';
  return `${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}${httpBase}/ws`;
}

// --- WS framing ----------------------------------------------------------------

export const WS_STREAM = 0;
export const WS_DATAGRAM = 1;
/**
 * S->C only, asked for with the query b=1 (openWS always asks): several stream / datagram messages in one, each
 * u8 kind | uvarint length | bytes (wtserve WSKindBundle: the server sends what one tick wrote as one message)
 */
export const WS_BUNDLE = 2;
/** application close code n = WebSocket status WS_CLOSE_BASE + n */
export const WS_CLOSE_BASE = 4000;
/** a socket with more than this waiting to be sent drops input datagrams (they are resent with the next) */
const WS_MAX_BUFFERED = 64 * 1024;

export function encodeWS(kind: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const m = new Uint8Array(1 + payload.length);
  m[0] = kind;
  m.set(payload, 1);
  return m;
}

/** kind and payload (a view into m) of one message; throws on an empty message or an unknown kind */
export function decodeWS(m: Uint8Array): { kind: number; payload: Uint8Array } {
  if (m.length === 0) throw new Error('empty websocket message');
  if (m[0] > WS_DATAGRAM) throw new Error(`unknown websocket message kind ${m[0]}`);
  return { kind: m[0], payload: m.subarray(1) };
}

/** the parts of a WS_BUNDLE message's payload (views into b) in order; throws when it is malformed */
export function decodeBundle(b: Uint8Array): { kind: number; payload: Uint8Array }[] {
  const out: { kind: number; payload: Uint8Array }[] = [];
  let o = 0;
  while (o < b.length) {
    const kind = b[o++];
    if (kind > WS_DATAGRAM) throw new Error(`bad bundle part kind ${kind}`);
    let n = 0, mul = 1, k = 0;
    for (;; k++) {
      if (o >= b.length || k >= 5) throw new Error('bad bundle length');
      const c = b[o++];
      n += (c & 0x7f) * mul;
      if (c < 0x80) break;
      mul *= 128;
    }
    if (n > b.length - o) throw new Error('bundle part too long');
    out.push({ kind, payload: b.subarray(o, o + n) });
    o += n;
  }
  return out;
}

/** url with the query b=1 (bundles wanted) */
export function withBundle(url: string): string {
  return url + (url.includes('?') ? '&' : '?') + 'b=1';
}

// --- links ---------------------------------------------------------------------

export interface LinkOptions {
  /** the WebTransport URL */
  url: string;
  /** the WebSocket URL, or null when the WebSocket is not allowed (?transport=wt, an offer of wt only) */
  wsUrl: string | null;
  /** /info's certificate hash ('' = a real certificate) */
  hash: string;
  transport: Transport;
}

export interface LinkHandlers {
  /** bytes of the reliable stream, in order (any split) */
  onStream(b: Uint8Array): void;
  onDatagram(b: Uint8Array): void;
  /** the open link ended (once): the peer's or our close code n, none for a network loss */
  onClosed(reason: string, code?: number): void;
  /** the WebTransport attempt was given up and the attempt goes on over the WebSocket */
  onFallback?(why: string): void;
}

/** one open game session */
export interface Link {
  readonly transport: Transport;
  /** reliable stream bytes */
  write(b: Uint8Array): Promise<void>;
  /** ends our side of the reliable stream (WebTransport FIN; nothing on the WebSocket) */
  end(): Promise<void>;
  /** unreliable: dropped when the transport is backed up (false: dropped here, before it was sent) */
  datagram(b: Uint8Array): boolean;
  close(code: number, reason: string): void;
}

export interface LinkEnv {
  WebTransport?: typeof WebTransport;
  WebSocket: typeof WebSocket;
}

/**
 * Opens a session: over WebTransport (given up after WT_READY_MS, or on a failed handshake, when a
 * WS URL is given), else / then over the WebSocket. Rejects when no transport could open.
 */
export async function openLink(o: LinkOptions, h: LinkHandlers, env: LinkEnv = globalThis as unknown as LinkEnv): Promise<Link> {
  if (o.transport === 'wt') {
    if (typeof env.WebTransport !== 'function') {
      if (!o.wsUrl) throw new Error('このブラウザは WebTransport に対応していません');
      h.onFallback?.('no WebTransport');
    } else {
      try {
        return await openWT(o.url, o.hash, h, env.WebTransport, o.wsUrl ? WT_READY_MS : 0);
      } catch (err) {
        if (!o.wsUrl) throw err;
        h.onFallback?.(String(err));
      }
    }
  }
  if (!o.wsUrl) throw new Error('WebSocket が使えません');
  return openWS(o.wsUrl, h, env.WebSocket);
}

async function openWT(url: string, hash: string, h: LinkHandlers, WT: typeof WebTransport, readyMs: number): Promise<Link> {
  const wt = new WT(url, wtOptions(hash));
  wt.ready.catch(() => {}); // a given-up attempt may still fail later
  wt.closed.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await (readyMs > 0
      ? Promise.race([wt.ready, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`WebTransport not ready in ${readyMs} ms`)), readyMs)))])
      : wt.ready);
  } catch (err) {
    try { wt.close(); } catch { /* not open */ }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  const bidi = await wt.createBidirectionalStream();
  const streamWriter = bidi.writable.getWriter();
  const dg = wt.datagrams as WebTransportDatagramDuplexStream & { createWritable?: () => WritableStream<Uint8Array> };
  const dgWriter = (dg.createWritable ? dg.createWritable() : dg.writable).getWriter();

  let done = false;
  const closed = (reason: string, code?: number) => {
    if (done) return;
    done = true;
    h.onClosed(reason, code);
  };
  wt.closed.then((info) => closed(info?.reason ?? '', info?.closeCode)).catch((err) => closed(String(err)));
  void pump(bidi.readable, h.onStream);
  void pump(wt.datagrams.readable, h.onDatagram);
  return {
    transport: 'wt',
    write: (b) => streamWriter.write(b),
    end: () => streamWriter.close(),
    // not awaited: under congestion WebTransport drops it (inputs are resent with the next datagram)
    datagram: (b) => {
      void dgWriter.write(b).catch(() => {});
      return true;
    },
    close: (code, reason) => {
      try { wt.close({ closeCode: code, reason }); } catch { /* already closed */ }
    },
  };
}

/** reads r until it ends or fails (the session's closed promise reports why) */
async function pump(r: ReadableStream<Uint8Array>, on: (b: Uint8Array) => void): Promise<void> {
  const reader = r.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      on(value);
    }
  } catch {
    /* closed */
  }
}

function openWS(url: string, h: LinkHandlers, WS: typeof WebSocket): Promise<Link> {
  return new Promise((resolve, reject) => {
    const ws = new WS(withBundle(url));
    ws.binaryType = 'arraybuffer';
    let open = false;
    let done = false;
    let keepalive: ReturnType<typeof setInterval> | undefined;
    const closed = (reason: string, code?: number) => {
      clearInterval(keepalive);
      if (done) return;
      done = true;
      h.onClosed(reason, code);
    };
    const close = (code: number, reason: string) => {
      try { ws.close(WS_CLOSE_BASE + code, reason); } catch { /* already closed */ }
    };
    const link: Link = {
      transport: 'ws',
      write: (b) => {
        try {
          ws.send(encodeWS(WS_STREAM, b));
          return Promise.resolve();
        } catch (err) {
          return Promise.reject(err);
        }
      },
      end: () => Promise.resolve(),
      datagram: (b) => {
        if (ws.readyState !== WS.OPEN || ws.bufferedAmount > WS_MAX_BUFFERED) return false;
        try {
          ws.send(encodeWS(WS_DATAGRAM, b));
          return true;
        } catch {
          return false; // closing
        }
      },
      close,
    };
    ws.onopen = () => {
      open = true;
      keepalive = setInterval(() => {
        if (ws.readyState !== WS.OPEN || ws.bufferedAmount > 0) return; // something is being sent anyway
        try { ws.send(encodeWS(WS_STREAM, new Uint8Array(0))); } catch { /* closing */ }
      }, WS_KEEPALIVE_MS);
      resolve(link);
    };
    ws.onclose = (e: CloseEvent) => {
      if (!open) return reject(new Error(`WebSocket を開けません (${e.code}${e.reason ? ` ${e.reason}` : ''})`));
      closed(e.reason, e.code >= WS_CLOSE_BASE && e.code < WS_CLOSE_BASE + 1000 ? e.code - WS_CLOSE_BASE : undefined);
    };
    ws.onmessage = (e: MessageEvent) => {
      if (done) return;
      let ms: { kind: number; payload: Uint8Array }[];
      try {
        if (!(e.data instanceof ArrayBuffer)) throw new Error('text message');
        const b = new Uint8Array(e.data);
        ms = b.length > 0 && b[0] === WS_BUNDLE ? decodeBundle(b.subarray(1)) : [decodeWS(b)];
      } catch {
        close(1, 'bad message');
        closed('bad message', 1);
        return;
      }
      for (const m of ms) {
        if (done) return;
        if (m.kind === WS_STREAM) {
          if (m.payload.length > 0) h.onStream(m.payload); // empty: the server's keepalive
        } else h.onDatagram(m.payload);
      }
    };
  });
}
