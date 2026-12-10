// Boot: capability checks (WebGPU→WebGL2; WebTransport only with ?transport=wt, else the WebSocket
// fallback covers a browser without it), style choice, /info, the network Worker, join → welcome, then
// sim.wasm and the map, then the play scene. Every failure is shown as a Japanese message, never a blank page.
import { CONTEXT_LOST, mayReopen } from './look/glrecover';
import './style.css';
import './ui/kit.css';
import './radio/radio.css';
import { type Backend, connectError, devParam, httpBase, pickBackend, routeFor, transportError, webgl2Error } from './boot';
import { loadGltfOverrides } from './anim/gltf';
import { predictBuild } from './build';
import { MASTER, TUNING, skill, styleLabel } from './master';
import { loadSim } from './predict';
import type { ClientCommand } from './protocol';
import { parseLag } from './lagqueue';
import { CLOSE_LEFT, RECONNECT_GIVE_UP_MS, Reconnector, TokenStore, closeAction, dropWorker, serverErrorAction, watchNetwork } from './reconnect';
import { styleRole } from './prep';
import { Game, type Welcome } from './scene';
import { iconEl, preloadIcons, screenIcons } from './ui/icons';
import { el, installKit } from './ui/kit';
import { installGameChrome } from './ui/native';
import { applyInputMode, pageTouchEnv, touchMode } from './touch/mode';
import { installOrientHint, isAndroid, landscapeOnTouch } from './touch/orient';
import { loadMap, propBoxes } from './terrain';
import { applyExtraProps } from './basecamp';
import { loadGround, matchGround } from './ground';
import { FIRST_SNAPSHOT_MS, FirstSnapshot, type Transport, TransportPicker, forcedTransport, offerOf, serverTransport, withGateKey, wsUrl } from './transport';
import { type MatchEnd, type MatchHandle, type MatchTicket, MatchWatch, joinRefused } from './match';

type Info = { hash: string; port: string; path: string; host?: string; kind?: string; transport?: string; offer?: string };

const $ = (id: string) => document.getElementById(id)!;
const statusEl = $('status');
const welcomeEl = $('welcome');
/**
 * the page's transport choice (the server's default from /info, ws unless it says wt; a battle room's war: the
 * lobby's offer, both = WebTransport first; ?transport= and the settings' 通信方式 override; WebTransport falls back
 * to the WebSocket, and a failure is remembered by this browser for a day)
 */
const transports = new TransportPicker(typeof (globalThis as { WebTransport?: unknown }).WebTransport === 'function', forcedTransport(location.search), localStore());

/** localStorage, or null where it is denied */
function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function setStatus(text: string, state: 'wait' | 'ok' | 'err') {
  statusEl.textContent = text;
  statusEl.dataset.state = state;
}

function chooseStyle(params: URLSearchParams): Promise<string> {
  const s = params.get('style');
  if (s) return Promise.resolve(s);
  return new Promise((resolve) => {
    const picker = $('picker');
    const box = $('styles');
    void preloadIcons(screenIcons('picker', {}));
    for (const id of TUNING.offered_styles) {
      // a card: the style's emblem in a slot frame (its name as the fallback), the name and its role
      const b = el('button', 'picker-card', box);
      b.type = 'button';
      el('span', 'k-slot picker-emblem', b).appendChild(iconEl('styles', id, 256, styleLabel(id)));
      el('span', 'nm', b, styleLabel(id));
      const role = styleRole(id);
      if (role) el('small', '', b, role);
      b.onclick = () => {
        picker.classList.remove('on');
        resolve(id);
      };
    }
    setStatus('', 'ok');
    picker.classList.add('on');
  });
}

/** sessionStorage, or null where it is denied */
function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Reopens the page on WebGL2 after the WebGPU device failed (init or device lost), or after the WebGL context was
 * lost (look/glrecover.ts): the canvas would stay blank. Not more than a few times in a row: then the player is told.
 */
let reopening = false;
function reopenOnWebGL2(why: string) {
  if (reopening) return;
  reopening = true;
  const glLost = why.startsWith(CONTEXT_LOST);
  console.warn(glLost ? 'WebGL context lost:' : 'WebGPU failed:', why);
  const store = sessionStore(), KEY = 'ryoiki.reopens';
  let times: number[] = [];
  try {
    times = JSON.parse(store?.getItem(KEY) ?? '[]') as number[];
  } catch {
    /* a broken value: start over */
  }
  if (!Array.isArray(times)) times = [];
  const ok = mayReopen(times, Date.now());
  try {
    store?.setItem(KEY, JSON.stringify(times));
  } catch {
    /* denied storage: no memory of the reopens */
  }
  if (!ok) {
    setStatus('描画が何度も止まりました。ブラウザを再起動するか、ページを読み込み直してください。', 'err');
    return;
  }
  setStatus(glLost ? '描画が止まったため、開き直します…' : 'WebGPU の描画でエラーが起きたため、WebGL2 で開き直します…', 'err');
  const q = new URLSearchParams(location.search);
  q.set('webgl', '1');
  const next = q.toString();
  // (the same query: assigning it would not load the page again)
  setTimeout(() => (next === location.search.replace(/^\?/, '') ? location.reload() : (location.search = next)), 1500);
}

async function main() {
  // 開発用の上書き: ?server=host:port ?wt=host ?name=… ?style=… ?version=… ?webgl(WebGL2 を強制)
  const params = new URLSearchParams(location.search);
  // without WebTransport the WebSocket fallback connects; only ?transport=wt makes it an error
  const tErr = transports.forced === 'wt' ? transportError(globalThis as { WebTransport?: unknown; isSecureContext?: boolean; location?: { origin: string } }) : null;
  if (tErr) {
    setStatus(tErr, 'err');
    return;
  }
  const backend = pickBackend(navigator as { gpu?: unknown }, location.search);
  if (backend === 'webgl2') {
    const gErr = webgl2Error(document);
    if (gErr) {
      setStatus(gErr, 'err');
      return;
    }
  }
  // 本番ビルドはページと同じオリジンに聞く（https でも混在コンテンツにならない）。vite dev のときは 8100 の
  // ゲームサーバー、?server= はその名前のサーバーにページと同じプロトコルで聞く
  const base = httpBase(params, location, import.meta.env.DEV);
  setStatus('サーバー情報を取得中…', 'wait');
  let info: Info;
  try {
    const r = await fetch(`${base}/info`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    info = await r.json();
  } catch (err) {
    setStatus(`サーバーに届きません (${base || location.host}): ${err}`, 'err');
    return;
  }
  // サーバーの既定の経路（-transport: 既定 ws。wt なら WebTransport を先に試す）。?transport= が優先
  transports.preferred = serverTransport(info);
  // kind "rooms": the battle-room lobby (cmd/rooms) hands each war to runMatch with a ticket
  if (routeFor(info) === 'rooms') {
    const { runRooms } = await import('./rooms/main');
    return runRooms({ info, httpBase: base, params, backend, setStatus, runMatch, transports });
  }
  const style = await chooseStyle(params);
  const host = devParam(params, 'wt', import.meta.env.DEV, location.hostname) ?? (info.host || location.hostname);
  runMatch({ info, httpBase: base, url: `https://${host}:${info.port}${info.path}`, params, backend, style });
}

/** A match to join: from the page (direct) or from the battle-room lobby (ticket + onEnd). */
export interface MatchRun {
  info: Info;
  /** the base of the match's /info and map files: '' (same origin), http(s)://host:port, or the lobby's proxy path (…/m/<port>) */
  httpBase: string;
  /** its WebTransport URL (the WebSocket URL comes from httpBase) */
  url: string;
  params: URLSearchParams;
  backend: Backend;
  style: string;
  /** a lobby war: the ticket goes with the join, and the end of the war goes back to the lobby */
  sortie?: MatchTicket;
}

/**
 * Connects to a match, joins, shows it and keeps it (the 90 s reconnect). A direct join shows a
 * failure on the page; a sortie hands every end (the war over, a refused ticket, a session that
 * cannot go on) to sortie.onEnd, and the lobby disposes of the match.
 */
export function runMatch(o: MatchRun): MatchHandle {
  const { info, httpBase: base, url, params, backend, style, sortie } = o;
  setStatus(`接続中… ${url}`, 'wait');

  // the simulation (Wasm) loads while we connect
  const simP = fetch('./sim.wasm')
    .then((r) => {
      if (!r.ok) throw new Error(`sim.wasm: HTTP ${r.status}`);
      return r.arrayBuffer();
    })
    .then((b) => loadSim(b));
  simP.catch(() => {});

  // a sortie keeps its reconnect token in memory: a token of an earlier match must not take over the ticket join
  // (a battle room passes its own storage, keyed by the ticket: a reload can rejoin the running war)
  const tokens = new TokenStore(sortie ? (sortie.tokens ?? null) : sessionStore());
  // at once, 0.5 s, 1 s, 2 s, then every 3 s; a sortie gives up after RECONNECT_GIVE_UP_MS (its room's 「戦いに戻る」 takes over)
  const reserveMs = MASTER.config.reconnect_reserve_sec * 1000;
  const recon = new Reconnector(sortie ? Math.min(reserveMs, RECONNECT_GIVE_UP_MS) : reserveMs);
  // how this war is reached: the lobby's offer (both: WebTransport first, then the WebSocket), else the page's choice
  const offer = offerOf(info);
  // the WebTransport gate's key (wtserve/gate.go): the ticket for the first join, then the newest welcome's pass
  let pass: string | null = null;
  // the next attempt goes over the WebSocket (WebTransport opened but sent no snapshot)
  let nextWS = false;
  let snapWk: Worker | null = null; // the worker whose WebTransport session the watch is for
  const snap = new FirstSnapshot(() => snapWk === net && giveUpWT());
  // test hook (dev server or ?debug): the connection's events with their time, for client/scripts/xport-check.mjs
  const netLog: { t: number; ev: string; transport?: string; info?: string }[] = [];
  const logNet = (ev: string, transport?: string, info?: string) => {
    if (import.meta.env.DEV || params.has('debug')) netLog.push({ t: Math.round(performance.now()), ev, transport, info });
  };
  if (import.meta.env.DEV || params.has('debug')) (window as unknown as { __net: unknown }).__net = { log: netLog, transports, offer: () => offer };
  const overlay = $('reconnect');
  const watch = new MatchWatch();
  let net: Worker | null = null;
  let connected = false; // the current session has a welcome
  let linkT: Transport = 'wt'; // the transport of the open session (the performance overlay shows it)
  let game: Game | null = null;
  const early: { t: string; [k: string]: unknown }[] = [];
  let failed = false;
  let disposed = false;
  let timer = 0;
  // the end of a sortie (once): the lobby takes it from here
  const end = (e: MatchEnd) => {
    if (failed || !sortie) return;
    failed = true;
    game?.stopBackgroundWork();
    recon.succeed();
    overlay.classList.remove('on', 'mini');
    sortie.onEnd(e);
  };
  const fail = (msg: string) => {
    if (sortie) return end({ kind: 'error', msg });
    failed = true;
    game?.stopBackgroundWork();
    recon.succeed();
    overlay.classList.remove('on', 'mini');
    setStatus(msg, 'err');
  };
  const io = {
    sendInput: (buf: ArrayBuffer) => connected && net?.postMessage({ t: 'input', buf }, [buf]),
    sendJSON: (m: ClientCommand) => connected && net?.postMessage({ t: 'json', m }),
  };

  const start = async (w: Welcome & { simTuning: string; simConfig: string }) => {
    setStatus('地形と演算部を読み込み中…', 'wait');
    try {
      const api = await simP;
      const mapUrl = `${base}${w.mapInfo.url}`;
      // a map whose look says it has one paints its paths and floors from ground.png
      const map = await loadMap(mapUrl, w.mapInfo.size, w.mapInfo.grid);
      const ground = map.hasGround ? await loadGround(mapUrl, w.mapInfo.grid) : null;
      matchGround(map, ground);
      applyExtraProps(map, w.mapInfo); // the warehouses the server placed (basecamp.ts)
      const n = map.hf.n;
      let err = api.simInit(map.hf.h, n, map.hf.size, map.hf.cell, w.simTuning, w.simConfig);
      if (!err) err = api.simSetBoxes(propBoxes(map.hf.props));
      if (err) throw new Error(err);
      const debug = import.meta.env.DEV || params.has('debug');
      await loadGltfOverrides().catch((e) => console.warn('glTF overrides', e));
      if (disposed) return;
      let g: Game;
      try {
        g = await Game.create($('app'), backend, w, map, api, io, debug, reopenOnWebGL2);
      } catch (e) {
        if (backend === 'webgpu') return reopenOnWebGL2(String(e));
        throw e;
      }
      if (disposed) return g.dispose(); // the sortie ended while the match was loading
      game = g;
      // a battle room's war: 「戦場を離れる」 in the settings screen ends the sortie (the room gives the seat to a bot)
      if (sortie?.leave) g.hud.settings.setLeave(() => end({ kind: 'left' }));
      g.transport = linkT === 'ws' ? 'WS' : 'WT';
      g.bindTransport(transports);
      for (const m of early.splice(0)) game.onJSON(m);
      // test hooks for scripts (dev server or ?debug only): drop() closes the session to test the reconnect
      if (debug) (window as unknown as { __rw: unknown }).__rw = { game, input: game.input, skill, tokens, predictBuild, renderStats: () => game!.renderStats(), drop: () => net?.postMessage({ t: 'close' }) };
      // ?perf: per-frame CPU cost, draw calls and GPU time for client/scripts/motion-perf.mjs
      if (params.has('perf')) {
        (window as unknown as { __perf: unknown }).__perf = game.enablePerf();
        // ?perf: the HUD's share of each frame for client/scripts/ui-perf.mjs
        (window as unknown as { __hudPerf: unknown }).__hudPerf = game.enableHudPerf();
        (window as unknown as { __sec: unknown }).__sec = game.enableSections();
      }
      setStatus(sortie ? '出撃しました' : '参加しました', 'ok');
      game.renderer.domElement.focus();
      // the scene (or its prep screen) is up: the caller's loading screen goes after its first frame
      if (sortie?.onReady) {
        const ready = sortie.onReady;
        requestAnimationFrame(() => requestAnimationFrame(() => !disposed && ready()));
      }
    } catch (e) {
      fail(`ゲームを始められません: ${e instanceof Error ? e.message : e}`);
    }
  };

  // one attempt at a time: the caller (recon.due) only lets this run when no
  // join is in flight, so a worker that sent its join is never terminated here
  const connect = () => {
    if (recon.joinPending) return;
    if (net) dropWorker(net); // a dead session or a stuck attempt: closed without bye (the seat stays)
    connected = false;
    snap.cancel();
    const wk = new Worker(new URL('./net.worker.ts', import.meta.url), { type: 'module' });
    net = wk;
    let opened = false; // this attempt's session was established (handshake done)
    // WebTransport gave up in this attempt: counted (and remembered by the browser) only once the WebSocket opens,
    // so an outage of both (the network gone) does not send the next day's joins to the WebSocket
    let wtGaveUp = false;
    const wsU = transports.wsUrlFor(wsUrl(base, location), offer);
    const t = nextWS && wsU ? 'ws' : transports.pickFor(offer);
    nextWS = false;
    wk.onmessage = (e: MessageEvent) => {
      if (wk !== net) return; // an abandoned attempt
      const m = e.data;
      switch (m.t) {
        case 'fallback':
          // WebTransport did not open in time: the same attempt goes on over the WebSocket
          console.warn('WebTransport → WebSocket:', m.reason);
          logNet('fallback', 'ws', String(m.reason));
          wtGaveUp = true;
          recon.stillConnecting(performance.now());
          break;
        case 'open':
          opened = true;
          linkT = m.transport;
          logNet('open', linkT);
          // WebTransport is kept only once a snapshot arrives over it (FIRST_SNAPSHOT_MS); the WebSocket at once
          snapWk = wk;
          if (wtGaveUp && linkT === 'ws') transports.wtFailed();
          if (!snap.opened(linkT, !!wsU)) transports.opened(linkT);
          if (game) game.transport = linkT === 'ws' ? 'WS' : 'WT';
          if (!game) setStatus('接続しました。参加を申し込み中…', 'wait');
          recon.joinSent();
          wk.postMessage({
            t: 'json',
            m: {
              t: 'join', name: params.get('name') ?? 'player', style: game?.w.style ?? style, loadout: game?.w.loadout ?? [],
              version: params.get('version') ?? __DATA_VERSION__, token: tokens.get() ?? undefined, ticket: sortie?.ticket,
              bin: 1, // radar and buildings as binary frames (the worker turns them back into these messages)
            },
          });
          break;
        case 'json':
          if (m.m.t === 'welcome') {
            connected = true;
            logNet(m.m.rejoin ? 'welcome-rejoin' : 'welcome', linkT);
            if (m.m.token) tokens.set(m.m.token); // rotates on every rejoin
            if (m.m.pass) pass = m.m.pass;
            welcomeEl.textContent = JSON.stringify({ ...m.m, simTuning: undefined, simConfig: undefined });
            if (!game) void start(m.m);
            else {
              game.rebind(m.m);
              recon.succeed();
              overlay.classList.remove('on', 'mini');
              game.hud.toast(m.m.rejoin ? '再接続しました' : '保持時間が過ぎたため、新しく参加しました', performance.now(), 3000);
            }
          } else if (m.m.t === 'error' && serverErrorAction(m.m.code, connected, !!game && recon.active) === 'fatal') {
            if (sortie) end(joinRefused(String(m.m.code ?? ''), String(m.m.msg ?? '')));
            else fail(`参加できません: ${m.m.msg} (${m.m.code})`);
          } else if (m.m.t === 'error' && !connected) {
            // a rejoin refused for now (busy): the close that follows lets the schedule retry
          } else {
            const over = sortie ? watch.onJSON(m.m) : null;
            if (game) game.onJSON(m.m);
            else early.push(m.m);
            if (over) end(over);
          }
          break;
        case 'dgram':
          if (snap.datagram()) transports.opened(linkT);
          game?.onDatagram(m.buf);
          break;
        case 'dead':
          // the session went silent or the network switched (net.worker.ts): rejoin with the token at
          // once; the server hands the seat over from the old session, which may still be open there
          if (failed || !game || !connected) break;
          connected = false;
          game.paused = true;
          recon.start(performance.now());
          tick();
          break;
        case 'closed': {
          connected = false;
          logNet('closed', m.transport, `${m.code ?? ''} ${m.reason ?? ''}`);
          snap.cancel();
          if (recon.active) recon.attemptClosed();
          if (failed) break;
          // a sortie whose war is over does not reconnect: back to the lobby
          const over = sortie ? watch.onClosed() : null;
          if (over) return end(over);
          if (!game) {
            // no session at all: most often a stale certificate hash or blocked UDP
            if (!recon.active) fail(opened ? `切断されました: ${m.reason || '理由なし'}` : connectError(m.transport, info.port, m.reason));
            break;
          }
          const act = closeAction(m.code);
          // the seat was given up for good (the player left this war from its room, maybe in another tab)
          if (m.code === CLOSE_LEFT && sortie) return end({ kind: 'left' });
          if (act === 'replaced') fail('別の画面（タブ）が同じキャラクターで接続しました。この画面は止まります。');
          else if (act === 'fatal' && !recon.active) fail(`切断されました: ${m.reason || '理由なし'}`);
          else if (!recon.active) {
            game.paused = true;
            recon.start(performance.now());
            tick();
          }
          break;
        }
      }
    };
    wk.onerror = (e) => {
      if (wk === net && recon.active) recon.attemptClosed(); // a dead worker will not report closed
      if (wk === net && !game) fail(`通信 Worker のエラー: ${e.message}`);
    };
    logNet('connect', t);
    wk.postMessage({
      t: 'connect', url: withGateKey(url, pass ?? sortie?.ticket), wsUrl: wsU, hash: info.hash, transport: t,
      lagMs: parseLag(location.search), visible: document.visibilityState === 'visible',
    });
  };

  // WebTransport opened but no snapshot came over it: remembered as a failure, and the session goes on over the
  // WebSocket at once (the seat is taken back with the token, or before the welcome with the ticket: hold-seats)
  const giveUpWT = () => {
    if (failed) return;
    console.warn(`WebTransport: no snapshot in ${FIRST_SNAPSHOT_MS} ms → WebSocket`);
    logNet('no-snapshot', 'wt');
    transports.wtFailed();
    nextWS = true;
    connected = false;
    if (!game) {
      if (recon.active) recon.attemptClosed();
      connect();
      return;
    }
    game.paused = true;
    const now = performance.now();
    if (!recon.active) recon.start(now);
    else {
      recon.attemptClosed();
      recon.hurry(now);
    }
    tick();
  };

  // reconnect loop: a join with the newest token on the fast-then-slow schedule (one attempt at a time),
  // countdown shown, for the 90 s reserve
  const tick = () => {
    if (!recon.active || failed) return;
    const now = performance.now();
    overlay.textContent = recon.short(now);
    overlay.classList.add('on', 'mini');
    if (recon.expired(now)) {
      // a sortie's seat is still held (hold-seats): its room's 「戦いに戻る」 takes it back with a fresh ticket
      if (!sortie) tokens.clear();
      fail(sortie ? '接続が戻りませんでした。「戦いに戻る」で同じ席に戻れます。' : recon.text(now));
      return;
    }
    if (recon.due(now)) connect();
  };
  timer = window.setInterval(tick, 250);
  // online / offline / visible again: the worker's dead watch hears of it, and a running reconnect tries at once
  const unwatch = watchNetwork(window, document, (m) => net?.postMessage(m), () => {
    if (!recon.active || failed) return;
    recon.hurry(performance.now());
    tick();
  });
  connect();

  return {
    dispose: () => {
      if (disposed) return;
      disposed = failed = true;
      clearInterval(timer);
      snap.cancel();
      unwatch();
      const wk = net;
      net = null;
      connected = false;
      // say goodbye, then stop the worker. Before the war is Active (and from Resolution on) the match
      // gives a ticket holder's seat up at once; during the war it keeps it for the reconnect reserve.
      wk?.postMessage({ t: 'close' });
      setTimeout(() => wk?.terminate(), 1000);
      overlay.classList.remove('on', 'mini');
      game?.dispose();
      game = null;
      const g = window as unknown as { __rw?: unknown };
      if (g.__rw) delete g.__rw;
    },
  };
}

installKit(document.documentElement.style);
// no browser UI on the game's screens: the kit's hover tooltips (a stray title= is taken over too), no right-click menu
installGameChrome(document);
// touch or PC layout from the start (the style picker and the title screens are laid out by it too); a scene
// may switch to touch on the first touch. Portrait on a touch screen: the 「横向き」 hint over everything.
applyInputMode(document, touchMode(pageTouchEnv()));
installOrientHint(document, window, () => document.documentElement.getAttribute('data-input') === 'touch');
// Android: a tap goes fullscreen + landscape (the lobby and the war; again after leaving fullscreen)
if (isAndroid(navigator.userAgent)) landscapeOnTouch(window, () => !!document.fullscreenElement, document.documentElement, screen.orientation as never);
main().catch((e) => setStatus(`起動に失敗しました: ${e}`, 'err'));
