// The battle-room page (cmd/rooms): a name, the room list, a room with two sides, and the owner's 開始. The room
// session runs over the network Worker (WebTransport, the WebSocket fallback) and stays open during a battle. A
// battle is a hand-off (match.ts): the server's `sortie` message (the match's address and our ticket) goes to main.ts runMatch, which
// plays 出撃準備, the war and its result; when the war is over the match is disposed of and the room is shown again.
import './rooms.css';
import type { Backend } from '../boot';
import { devParam } from '../boot';
import { styleLabel } from '../master';
import { composition, compositionRow } from '../ui/teamcomp';
import { CONNECT_TIMEOUT_MS, closeAction, dropWorker, reconnectSchedule, watchNetwork } from '../reconnect';
import { type Transport, type TransportPicker, wsUrl } from '../transport';
import { TEAM_COLOUR, teamFlagSVG } from '../hud/war';
import { nationName } from '../nations';
import { el, kitButton } from '../ui/kit';
import { kitSelect } from '../ui/select';
import { kitTip } from '../ui/tip';
import { appAudio } from '../music';
import { tutorialBackNotice, tutorialDone } from '../tutorial/flag';
import type { RunMatch } from '../match';
import { type MatchEnd, type MatchHandle, matchTarget, resultText } from '../match';
import {
  type ListEntry, type ModeInfo, type RoomView, SIDE_NAME, type Screen, type SortieMsg, type Welcome, backNotice, controls, rangeBackNotice, screenFor,
  sideCount, sizeLabel, stateLabel, ticketTokens, titleSkipped, rejoinEntry, rowSub, warLabel, warPick,
} from './view';
import { artFor } from './art';
import { backdrop, loadingScreen, logo, menuScreen, titleScreen, warSelector } from './screens';
import { pickTip } from './tips';
import { SettingsPanel } from '../hud/settings';
import { helpLines, keyRows } from '../hud/keys';
import { loadShake, saveShake } from '../camfeel';
import { holdRepeat, saveHoldRepeat } from '../holdrepeat';
import { browserStore } from '../audio';
import { loadRadioPrefs, myVoice, saveRadioPrefs, saveVoice } from '../radio/radio';

export interface RoomsBoot {
  info: { hash: string; port: string; path: string; host?: string };
  httpBase: string;
  params: URLSearchParams;
  backend: Backend;
  setStatus(text: string, state: 'wait' | 'ok' | 'err'): void;
  runMatch: RunMatch;
  transports: TransportPicker;
}

const TOKEN_KEY = 'ryoiki.rooms.guest';
const NAME_KEY = 'ryoiki.rooms.name';

function store(kind: 'local' | 'session'): Storage | null {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}
const getItem = (k: string) => {
  try {
    return store('local')?.getItem(k) ?? null;
  } catch {
    return null;
  }
};
const setItem = (k: string, v: string) => {
  try {
    store('local')?.setItem(k, v);
  } catch {
    /* memory only */
  }
};

export async function runRooms(b: RoomsBoot): Promise<void> {
  const { info, params } = b;
  // the page's status line (index.html #status, centred): the title and the menu say 接続中… themselves, so a
  // 'wait' line is kept back while they show; errors always show
  let shown: Screen = 'title';
  let lastStatus: { text: string; state: 'wait' | 'ok' | 'err' } = { text: '', state: 'ok' };
  const quiet = () => lastStatus.state === 'wait' && (shown === 'title' || shown === 'menu');
  const setStatus = (text: string, state: 'wait' | 'ok' | 'err') => {
    lastStatus = { text, state };
    if (quiet()) b.setStatus('', 'ok');
    else b.setStatus(text, state);
  };
  const host = devParam(params, 'wt', import.meta.env.DEV, location.hostname) ?? (info.host || location.hostname);
  const url = `https://${host}:${info.port}${info.path}`;
  const version = params.get('version') ?? __DATA_VERSION__;

  // the lobby's calm music (starts on the first click or key: autoplay policy); a battle takes over and gives it back
  appAudio().music.setContext('lobby');
  const root = el('div', 'rooms', document.body);
  // a subtle click on the lobby's buttons
  root.addEventListener('click', (e) => {
    if ((e.target as Element | null)?.closest?.('button')) appAudio().ui.play('ui_click', 0.8);
  });
  const screen = el('div', 'rm-screen', root);
  const toastEl = el('div', 'rm-toast', root);
  let toastT = 0;
  const toast = (text: string, ms = 4000) => {
    toastEl.textContent = text;
    toastEl.classList.add('on');
    clearTimeout(toastT);
    toastT = window.setTimeout(() => toastEl.classList.remove('on'), ms);
  };

  let me: Welcome | null = null;
  let list: ListEntry[] = [];
  let room: RoomView = { t: 'room', id: 0 };
  let chat: { from: string; text: string; team: number }[] = [];
  let notice = '';
  let creating = false;
  let editingName = false;
  /** the title was clicked through in this page (a reload shows it again; a match's end does not) */
  let titleDone = titleSkipped(params, store('session'));
  /** the player chose 戦争に出る on the menu: the room list shows */
  let wantList = false;
  /** debug only (__rooms.previewMenu): the menu as if not seated, for client/scripts/screens-media.mjs's 「戦いに戻る」 shot */
  let previewMenu = false;
  /** 「戦場を離れる」 could not be sent (the room's link was down): sent with the next welcome */
  let leaveOwed = false;
  /** the running match (null: in the rooms) */
  let match: MatchHandle | null = null;
  let matchKey = '';
  /** the running (or asked for) match is the tutorial */
  let tutorialRun = false;
  let tutorialAsked = false;
  /** the running (or asked for) match is the practice range */
  let rangeRun = false;
  let rangeAsked = false;

  // ---- the connection (as the town's: the network Worker, hello, a reconnect on the fast-then-slow schedule) ----
  let net: Worker | null = null;
  let connected = false;
  let failed = false;
  let tries = 0;
  let retryAt = 0;
  let linkT: Transport = 'wt';
  /** sends m when connected; false: not sent */
  const send = (m: object): boolean => {
    if (!connected || !net) return false;
    net.postMessage({ t: 'json', m });
    return true;
  };
  const fail = (msg: string) => {
    failed = true;
    setStatus(msg, 'err');
  };
  const connect = () => {
    if (net) dropWorker(net);
    connected = false;
    const wk = new Worker(new URL('../net.worker.ts', import.meta.url), { type: 'module' });
    net = wk;
    let opened = false;
    wk.onmessage = (e: MessageEvent) => {
      if (wk !== net) return;
      const m = e.data;
      switch (m.t) {
        case 'fallback':
          b.transports.wtFailed();
          if (retryAt) retryAt = performance.now() + CONNECT_TIMEOUT_MS;
          break;
        case 'open':
          opened = true;
          linkT = m.transport;
          b.transports.opened(linkT);
          net?.postMessage({ t: 'json', m: { t: 'hello', name: getItem(NAME_KEY) ?? '', token: getItem(TOKEN_KEY) ?? '', version } });
          break;
        case 'json':
          onJSON(m.m as { t: string; [k: string]: unknown });
          break;
        case 'closed': {
          connected = false;
          // an ask that never reached the server is not pending any more; the menu shows 接続中… again
          tutorialAsked = rangeAsked = false;
          if (!match) render();
          if (failed) break;
          const act = closeAction(m.code);
          if (act === 'replaced') return fail('別の画面で同じプレイヤーが入りました。この画面は止まります。');
          if (act === 'fatal') return fail(`切断されました: ${m.reason || '理由なし'}`);
          if (!opened && !me) return fail(`部屋のサーバーにつながりません: ${m.reason || ''}`);
          if (!match) setStatus('部屋のサーバーとの接続が切れました。再接続しています…', 'wait');
          retryAt = performance.now() + reconnectSchedule(tries);
          break;
        }
      }
    };
    wk.postMessage({ t: 'connect', url, wsUrl: b.transports.wsUrlFor(wsUrl(b.httpBase, location)), hash: info.hash, transport: b.transports.pick(), visible: document.visibilityState === 'visible' });
  };
  setInterval(() => {
    if (failed || connected || !retryAt || performance.now() < retryAt) return;
    retryAt = performance.now() + CONNECT_TIMEOUT_MS;
    tries++;
    connect();
  }, 250);
  watchNetwork(window, document, (m) => net?.postMessage(m), () => {
    if (failed || connected || !retryAt) return;
    tries = 0;
    retryAt = performance.now();
  });

  const onJSON = (m: { t: string; [k: string]: unknown }) => {
    switch (m.t) {
      case 'welcome':
        me = m as unknown as Welcome;
        connected = true;
        tries = 0;
        retryAt = 0;
        setItem(TOKEN_KEY, me.token);
        setItem(NAME_KEY, me.name);
        if (leaveOwed && send({ t: 'leavewar' })) leaveOwed = false;
        if (!match) setStatus('', 'ok');
        break;
      case 'rooms':
        list = (m.rooms as ListEntry[]) ?? [];
        break;
      case 'room': {
        const r = m as unknown as RoomView;
        if (r.id !== room.id) chat = [];
        // out of a room (部屋を出る, kicked, closed): back to the menu, not the list
        if (room.id && !r.id) wantList = false;
        room = r;
        break;
      }
      case 'chat':
        chat.push({ from: String(m.from), text: String(m.text), team: Number(m.team) });
        if (chat.length > 40) chat.shift();
        break;
      case 'sortie':
        startMatch(m as unknown as SortieMsg);
        break;
      case 'result': {
        const line = resultText(m);
        if (line) notice = line;
        break;
      }
      case 'error':
        if (m.code === 'version') return fail(String(m.msg));
        if (m.code === 'tutorial') tutorialAsked = false;
        if (m.code === 'range') rangeAsked = false;
        toast(String(m.msg ?? 'できませんでした'));
        break;
    }
    if (!match) render();
  };

  // ---- the battle: the sortie hand-off ----
  /** the loading screen over the match until its first frame (or its end) */
  let loading: { close(): void } | null = null;
  let lastTip: string | undefined;
  const closeLoading = () => {
    loading?.close();
    loading = null;
  };
  const startMatch = (s: SortieMsg) => {
    if (match) return;
    // a war that starts while the title is still up (the owner pressed 開始): the title is passed for good
    titleDone = true;
    settings?.toggle(false);
    matchKey = s.url;
    root.classList.add('away');
    const t = matchTarget(s as never, devParam(params, 'wt', import.meta.env.DEV, location.hostname), b.httpBase, location.hostname);
    tutorialRun = tutorialAsked;
    tutorialAsked = false;
    rangeRun = rangeAsked && !tutorialRun;
    rangeAsked = false;
    const style = tutorialRun ? 'ranger' : me?.style ?? 'guardian';
    closeLoading();
    lastTip = pickTip(Math.random, lastTip);
    loading = loadingScreen(document.body, tutorialRun ? 'tutorial' : rangeRun ? 'range' : 'war', lastTip);
    match = b.runMatch({
      info: s.info, httpBase: t.httpBase, url: t.url, params, backend: b.backend, style,
      sortie: { ticket: s.ticket, onEnd: (e) => endMatch(e), tokens: ticketTokens(store('session'), s.url), onReady: closeLoading, leave: !tutorialRun && !rangeRun },
    });
  };
  const endMatch = (e: MatchEnd) => {
    const h = match;
    if (!h) return;
    match = null;
    closeLoading();
    h.dispose();
    if (e.kind === 'done' || e.kind === 'cancelled' || e.kind === 'left') ticketTokens(store('session'), matchKey)?.removeItem('');
    // 「戦場を離れる」: the room gives the seat to a bot (sent again after a reconnect if the link is down now)
    if (e.kind === 'left' && !tutorialRun && !rangeRun && !send({ t: 'leavewar' })) leaveOwed = true;
    const why = 'msg' in e ? e.msg : '';
    notice = tutorialRun ? tutorialBackNotice(e.kind, why) : rangeRun ? rangeBackNotice(e.kind, why) : backNotice(e.kind, why);
    // the tutorial and the range come back to the menu (with the notice there); a war to its room
    if (tutorialRun || rangeRun) wantList = false;
    tutorialRun = false;
    rangeRun = false;
    root.classList.remove('away');
    setStatus(connected ? '' : '部屋のサーバーに再接続しています…', connected ? 'ok' : 'wait');
    render();
    toast(notice);
  };

  // ---- the screens ----
  const render = () => {
    const now = screenFor({
      titleDone, hasName: !!(me?.name || getItem(NAME_KEY)), editingName, connected: !!me && connected, roomId: previewMenu ? 0 : room.id, inMatch: !!match, wantList,
    });
    const changed = now !== shown;
    // the title stays as it is while the connection's messages arrive behind it (no rebuild: no lost click/key)
    if (!changed && now === 'title' && screen.querySelector('.rm-titlescr')) return;
    shown = now;
    setStatus(lastStatus.text, lastStatus.state);
    screen.replaceChildren();
    root.classList.toggle('title-on', now === 'title');
    switch (now) {
      case 'away':
        return;
      case 'title':
        titleScreen(screen, startFromTitle);
        break;
      case 'name':
        renderName();
        break;
      case 'room':
        renderRoom();
        break;
      case 'menu':
        renderMenu();
        break;
      default:
        renderList();
    }
    // a short fade when the screen changes (not on the room's own updates)
    if (changed) for (const c of screen.children) c.classList.add('rm-enter');
  };

  /** the title's click / key: the sound wakes (the lobby's calm music), then the name or the menu (or the room) */
  const startFromTitle = () => {
    titleDone = true;
    try {
      appAudio().mgr.unlock();
    } catch {
      /* no audio */
    }
    render();
  };

  const header = (parent: HTMLElement, title: string) => {
    const h = el('div', 'rm-head', parent);
    el('h1', 'rm-title', h, title);
    const who = el('div', 'rm-who', h);
    el('span', 'rm-who-n', who, me?.name ?? '');
    const ch = el('button', 'rm-link', who, '名前を変える');
    ch.type = 'button';
    ch.onclick = () => {
      editingName = true;
      render();
    };
    return h;
  };

  const renderName = () => {
    const wrap = el('div', 'rm-namescr', screen);
    backdrop(wrap, artFor('key'), 'dim');
    logo(wrap);
    const p = el('div', 'k-panel rm-panel rm-name', wrap);
    el('p', 'rm-note', p, '名前を入れてください（アカウントは要りません。この端末に覚えます）');
    const f = el('form', 'rm-name-form', p);
    const inp = el('input', 'rm-input', f);
    inp.maxLength = 16;
    inp.placeholder = '名前';
    inp.value = me?.name ?? getItem(NAME_KEY) ?? params.get('name') ?? '';
    inp.autocomplete = 'off';
    inp.spellcheck = false;
    const go = kitButton(f, me ? '決定' : 'はじめる');
    go.type = 'submit';
    go.classList.add('rm-go');
    f.onsubmit = (ev) => {
      ev.preventDefault();
      const name = inp.value.trim();
      if (!name) return inp.focus();
      setItem(NAME_KEY, name);
      editingName = false;
      if (me) send({ t: 'name', name });
      else if (!net) {
        setStatus('部屋のサーバーに接続中…', 'wait');
        connect();
      }
      render();
    };
    if (!me && net) el('p', 'rm-note', p, '接続中…');
    setTimeout(() => inp.focus(), 0);
  };

  // ---- the main menu ----
  // the flag is set only when the ask went out (a dropped link would leave it stuck and mark the next war as one)
  const askTutorial = () => {
    if (tutorialAsked || rangeAsked) return;
    if (!send({ t: 'tutorial' })) return toast('接続中…', 2000);
    tutorialAsked = true;
    toast('チュートリアルを準備しています…', 3000);
  };
  const askRange = () => {
    if (rangeAsked || tutorialAsked) return;
    if (!send({ t: 'range' })) return toast('接続中…', 2000);
    rangeAsked = true;
    toast('練習場を準備しています…', 3000);
  };
  /** the settings screen (hud/settings.ts, the scene's: sound, shake, hold-repeat, the keys), made on first use */
  let settings: SettingsPanel | null = null;
  const openSettings = () => {
    if (!settings) {
      const mgr = appAudio().mgr;
      const p = new SettingsPanel(root, el('div', ''), {
        onVolume: (v) => mgr.setSfxVolume(v),
        onMusicVolume: (v) => mgr.setMusicVolume(v),
        onShake: (v) => {
          saveShake(v);
          p.setShake(v);
        },
        onHoldRepeat: (on) => saveHoldRepeat(on),
        onVoiceVolume: (v) => mgr.setVoiceVolume(v),
        onVoice: (v) => saveVoice(browserStore, v),
        onRadioVoices: (v) => saveRadioPrefs(browserStore, { voices: v }),
        onRadioBots: (on) => saveRadioPrefs(browserStore, { bots: on }),
        onTransport: (v) => b.transports.setPref(v),
      });
      p.setTransport(b.transports.pref);
      const show = () => {
        p.setVolume(mgr.sfxVolume, mgr.muted);
        p.setMusicVolume(mgr.musicVolume, mgr.muted);
        p.setVoiceVolume(mgr.voiceVolume, mgr.muted);
      };
      // the radio voice: the saved choice, else one from my id (saved: a match then speaks in the same)
      p.setVoice(myVoice(browserStore, me?.id ?? 0));
      p.setRadio(loadRadioPrefs(browserStore));
      mgr.listeners.add(show);
      show();
      p.bindMix(mgr);
      p.setShake(loadShake());
      p.setHoldRepeat(holdRepeat());
      p.setKeys(keyRows());
      p.setTouch(helpLines().touch);
      document.addEventListener('keydown', (e) => {
        if (p.open && e.code === 'Escape') p.toggle(false);
      });
      settings = p;
    }
    settings.setTransport(b.transports.pref); // one choice: a war's 設定 may have changed it since
    settings.toggle(true);
  };

  const renderMenu = () => {
    const rj = rejoinEntry(list);
    menuScreen(
      screen,
      {
        name: me?.name ?? getItem(NAME_KEY) ?? '',
        style: me?.style ?? 'guardian',
        connected: !!me && connected,
        rejoin: rj ? { label: rj.name } : undefined,
        tutorialBig: !tutorialDone(),
        // before the welcome: shown (disabled, 接続中…) rather than popping in
        tutorial: me ? !!me.tutorial : true,
        range: me ? !!me.range : true,
        notice,
      },
      {
        // as the room's 「戦いに戻る」: a fresh ticket (t 'sortie' → startMatch) takes our seat back
        rejoin: () => rj && send({ t: 'rejoin' }),
        war: () => {
          wantList = true;
          render();
        },
        range: askRange,
        tutorial: askTutorial,
        settings: openSettings,
        rename: () => {
          editingName = true;
          render();
        },
      },
    );
  };

  const modeOf = (id: string | undefined): ModeInfo | undefined => me?.modes.find((x) => x.id === id);

  const renderList = () => {
    backdrop(screen, artFor('key'), 'dim');
    const p = el('div', 'k-panel rm-panel rm-list', screen);
    const h = header(p, '対戦部屋');
    const back = kitButton(h, '← メニュー', 'ghost');
    back.classList.add('rm-back');
    h.prepend(back);
    back.onclick = () => {
      wantList = false;
      creating = false;
      render();
    };
    if (notice) el('div', 'rm-notice', p, notice);
    const bar = el('div', 'rm-bar', p);
    const mk = kitButton(bar, '部屋をつくる');
    mk.classList.add('rm-create');
    mk.onclick = () => {
      creating = !creating;
      render();
    };
    if (creating) renderCreate(p);
    const tbl = el('div', 'rm-rows k-scroll', p);
    if (!list.length) el('div', 'rm-empty', tbl, 'まだ部屋がありません。「部屋をつくる」から始めましょう');
    for (const r of list) {
      const row = el('div', `rm-row st-${r.state}`, tbl);
      row.dataset.room = String(r.id);
      const th = el('img', 'rm-thumb', row);
      th.src = `${b.httpBase}/maps/${r.map}/preview_top.png`;
      th.alt = '';
      const main = el('div', 'rm-row-main', row);
      el('div', 'rm-row-name', main, r.name);
      el('div', 'rm-row-sub', main, rowSub(r));
      const sides = el('div', 'rm-row-sides', row);
      for (const t of [0, 1]) {
        const s = el('div', `rm-row-side side${t}`, sides);
        s.innerHTML = teamFlagSVG(t, 18);
        el('span', '', s, sideCount(r.humans[t], r.bots[t]));
      }
      el('div', `rm-badge st-${r.state}`, row, stateLabel(r.state));
      const act = el('div', 'rm-row-act', row);
      if (r.rejoin) {
        const bt = kitButton(act, '戦いに戻る');
        bt.classList.add('rm-rejoin');
        bt.onclick = () => send({ t: 'join', room: r.id });
      } else {
        const full = r.humans[0] >= r.per && r.humans[1] >= r.per;
        const bt = kitButton(act, full ? '満員' : '入る', full ? 'ghost' : 'primary');
        bt.classList.add('rm-join');
        bt.disabled = full;
        bt.onclick = () => send({ t: 'join', room: r.id });
      }
    }
  };

  const renderCreate = (parent: HTMLElement) => {
    const f = el('form', 'rm-createform', parent);
    const modes = me?.modes ?? [];
    let mode = modes[0]?.id ?? '';
    let mapId = modes[0]?.maps[0]?.id ?? '';
    let fill = true;
    let war = warPick(modes[0]);
    let warPicked = false; // the player chose a length (a size keeps it when offered)
    const name = el('input', 'rm-input', f);
    name.maxLength = 24;
    name.autocomplete = 'off';
    name.spellcheck = false;
    name.placeholder = `${me?.name ?? ''} の部屋`;
    const sizes = el('div', 'rm-seg', f);
    const mapSel = kitSelect(f, [], '', (v) => (mapId = v), 'rm-select rm-map');
    const fillL = el('label', 'rm-check', f);
    const fillC = el('input', '', fillL);
    fillC.type = 'checkbox';
    fillC.checked = true;
    fillL.append('ボットで埋める');
    fillC.onchange = () => (fill = fillC.checked);
    let warBox: HTMLElement | null = null;
    const maps = () => {
      mapSel.setOptions((modeOf(mode)?.maps ?? []).map((mp) => ({ value: mp.id, label: mp.name })));
      mapId = mapSel.value;
      // a size keeps a chosen length when it offers it, else takes its own pick (as the server's Set does)
      const md = modeOf(mode);
      if (!warPicked || !md?.lengths?.includes(war)) war = warPick(md);
      const box = warSelector(f, md, war, false, (v) => {
        war = v;
        warPicked = true;
      });
      if (warBox) warBox.replaceWith(box);
      else fillL.before(box);
      warBox = box;
    };
    for (const md of modes) {
      const s = el('button', md.id === mode ? 'rm-segb on' : 'rm-segb', sizes, sizeLabel(md.per));
      s.type = 'button';
      s.dataset.mode = md.id;
      s.onclick = () => {
        mode = md.id;
        for (const c of sizes.children) c.classList.toggle('on', (c as HTMLElement).dataset.mode === mode);
        maps();
      };
    }
    maps();
    const go = kitButton(f, 'つくる');
    go.type = 'submit';
    go.classList.add('rm-make');
    f.onsubmit = (ev) => {
      ev.preventDefault();
      creating = false;
      send({ t: 'create', name: name.value, mode, map: mapId, fill, war });
    };
  };

  const renderRoom = () => {
    const r = room;
    const c = controls(r, me!.id, !!match);
    backdrop(screen, artFor('key'), 'dim');
    const p = el('div', 'k-panel rm-panel rm-room', screen);
    const h = header(p, r.name ?? '');
    const leave = kitButton(h, '部屋を出る', 'ghost');
    leave.classList.add('rm-leave');
    leave.onclick = () => send({ t: 'leave' });
    const info = el('div', 'rm-info', p);
    const th = el('img', 'rm-thumb big', info);
    th.src = `${b.httpBase}/maps/${r.map}/preview_top.png`;
    th.alt = '';
    const desc = el('div', 'rm-desc', info);
    el('div', 'rm-mapname', desc, `${r.mapName ?? ''}　${sizeLabel(r.per ?? 0)}${r.war ? `　試合時間 ${warLabel(r.war)}` : ''}`);
    el('div', `rm-badge st-${r.state}`, desc, stateLabel(r.state));
    if (r.last) el('div', 'rm-last', desc, r.last);
    if (notice) el('div', 'rm-notice', desc, notice);
    if (c.waiting) el('div', 'rm-notice', desc, '戦闘中です。次の戦いから参加します');
    // the owner's settings (others see them, disabled)
    const set = el('div', 'rm-settings', info);
    const sizes = el('div', 'rm-seg', set);
    for (const md of me!.modes) {
      const s = el('button', md.id === r.mode ? 'rm-segb on' : 'rm-segb', sizes, sizeLabel(md.per));
      s.type = 'button';
      s.disabled = !c.settings;
      s.onclick = () => send({ t: 'set', mode: md.id });
    }
    const mapSel = kitSelect(set, (modeOf(r.mode)?.maps ?? []).map((mp) => ({ value: mp.id, label: mp.name })), r.map ?? '',
      (v) => send({ t: 'set', map: v }), 'rm-select rm-map');
    mapSel.disabled = !c.settings;
    warSelector(set, modeOf(r.mode), r.war ?? 0, !c.settings, (v) => send({ t: 'set', war: v }));
    const fillL = el('label', 'rm-check', set);
    const fillC = el('input', '', fillL);
    fillC.type = 'checkbox';
    fillC.checked = !!r.fill;
    fillC.disabled = !c.settings;
    fillL.append('ボットで埋める');
    fillC.onchange = () => send({ t: 'set', fill: fillC.checked });
    const styleL = el('div', 'rm-style', set);
    styleL.append('スタイル');
    const styleSel = kitSelect(styleL, me!.styles.map((id) => ({ value: id, label: styleLabel(id) })), me!.style, (v) => {
      me!.style = v;
      send({ t: 'style', style: v });
    }, 'rm-select rm-stylesel');
    styleSel.button.setAttribute('aria-label', 'スタイル');

    // the two sides
    const cols = el('div', 'rm-cols', p);
    for (const t of [0, 1]) {
      const sv = r.sides?.[t] ?? { players: [], bots: 0 };
      const col = el('div', `rm-col side${t}${c.side === t ? ' mine' : ''}`, cols);
      col.style.setProperty('--side', TEAM_COLOUR[t]);
      const ch = el('div', 'rm-col-head', col);
      const flag = el('span', 'rm-flag', ch);
      flag.innerHTML = teamFlagSVG(t, 22);
      el('span', 'rm-col-name', ch, SIDE_NAME[t]);
      // the war's HUD names the sides after the nations its bots fight for (nation i is team i)
      el('span', 'rm-col-nation', ch, nationName(t));
      el('span', 'rm-col-n', ch, `${sv.players.length} / ${r.per}`);
      // my side only: who plays what (the server sends no style for the other side)
      if (c.side === t) compositionRow(col, composition(sv.players.map((pl) => pl.style)), sv.bots, 'rm-comp');
      const ul = el('div', 'rm-members k-scroll', col);
      for (const pl of sv.players) {
        const li = el('div', `rm-member${pl.online ? '' : ' off'}${pl.id === me!.id ? ' me' : ''}`, ul);
        li.dataset.player = pl.id;
        if (pl.owner) el('span', 'rm-owner', li, '主');
        el('span', 'rm-mname', li, pl.name);
        if (pl.style) el('span', 'rm-mstyle', li, styleLabel(pl.style));
        if (pl.wait) el('span', 'rm-tag', li, '待機');
        if (!pl.online) el('span', 'rm-tag', li, '離席');
        if (c.owner && pl.id !== me!.id) {
          const k = el('button', 'rm-kick', li, '外す');
          k.type = 'button';
          k.onclick = () => send({ t: 'kick', player: pl.id });
        }
      }
      if (sv.bots > 0) el('div', 'rm-member bots', ul, `ボット ×${sv.bots}`);
      if (c.move[t]) {
        const mv = kitButton(col, 'ここに移る', 'ghost');
        mv.classList.add('rm-move');
        mv.onclick = () => send({ t: 'side', team: t });
      }
    }

    // the start button / rejoin, and the chat
    const foot = el('div', 'rm-foot', p);
    const log = el('div', 'rm-chat k-scroll', foot);
    for (const l of chat.slice(-12)) {
      const line = el('div', `rm-chatl side${l.team}`, log);
      el('b', '', line, l.from);
      line.append(`　${l.text}`);
    }
    const cf = el('form', 'rm-chatf', foot);
    const ci = el('input', 'rm-input', cf);
    ci.maxLength = 100;
    ci.autocomplete = 'off';
    ci.spellcheck = false;
    ci.placeholder = 'ひとこと（Enter で送信）';
    cf.onsubmit = (ev) => {
      ev.preventDefault();
      if (ci.value.trim()) send({ t: 'chat', text: ci.value });
      ci.value = '';
    };
    const acts = el('div', 'rm-acts', foot);
    if (c.rejoin) {
      // a fresh ticket comes back (t 'sortie' → startMatch): it takes our seat back, however long we were away
      const rj = kitButton(acts, '戦いに戻る');
      rj.classList.add('rm-rejoin');
      rj.onclick = () => {
        rj.disabled = true;
        send({ t: 'rejoin' });
      };
    }
    if (c.start) {
      const st = kitButton(acts, '開始');
      st.classList.add('rm-start');
      st.disabled = !!c.reason;
      if (c.reason) kitTip(st, c.reason);
    } else if (r.state === 'waiting') el('div', 'rm-wait', acts, '部屋の主の開始を待っています');
    const startBtn = acts.querySelector<HTMLButtonElement>('.rm-start');
    if (startBtn) startBtn.onclick = () => send({ t: 'start' });
    if (c.start && c.reason && r.state === 'waiting') el('div', 'rm-reason', acts, c.reason);
    log.scrollTop = log.scrollHeight;
  };

  if (import.meta.env.DEV || params.has('debug')) {
    (window as unknown as { __rooms: unknown }).__rooms = {
      get me() { return me; },
      get room() { return room; },
      get list() { return list; },
      get inMatch() { return !!match; },
      get tutorialRun() { return tutorialRun; },
      get rangeRun() { return rangeRun; },
      get screen() { return shown; },
      previewMenu(on: boolean) {
        previewMenu = on;
        render();
      },
      send,
    };
  }
  // a stored name: connect at once, behind the title (the list and 「戦いに戻る」 arrive while it shows; a waiting
  // room's seat is kept only 30 s); a first visit connects after the name
  if (me || getItem(NAME_KEY)) {
    setStatus('部屋のサーバーに接続中…', 'wait');
    connect();
  } else setStatus('', 'ok');
  render();
}
