// War HUD (GDD §9, top centre): both sides' strength gauges with marks at
// each third of the full gauge, controlled share (%), the phase and the time
// left. Sides are told apart by colour, flag shape and letter: A = blue
// pennant (triangle), B = red swallowtail banner. Three kit panels (side A, the clock, side B) in the
// top-centre HUD region; the gauges use the kit gauge look in the team colours.
import { MASTER } from '../master';
import { flagEl } from '../ui/kit';
import { nationColor, nationName } from '../nations';

export interface WarMsg {
  t: 'war';
  phase: 'queue' | 'preparation' | 'active' | 'resolution';
  phaseUntilMs: number;
  nowMs: number;
  gauge: [number, number];
  area: [number, number];
  players: [number, number];
  need: number;
  notice?: string;
  result?: unknown;
}

export const TEAM_LETTER = ['A', 'B'] as const;
export const TEAM_COLOUR = ['#5f9cff', '#ff7a5c'] as const;
export const TEAM_NAME = ['A 軍', 'B 軍'] as const;

/** A team's flag: A a triangular pennant, B a swallowtail banner, each with its letter. */
export function teamFlagSVG(team: number, px = 22): string {
  const c = TEAM_COLOUR[team] ?? '#ccc';
  const cloth = team === 0 ? 'M6 3 L21 9 L6 15 Z' : 'M6 3 H21 L16 9 L21 15 H6 Z';
  return `<svg class="flag" width="${px}" height="${px}" viewBox="0 0 22 22" aria-label="${TEAM_NAME[team]}">` +
    `<rect x="4" y="2" width="2" height="18" rx="1" fill="#e9e2cf"/><path d="${cloth}" fill="${c}" stroke="#1b1e28" stroke-width="1"/>` +
    `<text x="${team === 0 ? 10.5 : 11.5}" y="12.3" font-size="7" font-weight="bold" text-anchor="middle" fill="#fff">${TEAM_LETTER[team]}</text></svg>`;
}

export const PHASE_TEXT: Record<WarMsg['phase'], string> = {
  queue: '参加者を待っています',
  preparation: '開戦準備中',
  active: '交戦中',
  resolution: '決着',
};

/** Gauge geometry: fill (%), the marks at 1/3 and 2/3 of the full gauge (%), and how many thirds are still (partly) held. */
export function gaugeLayout(value: number, full: number): { fillPct: number; ticksPct: [number, number]; segments: number } {
  const v = Math.max(0, Math.min(full, value));
  const third = full / 3;
  return { fillPct: (100 * v) / full, ticksPct: [(100 * third) / full, (100 * 2 * third) / full], segments: Math.max(0, Math.ceil(v / third - 1e-9)) };
}

/** m:ss, rounding up so 0:00 only shows at the end */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** who fights on a side: its nation (-1: not a nation war; a battle room) */
export interface SideRoster { nation: number }

/** the rosters of both sides from the players' metas (team, nation) */
export function warRoster(players: Iterable<{ team: number; nation?: number }>): [SideRoster, SideRoster] {
  const out: [SideRoster, SideRoster] = [{ nation: -1 }, { nation: -1 }];
  for (const p of players) {
    const r = out[p.team];
    if (r && (p.nation ?? -1) >= 0) r.nation = p.team; // a nation war: nation i fights as team i
  }
  return out;
}

const el = (tag: string, cls: string, parent?: HTMLElement, text?: string) => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
};

export class WarHud {
  readonly root: HTMLElement;
  private sides: { fill: HTMLElement; num: HTMLElement; area: HTMLElement; tag: HTMLElement; box: HTMLElement; nation: number }[] = [];
  private phaseEl!: HTMLElement;
  private clockEl!: HTMLElement;
  private subEl!: HTMLElement;
  private msg: WarMsg | null = null;
  private recvAt = 0;
  readonly full = MASTER.config.war_hp;

  constructor(parent: HTMLElement, private myTeam: number) {
    this.root = el('div', 'war', parent);
    for (const team of [0, 1]) {
      const box = el('div', `k-panel war-side team${team}`, this.root);
      const head = el('div', 'war-head', box);
      flagEl(head, team);
      const tag = el('span', 'war-tag', head);
      const num = el('span', 'war-num', head);
      const track = el('div', 'k-trk war-track', el('div', `k-gauge team${team} war-gauge`, box));
      const fill = el('div', 'k-fill war-fill', track);
      const { ticksPct } = gaugeLayout(this.full, this.full);
      for (const p of ticksPct) {
        const t = el('div', 'war-tick', track);
        t.style.left = `${p}%`;
      }
      const area = el('div', 'war-area', box);
      this.sides.push({ fill, num, area, tag, box, nation: -1 });
      if (team === 0) {
        const mid = el('div', 'k-panel war-mid', this.root);
        this.phaseEl = el('div', 'war-phase', mid);
        this.clockEl = el('div', 'war-clock', mid);
        this.subEl = el('div', 'war-sub', mid);
      }
    }
    this.setTeam(myTeam);
  }


  setTeam(team: number): void {
    this.myTeam = team;
    this.sides.forEach((s, k) => {
      s.tag.textContent = `${s.nation >= 0 ? nationName(s.nation) : TEAM_NAME[k]}${k === team ? '（自軍）' : ''}`;
      s.box.classList.toggle('mine', k === team);
    });
  }

  /** each side's nation (a nation war names the nations instead of the teams) */
  setRoster(r: [SideRoster, SideRoster]): void {
    let renamed = false;
    this.sides.forEach((s, k) => {
      if (s.nation === r[k].nation) return;
      s.nation = r[k].nation;
      renamed = true;
      if (s.nation >= 0) s.box.style.setProperty('--nc', nationColor(s.nation));
      s.box.classList.toggle('nation', s.nation >= 0);
    });
    if (renamed) this.setTeam(this.myTeam);
  }

  set(m: WarMsg, localNow: number): void {
    this.msg = m;
    this.recvAt = localNow;
    this.sides.forEach((s, k) => {
      const g = gaugeLayout(m.gauge[k], this.full);
      // B's bar fills from the right (mirrored) so both drain toward the centre
      s.fill.style.width = `${g.fillPct}%`;
      s.num.textContent = Math.round(m.gauge[k]).toLocaleString('ja-JP');
      s.area.textContent = `支配 ${(m.area[k] * 100).toFixed(1)}%`;
      s.box.dataset.segments = String(g.segments);
    });
    this.phaseEl.textContent = PHASE_TEXT[m.phase] ?? m.phase;
    this.root.dataset.phase = m.phase;
  }

  /** time left in the phase, from the server's nowMs plus the local time since the message */
  remainingMs(localNow: number): number {
    const m = this.msg;
    if (!m || !m.phaseUntilMs) return 0;
    return m.phaseUntilMs - (m.nowMs + (localNow - this.recvAt));
  }

  frame(localNow: number): void {
    const m = this.msg;
    if (!m) return;
    let clock = '', sub = '';
    switch (m.phase) {
      case 'queue':
        sub = `A ${m.players[0]}/${m.need}・B ${m.players[1]}/${m.need}（両軍がそろうと準備に入ります）`;
        break;
      case 'preparation':
        clock = `開戦まで ${formatClock(this.remainingMs(localNow))}`;
        sub = 'P で編成を変更';
        break;
      case 'active':
        clock = `残り ${formatClock(this.remainingMs(localNow))}`;
        break;
      case 'resolution':
        clock = `次の待機まで ${formatClock(this.remainingMs(localNow))}`;
        break;
    }
    if (this.clockEl.textContent !== clock) this.clockEl.textContent = clock;
    if (this.subEl.textContent !== sub) this.subEl.textContent = sub;
  }
}
