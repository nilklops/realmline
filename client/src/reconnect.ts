// Reconnect (GDD §3.2, server/reconnect.go): the server keeps a dropped
// character for reconnect_reserve_sec (90 s). The latest welcome token is
// kept in sessionStorage (it rotates on every rejoin, so it is replaced each
// time); after a disconnect the client joins again with it on a fast-then-slow
// schedule (reconnectSchedule) with a visible countdown until the reserve is
// over. Phones switch networks (Wi-Fi <-> 4G/5G) without the old session ever
// closing: DeadWatch calls a silent session dead after DEAD_MS without a
// datagram, or on online after offline, and the rejoin takes the seat over
// from the old session on the server. Pure logic, no DOM.

export const TOKEN_KEY = 'ryoiki.token';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The newest reconnect token: sessionStorage when it works, else memory. */
export class TokenStore {
  private mem: string | null = null;
  constructor(private readonly s: StorageLike | null) {}

  get(): string | null {
    try {
      const v = this.s?.getItem(TOKEN_KEY);
      if (v) return v;
    } catch {
      /* storage denied: memory only */
    }
    return this.mem;
  }

  set(token: string): void {
    this.mem = token;
    try {
      this.s?.setItem(TOKEN_KEY, token);
    } catch {
      /* memory only */
    }
  }

  clear(): void {
    this.mem = null;
    try {
      this.s?.removeItem(TOKEN_KEY);
    } catch {
      /* nothing to do */
    }
  }
}

/** ms before reconnect attempt n (0 = the first): at once, 500 ms, 1 s, 2 s, then every 3 s. */
export function reconnectSchedule(attempt: number): number {
  return attempt <= 0 ? 0 : attempt === 1 ? 500 : attempt === 2 ? 1000 : attempt === 3 ? 2000 : 3000;
}

/** a session that sent no datagram for this long while the page is visible is dead */
export const DEAD_MS = 1500;
/** a gap this long between two checks means the checker itself was stalled (frozen timers, busy thread) */
const STALL_MS = 1000;

/**
 * Dead-session detection for a live session (the servers send a snapshot
 * datagram to every member several times a second). Armed by the first
 * datagram; fires onDead once (then disarms until datagrams flow again) when:
 * no datagram for DEAD_MS while visible (check() is polled, every 250 ms), or
 * online() after offline() (a network switch). Hidden time does not count:
 * coming back to visible starts a fresh DEAD_MS window.
 */
export class DeadWatch {
  private armed = false;
  private last = 0;
  private lastCheck = 0;
  private visible = true;
  private wentOffline = false;
  private closed = false;

  constructor(private readonly onDead: () => void, private readonly now: () => number) {}

  datagram(): void {
    if (this.closed) return;
    this.last = this.lastCheck = this.now();
    this.armed = true;
  }

  visibility(visible: boolean): void {
    if (visible && !this.visible) this.last = this.lastCheck = this.now();
    this.visible = visible;
  }

  offline(): void {
    this.wentOffline = true;
  }

  online(): void {
    if (!this.wentOffline) return;
    this.wentOffline = false;
    this.fire();
  }

  check(): void {
    if (!this.armed || !this.visible) return;
    const t = this.now();
    if (t - this.lastCheck > STALL_MS) this.last = t; // we were not looking: a fresh window, not silence
    this.lastCheck = t;
    if (t - this.last >= DEAD_MS) this.fire();
  }

  /** the session ended (closed or replaced): nothing to watch any more */
  close(): void {
    this.closed = true;
    this.armed = false;
  }

  private fire(): void {
    if (!this.armed) return;
    this.armed = false;
    this.onDead();
  }
}

/**
 * Retry timing after a disconnect: attempt n starts schedule(n) ms after
 * attempt n-1 (the first at once), until the reserve is over. Only one attempt runs at a time. An
 * attempt that has sent its join is never abandoned: the server may already
 * have taken the seat and rotated the token, and only that attempt's welcome
 * carries the new one. The next attempt starts after the current one reports
 * closed, or (still connecting, no join sent) after connectTimeoutMs.
 */
/**
 * How long a reconnect attempt may stay connecting (no join sent) before the next one replaces it.
 * Clearly longer than transport.ts WT_READY_MS (1.8 s): the worker's WebTransport timer starts a little
 * after the attempt, and its `fallback` message must arrive before the attempt is replaced, or the
 * WebTransport failure is never counted and a network that drops UDP never gets the WebSocket.
 */
export const CONNECT_TIMEOUT_MS = 4000;

/**
 * A battle room's war gives the automatic reconnect up after this long (or the seat reserve, when shorter):
 * the room then shows 「戦いに戻る」, which takes the held seat back with a fresh ticket.
 */
export const RECONNECT_GIVE_UP_MS = 60_000;

export class Reconnector {
  private t0 = 0;
  private next = 0;
  private at = 0;
  private n = 0;
  /** none: no attempt running; connecting: transport opening, no join yet; joining: join sent, waiting for welcome or close */
  attempt: 'none' | 'connecting' | 'joining' = 'none';
  active = false;

  constructor(
    readonly reserveMs: number,
    readonly schedule: (attempt: number) => number = reconnectSchedule,
    readonly connectTimeoutMs = CONNECT_TIMEOUT_MS,
  ) {}

  start(now: number): void {
    this.t0 = now;
    this.n = 0;
    this.next = now + this.schedule(0);
    this.attempt = 'none';
    this.active = true;
  }

  succeed(): void {
    this.active = false;
    this.attempt = 'none';
  }

  expired(now: number): boolean {
    return now - this.t0 >= this.reserveMs;
  }

  /**
   * true when a new attempt should start now (the caller may then drop a
   * still-connecting attempt that never sent its join); records the new attempt.
   */
  due(now: number): boolean {
    if (!this.active || this.expired(now) || now < this.next) return false;
    if (this.attempt === 'joining') return false;
    if (this.attempt === 'connecting' && now - this.at < this.connectTimeoutMs) return false;
    this.attempt = 'connecting';
    this.at = now;
    this.n++;
    this.next = now + this.schedule(this.n);
    return true;
  }

  /**
   * The network is back (online, or the page visible again): the next attempt
   * starts now and the schedule starts over. A still-connecting attempt (it
   * may have been opened on the dead network) is replaced; a join in flight
   * is kept.
   */
  hurry(now: number): void {
    if (!this.active) return;
    this.n = 0;
    this.next = now;
    if (this.attempt === 'connecting') this.attempt = 'none';
  }

  /**
   * The current attempt is still opening on another transport (the worker gave WebTransport up
   * and dials the WebSocket): its connect timeout starts over at now.
   */
  stillConnecting(now: number): void {
    if (this.attempt === 'connecting') this.at = now;
  }

  /** the current attempt sent its join: it must run to its welcome or close */
  joinSent(): void {
    if (this.attempt === 'connecting') this.attempt = 'joining';
  }

  /** the current attempt closed without a welcome */
  attemptClosed(): void {
    this.attempt = 'none';
  }

  /** true while a join is in flight (the caller must not terminate that connection) */
  get joinPending(): boolean {
    return this.attempt === 'joining';
  }

  remainingSec(now: number): number {
    return Math.max(0, Math.ceil((this.reserveMs - (now - this.t0)) / 1000));
  }

  /** the small overlay's line while it tries: 再接続中… and the seconds left */
  short(now: number): string {
    return `再接続中…　あと ${this.remainingSec(now)} 秒`;
  }

  text(now: number): string {
    if (this.expired(now)) return `再接続できませんでした。キャラクターの保持時間（${Math.round(this.reserveMs / 1000)} 秒）が過ぎました。ページを再読み込みすると新しく参加します。`;
    return `接続が切れました。再接続しています… あと ${this.remainingSec(now)} 秒（この間、キャラクターはその場に残ります）`;
  }
}

/** Japanese reasons for error{code} the server sends after the join (non-fatal toasts). */
export const SERVER_ERROR_TEXT: Record<string, string> = {
  phase: 'スタイルと技は開戦前の準備中まで（開戦後は自軍の本拠地で）変更できます',
  restyle: '職業を変えられません',
  loadout: 'その編成は使えません',
  full: '参加できる枠がありません',
  version: 'クライアントの版がサーバーと違います。ページを再読み込みしてください',
  bad_join: '参加の要求が正しくありません',
  busy: '同じ回線からの接続が多すぎます。しばらくしてからもう一度試してください',
};

/**
 * What to do with error{code}: before the welcome, a refused join is fatal
 * (version, bad_join, full, loadout); once joined every error is a toast and
 * the session stays open (phase/loadout come from a refused loadout change).
 */
export function serverErrorAction(code: string, joined: boolean, rejoining = false): 'fatal' | 'toast' | 'retry' {
  if (joined) return 'toast';
  // a rejoin refused for too many sessions from this IP: the old session (a dead WebTransport session
  // lingers until its idle timeout) still holds a slot; the close (code 8) that follows retries
  if (rejoining && code === 'busy') return 'retry';
  return 'fatal';
}

/**
 * What a closed session means (WebTransport close code): 6 = another
 * connection took the character over (do not fight it); 1 bad join, 4 version,
 * 5 full = refused, do not retry; anything else (0 bye, 3 slow, 8 busy = too
 * many sessions from one IP, network loss)
 * = try to rejoin with the token.
 */
/** the match closed the session because its seat was given up for good (server/standin.go CloseLeft) */
export const CLOSE_LEFT = 10;

export function closeAction(code: number | undefined): 'reconnect' | 'replaced' | 'fatal' {
  if (code === 6) return 'replaced';
  // 10: the seat was given up for good (the player left this war from its room; server/standin.go CloseLeft)
  if (code === 1 || code === 4 || code === 5 || code === CLOSE_LEFT) return 'fatal';
  return 'reconnect';
}

type Listen = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
/** messages for net.worker.ts's dead watch */
export type WatchMsg = { t: 'visible'; v: boolean } | { t: 'online' } | { t: 'offline' };

/**
 * Network and page events for fast reconnect: online / offline / visibility go
 * to the worker's DeadWatch (toWorker); onBack() runs when the network is back
 * or the page is visible again (a running reconnect then tries at once).
 * navigator.connection 'change' is not used: it also fires on mere quality
 * changes (4g -> 3g), and a real switch shows as silence within DEAD_MS.
 * Returns the unsubscribe.
 */
export function watchNetwork(win: Listen, doc: Listen & { visibilityState: string }, toWorker: (m: WatchMsg) => void, onBack: () => void): () => void {
  const vis = () => {
    const v = doc.visibilityState === 'visible';
    toWorker({ t: 'visible', v });
    if (v) onBack();
  };
  const on = () => {
    toWorker({ t: 'online' });
    onBack();
  };
  const off = () => toWorker({ t: 'offline' });
  doc.addEventListener('visibilitychange', vis);
  win.addEventListener('online', on);
  win.addEventListener('offline', off);
  return () => {
    doc.removeEventListener('visibilitychange', vis);
    win.removeEventListener('online', on);
    win.removeEventListener('offline', off);
  };
}

/**
 * Gives a network worker up: its session is closed without a bye (a match
 * keeps the seat for the rejoin; 0 = bye would free a ticket seat before the
 * war), then the worker stops. Its later messages must be ignored by the caller.
 */
export function dropWorker(wk: Pick<Worker, 'postMessage' | 'terminate'>, graceMs = 500): void {
  wk.postMessage({ t: 'abort' });
  setTimeout(() => wk.terminate(), graceMs);
}
