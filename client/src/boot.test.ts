import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { connectError, handshakeError, pickBackend, transportError } from './boot';

describe('boot', () => {
  it('picks WebGL2 when navigator.gpu is missing', () => {
    expect(pickBackend({}, '')).toBe('webgl2');
    expect(pickBackend({ gpu: undefined }, '?style=ranger')).toBe('webgl2');
  });
  it('picks WebGPU when navigator.gpu exists, unless ?webgl forces WebGL2', () => {
    expect(pickBackend({ gpu: {} }, '')).toBe('webgpu');
    expect(pickBackend({ gpu: {} }, '?webgl')).toBe('webgl2');
    expect(pickBackend({ gpu: {} }, '?style=guardian&webgl=1')).toBe('webgl2');
  });
  it('returns a Japanese error string when WebTransport is missing', () => {
    const msg = transportError({});
    expect(msg).toBeTypeOf('string');
    expect(msg).toMatch(/WebTransport/);
    expect(msg).toMatch(/[ぁ-んァ-ン一-龯]/);
    expect(transportError({ WebTransport: function () {} })).toBeNull();
  });
  it('explains a failed handshake (stale certificate hash, blocked UDP) in Japanese', () => {
    const msg = handshakeError('4500', 'WebTransportError: Opening handshake failed.');
    expect(msg).toMatch(/証明書/);
    expect(msg).toMatch(/再読み込み/);
    expect(msg).toMatch(/UDP 4500/);
    expect(msg).toMatch(/Opening handshake failed/);
    expect(handshakeError('4501', '')).not.toMatch(/詳細/);
  });
  it('names the transport that could not open: WebTransport (certificate, UDP) or the WebSocket fallback', () => {
    expect(connectError('wt', '4566', 'x')).toBe(handshakeError('4566', 'x'));
    const msg = connectError('ws', '4566', 'WebSocket を開けません (1006)');
    expect(msg).toMatch(/WebSocket/);
    expect(msg).toMatch(/再読み込み/);
    expect(msg).toMatch(/1006/);
    expect(msg).not.toMatch(/証明書/);
  });
  it('explains an insecure origin (LAN over http) instead of blaming the browser', () => {
    const msg = transportError({ isSecureContext: false, location: { origin: 'http://192.168.1.20:8100' } });
    expect(msg).toMatch(/unsafely-treat-insecure-origin-as-secure/);
    expect(msg).toMatch(/http:\/\/192\.168\.1\.20:8100/);
    expect(transportError({ isSecureContext: true })).toMatch(/対応していない/);
  });
});

describe('route from /info', () => {
  it('opens the battle-room lobby when /info says kind "rooms", else the match', async () => {
    const { routeFor } = await import('./boot');
    expect(routeFor({ kind: 'town' })).toBe('match');
    expect(routeFor({ kind: 'rooms' })).toBe('rooms'); // cmd/rooms, the battle-room prototype
    expect(routeFor({ kind: 'match' })).toBe('match');
    expect(routeFor({})).toBe('match'); // today's match server has no kind
    expect(routeFor({ kind: 'other' })).toBe('match');
  });
  it('the default server is the lobby on 8300 with ?rooms in dev, the match on 8100 otherwise; the page origin in a build', async () => {
    const { defaultServer } = await import('./boot');
    expect(defaultServer(new URLSearchParams('?rooms'), true, 'h')).toBe('h:8300');
    expect(defaultServer(new URLSearchParams(''), true, 'h')).toBe('h:8100');
    expect(defaultServer(new URLSearchParams('?server=x:8100&rooms'), true, 'h')).toBe('x:8100');
    expect(defaultServer(new URLSearchParams('?rooms'), false, 'h')).toBe(''); // same origin
    expect(defaultServer(new URLSearchParams('?server=x:8166'), false, 'localhost')).toBe('x:8166'); // the built page on this machine
    // the published site: a link must not point the page (and the account secret it sends) at another host
    expect(defaultServer(new URLSearchParams('?server=evil.example:443'), false, 'game.example')).toBe('');
  });
});

describe('devParam (?server=, ?wt=)', () => {
  it.each([
    [true, 'game.example', 'x'], // vite dev
    [false, 'localhost', 'x'],
    [false, '127.0.0.1', 'x'],
    [false, '[::1]', 'x'],
    [false, 'game.example', null], // the published site ignores them
    [false, 'localhost.evil.example', null],
  ])('dev %s on %s → %j', async (dev, host, want) => {
    const { devParam } = await import('./boot');
    expect(devParam(new URLSearchParams('?wt=x'), 'wt', dev, host)).toBe(want);
    expect(devParam(new URLSearchParams(''), 'wt', dev, host)).toBe(null);
  });
});

describe('httpBase', () => {
  const loc = (protocol: string) => ({ protocol, hostname: 'game.example' });
  it.each([
    ['', 'https:', false, ''], // the published page: /info and maps on its own origin
    ['', 'http:', false, ''],
    ['?server=localhost:8166', 'http:', false, ''], // the published page ignores ?server=
    ['?server=play.example:8443', 'https:', true, 'https://play.example:8443'], // follows the page: no mixed content
    ['?rooms', 'http:', true, 'http://game.example:8300'], // vite dev defaults
    ['', 'http:', true, 'http://game.example:8100'],
    ['?server=localhost:8166', 'http:', true, 'http://localhost:8166'],
  ])('%s on %s (dev %s) → %j', async (q, protocol, dev, want) => {
    const { httpBase } = await import('./boot');
    expect(httpBase(new URLSearchParams(q), loc(protocol), dev)).toBe(want);
  });
});

describe('wtOptions', () => {
  it('pins the certificate by its hash when /info has one', async () => {
    const { wtOptions } = await import('./boot');
    const o = wtOptions(btoa('\x01\x02\x03')) as { serverCertificateHashes?: { algorithm: string; value: Uint8Array }[]; congestionControl?: string };
    expect(o.serverCertificateHashes).toHaveLength(1);
    expect(o.serverCertificateHashes![0].algorithm).toBe('sha-256');
    expect(Array.from(o.serverCertificateHashes![0].value)).toEqual([1, 2, 3]);
    expect(o.congestionControl).toBe('low-latency');
  });
  it('omits serverCertificateHashes when the hash is empty (a public certificate from files)', async () => {
    const { wtOptions } = await import('./boot');
    const o = wtOptions('');
    expect('serverCertificateHashes' in o).toBe(false);
    expect((o as { congestionControl?: string }).congestionControl).toBe('low-latency');
  });
});

describe('noHardcodedHttp', () => {
  it('no client source builds a plain http:// URL from a template (mixed content on the https page)', () => {
    const root = new URL('.', import.meta.url);
    const files = readdirSync(root, { recursive: true }).filter(
      (f) => /\.(ts|tsx|js)$/.test(f) && !/\.test\.(ts|tsx|js)$/.test(f),
    );
    expect(files.length).toBeGreaterThan(20);
    const bad = files.filter((f) => readFileSync(new URL(f, root), 'utf8').includes('`http://${'));
    expect(bad).toEqual([]);
  });
});
