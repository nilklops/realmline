// Browser capability checks made before anything is drawn, so a missing
// feature becomes a Japanese message instead of a blank page.

export type Backend = 'webgpu' | 'webgl2';

/** WebGPU when the browser has navigator.gpu, else WebGL2. `?webgl` forces WebGL2. */
export function pickBackend(nav: { gpu?: unknown }, search: string): Backend {
  if (new URLSearchParams(search).has('webgl')) return 'webgl2';
  return nav.gpu ? 'webgpu' : 'webgl2';
}

/**
 * null when WebTransport exists, else the message to show. WebTransport is
 * only exposed in a secure context: a page opened over plain http from
 * another PC on the LAN (not localhost) is not one, so that case gets its
 * own explanation (README: the Chrome flag for the server's address).
 */
export function transportError(g: { WebTransport?: unknown; isSecureContext?: boolean; location?: { origin: string } }): string | null {
  if (typeof g.WebTransport === 'function') return null;
  if (g.isSecureContext === false) {
    const origin = g.location?.origin ?? 'このページのアドレス';
    return `このページは安全な接続（https か localhost）として開かれていないため、ブラウザが WebTransport を使わせません。LAN の別の PC から遊ぶときは、Chrome の chrome://flags/#unsafely-treat-insecure-origin-as-secure に ${origin} を登録して Chrome を再起動してください。`;
  }
  return 'このブラウザは WebTransport に対応していないため、サーバーにつなげません。最新の Chrome か Edge で開いてください。';
}

/** null when a WebGL2 context can be made (the fallback renderer needs it), else the message. */
export function webgl2Error(doc: Document): string | null {
  try {
    const c = doc.createElement('canvas');
    if (c.getContext('webgl2')) return null;
  } catch {
    /* fall through */
  }
  return 'このブラウザでは WebGPU も WebGL2 も使えないため、画面を描けません。ハードウェアアクセラレーションを有効にするか、別のブラウザで開いてください。';
}

/**
 * The message when the WebTransport session could not be opened at all (no
 * 'open'): the usual causes are a certificate hash that no longer matches
 * the server (the server restarted, or its 10-day certificate expired, and
 * this page still has the old hash) and a UDP port that cannot be reached.
 */
export function handshakeError(port: string, reason: string): string {
  const why = reason ? `（詳細: ${reason}）` : '';
  return `サーバーとの暗号化通信を始められませんでした。証明書の情報が古い可能性があります（サーバーの再起動や、証明書の有効期限 10 日切れ）。ページを再読み込みしてください。直らない場合は、サーバーの UDP ${port} 番ポートに届くか（ファイアウォール）を確かめてください。${why}`;
}

/**
 * The message when a session could not be opened at all, by the transport of the last try: a
 * WebTransport handshake (handshakeError), or the WebSocket fallback (no certificate hash or UDP
 * involved: the server or the network is unreachable).
 */
export function connectError(transport: 'wt' | 'ws', port: string, reason: string): string {
  if (transport === 'wt') return handshakeError(port, reason);
  const why = reason ? `（詳細: ${reason}）` : '';
  return `サーバーにつなげませんでした（WebTransport も WebSocket もつながりません）。通信環境を確かめてから、ページを再読み込みしてください。${why}`;
}

/** Which scene a server's /info opens: the battle-room lobby when it says kind "rooms"; a match server has no kind. */
export function routeFor(info: { kind?: unknown }): 'rooms' | 'match' {
  return info.kind === 'rooms' ? 'rooms' : 'match';
}

/**
 * A development override from the query (?server=, ?wt=): honoured in vite dev or on a page served
 * from this machine (localhost), never on the published site, where a link could otherwise point
 * the genuine page, and the account secret and invite key it sends, at another host.
 */
export function devParam(params: URLSearchParams, key: string, dev: boolean, hostname: string): string | null {
  const local = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
  return dev || local ? params.get(key) : null;
}

/**
 * The server whose /info the page asks: ?server=host:port, else in dev (vite) the battle-room lobby
 * on 8300 with ?rooms or the match on 8100, else '' = the server that serves the page (bin/rooms, or
 * Caddy in front of it).
 */
export function defaultServer(params: URLSearchParams, dev: boolean, hostname: string): string {
  const s = devParam(params, 'server', dev, hostname);
  if (s) return s;
  if (!dev) return '';
  return `${hostname}:${params.has('rooms') ? 8300 : 8100}`;
}

/**
 * The origin of /info and the map files: '' (same origin: the published https page) unless
 * ?server= or vite dev names another server, which is then reached with the page's own protocol
 * (an https page never asks a plain http URL: mixed content is blocked).
 */
export function httpBase(params: URLSearchParams, loc: { protocol: string; hostname: string }, dev = false): string {
  const s = defaultServer(params, dev, loc.hostname);
  return s ? `${loc.protocol}//${s}` : '';
}

/**
 * The WebTransport options for a server whose /info hash is hashB64: the self-signed certificate
 * pinned by serverCertificateHashes (local dev), or, with an empty hash (a real certificate from
 * files), no hashes at all, so the browser checks it as any https certificate.
 */
export function wtOptions(hashB64: string): WebTransportOptions {
  const o: WebTransportOptions & { congestionControl?: string } = { congestionControl: 'low-latency' };
  if (hashB64) {
    const value = Uint8Array.from(atob(hashB64), (c) => c.charCodeAt(0));
    o.serverCertificateHashes = [{ algorithm: 'sha-256', value }];
  }
  return o;
}
