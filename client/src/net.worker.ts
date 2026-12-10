// ネットワーク専用 Worker。セッションの受信ループをメインスレッド(描画)から切り離す。
// 経路は transport.ts の Link: WebTransport(主経路)か、つながらないときの WebSocket(代替)。
//  - Datagrams  : 入力送信 / スナップショット受信(WebTransport では順不同・欠落OK・HoL blocking なし。
//                 WebSocket では TCP なので遅れることはあっても欠けない)
//  - 信頼配送   : 枠 (u8 type | u32 len LE | payload)。JSON は FR_JSON
//  - 代替       : WebTransport の ready が 4 秒来ない(か握手が失敗した)とき、同じ試行のまま WebSocket に
//                 切り替えて {t:'fallback'} を送る(ページの失敗回数はメインスレッドが数える)
//
//  - 死活監視  : 開いたセッションで Datagram が 1.5 秒途切れた(表示中のみ)か、offline→online の
//                 ネットワーク切り替えで {t:'dead'} を送る(reconnect.ts DeadWatch)。このスレッドは描画で
//                 止まらないので、重いフレームが続いても誤検出しない
//
// 受け取る: {t:'connect',url,wsUrl,hash,transport,lagMs?,visible?}(hash '' = ファイルの本物の証明書: serverCertificateHashes なし。
//             wsUrl null = WebSocket に切り替えない) / {t:'json',m} / {t:'input',buf} / {t:'close'}
//           / {t:'abort'}(bye なしで閉じる: 席は残る) / {t:'visible',v} / {t:'online'} / {t:'offline'}
// 送り出す: {t:'fallback',reason} / {t:'open',transport} / {t:'json',m} / {t:'dgram',buf} / {t:'closed',reason,code,transport} / {t:'dead'}
import { FrameParser, FR_BINARY, FR_JSON, encodeJSON } from './frameparser';
import { LagQueue } from './lagqueue';
import { DeadWatch } from './reconnect';
import { type Link, type Transport, openLink } from './transport';
import { BldState, TerrRows, decodeBinFrame } from './wirebin';
import { lastInputSeq, trimInputs } from './inputtrim';

/** our close code when we give a silent session up (not 0 = bye: the match keeps the seat for the rejoin) */
const CLOSE_DEAD = 7;

// DOM と WebWorker の lib を同時に読むと型が衝突するので、ここでは必要な分だけ型付けする
const ctx = self as unknown as {
  postMessage(m: unknown, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
};

let link: Link | null = null;
/** the transport of the current (or last tried) attempt */
let transport: Transport = 'wt';
let closedSent = false;
/** a close (bye) asked for while the session was still opening: it closes with bye once open */
let byeOnOpen = false;
const watch = new DeadWatch(() => post({ t: 'dead' }), () => performance.now());
let watchTimer: ReturnType<typeof setInterval> | null = null;

// デバッグ遅延 (?lag=<ms>)。0 のときは従来経路のまま。受信(dgram/json)と送信(input/json)は各々1本のキューで順序を保つ
let lag = 0;
let inQ: LagQueue<() => void> | null = null;
let outQ: LagQueue<() => void> | null = null;
let pumpTimer: ReturnType<typeof setInterval> | null = null;
const pump = () => {
  const now = performance.now();
  for (const f of inQ!.drain(now)) f();
  for (const f of outQ!.drain(now)) f();
};
const inbound = (f: () => void) => (inQ ? inQ.push(f, performance.now()) : f());
const outbound = (f: () => void) => (outQ ? outQ.push(f, performance.now()) : f());

const post = (m: unknown, transfer: Transferable[] = []) => ctx.postMessage(m, transfer);
const postIn = (m: unknown, transfer: Transferable[] = []) => inbound(() => post(m, transfer));
const closed = (reason: string, code?: number) => {
  if (closedSent) return;
  closedSent = true;
  if (pumpTimer) { clearInterval(pumpTimer); pumpTimer = null; }
  if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
  watch.close();
  post({ t: 'closed', reason, code, transport });
};

// the reliable stream's frames: JSON goes to the main thread; a broken frame cannot be recovered
const parser = new FrameParser();
const dec = new TextDecoder();
// binary frames (wirebin.ts: the join asks for them with bin:1) become the JSON message they stand for
const bld = new BldState();
// territory patches (bin:1) become whole territory messages
const terr = new TerrRows();
/** WebSocket: the seq of the last input record sent on this session (null: none yet) */
let wsInputSent: number | null = null;
const onStream = (b: Uint8Array) => {
  try {
    parser.push(b, (type, buf) => {
      if (type === FR_BINARY) return postIn({ t: 'json', m: decodeBinFrame(new Uint8Array(buf), bld) });
      if (type !== FR_JSON) return;
      let m = JSON.parse(dec.decode(buf));
      if (m && m.t === 'territory' && !(m = terr.take(m))) return;
      postIn({ t: 'json', m });
    });
  } catch (err) {
    closed('stream: ' + String(err));
    link?.close(1, 'bad frame');
  }
};
const onDatagram = (b: Uint8Array) => {
  watch.datagram();
  const copy = b.slice(); // 独立した ArrayBuffer にしてゼロコピー転送
  postIn({ t: 'dgram', buf: copy.buffer }, [copy.buffer]);
};

ctx.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.t === 'connect') {
    bld.reset(); // a new session starts with a full building list and territory
    terr.reset();
    wsInputSent = null;
    lag = m.lagMs | 0;
    transport = m.transport === 'ws' ? 'ws' : 'wt';
    if (m.visible === false) watch.visibility(false);
    if (lag > 0 && !pumpTimer) {
      inQ = new LagQueue(lag);
      outQ = new LagQueue(lag);
      pumpTimer = setInterval(pump, 2);
    }
    try {
      const l = await openLink({ url: m.url, wsUrl: m.wsUrl ?? null, hash: m.hash ?? '', transport }, {
        onStream,
        onDatagram,
        onClosed: (reason, code) => closed(reason, code),
        onFallback: (reason) => {
          transport = 'ws';
          post({ t: 'fallback', reason });
        },
      });
      if (closedSent) return l.close(CLOSE_DEAD, 'dead'); // given up (abort) while it was opening
      if (byeOnOpen) return l.close(0, 'bye');
      link = l;
      watchTimer = setInterval(() => watch.check(), 250);
      post({ t: 'open', transport: l.transport });
    } catch (err) {
      closed(String(err));
    }
  } else if (m.t === 'json' && link) {
    const l = link;
    outbound(() => { l.write(encodeJSON(m.m)).catch((err) => closed(String(err))); });
  } else if (m.t === 'close') {
    // bye frame first (the match frees a ticket seat at once before the war; the close code 0 says
    // the same if the frame is lost), then FIN and close the session
    const l = link;
    if (!l) {
      byeOnOpen = true;
      return;
    }
    l.write(encodeJSON({ t: 'bye' })).then(() => l.end()).catch(() => {}).finally(() => setTimeout(() => l.close(0, 'bye'), 100));
  } else if (m.t === 'abort') {
    // the main thread gave this session up (dead, or replaced by a new attempt): no bye, the seat stays
    closed('abort');
    link?.close(CLOSE_DEAD, 'dead');
  } else if (m.t === 'visible') {
    watch.visibility(!!m.v);
  } else if (m.t === 'online') {
    watch.online();
  } else if (m.t === 'offline') {
    watch.offline();
  } else if (m.t === 'input' && link) {
    // await しない: 混雑時は捨てられる(最新入力が優先される冗長送信なので問題ない)。
    // WebSocket は届けば必ず届く(TCP)ので、送った記録は二度送らない(sim.TrimInputs)
    const l = link;
    outbound(() => {
      let b: Uint8Array | null = new Uint8Array(m.buf);
      if (l.transport === 'ws') {
        const last = lastInputSeq(b);
        b = wsInputSent === null ? b : trimInputs(b, wsInputSent);
        if (!b) return;
        if (l.datagram(b) && last !== null) wsInputSent = last;
        return;
      }
      l.datagram(b);
    });
  }
};
