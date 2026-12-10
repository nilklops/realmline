// Result screen (Resolution): win / loss / draw from my side, why the war
// ended, what each side lost, my 戦果 (my contribution score with its
// breakdown) and every player's kills, assists, deaths, buildings started, crystals
// mined, damage and score — each team by score, its top scorer marked.
import { nationName } from '../nations';
import { MASTER, type ScoreRule } from '../master';
import { closeX, el } from '../ui/kit';
import { TEAM_LETTER, TEAM_NAME, teamFlagSVG } from './war';
import { kitTip } from '../ui/tip';

export interface StatLine {
  id: number;
  name: string;
  team: number;
  kills: number;
  /** kill assists (server assist.go): damage or control on the victim in the 10 s before an ally's kill */
  assists?: number;
  deaths: number;
  builds?: number;
  mined?: number;
  /** direct damage dealt to the other team while Active */
  damage?: number;
  /** the contribution score (the server's, crafting.json rewards.score) */
  score?: number;
}

export interface WarResult {
  winner: number;
  reason: string;
  lost: { territory: number; death: number; building: number }[];
  stats: StatLine[];
}

export const REASON_TEXT: Record<string, string> = {
  gauge: '一方の戦力ゲージが尽きました',
  both_zero: '両軍の戦力ゲージが同時に尽きました',
  timeout: '時間切れ — 戦力の多い側の勝ちです',
  timeout_tie: '時間切れ — 戦力が同じため引き分けです',
};

/** the contribution score rule (crafting.json rewards.score) */
export const SCORE_RULE: ScoreRule = MASTER.crafting.score;

/** a contribution score and its weighted parts (Go data.ScoreParts) */
export interface ScoreParts { kills: number; builds: number; mined: number; damage: number; raw: number; total: number }

const floorDiv = (n: number, d: number): number => (d > 0 && n > 0 ? Math.floor(n / d) : 0);

/**
 * The contribution score (Go data.RewardTable.ContributionScore, checked against it by
 * testdata/score-fixture.json): kill·kills + build·builds + ⌊mined/mined_per⌋ + ⌊damage/damage_per⌋,
 * capped at cap.
 */
export function scoreParts(rule: ScoreRule, s: { kills: number; builds: number; mined: number; damage: number }): ScoreParts {
  const p = { kills: rule.kill * Math.max(s.kills, 0), builds: rule.build * Math.max(s.builds, 0), mined: floorDiv(s.mined, rule.mined_per), damage: floorDiv(s.damage, rule.damage_per) };
  const raw = p.kills + p.builds + p.mined + p.damage;
  return { ...p, raw, total: Math.min(raw, rule.cap) };
}

export interface ResultRow {
  id: number;
  name: string;
  team: number;
  teamLetter: string;
  kills: number;
  assists: number;
  deaths: number;
  builds: number;
  mined: number;
  damage: number;
  score: number;
  /** the top scorer of the team (one per team, none when it scored nothing) */
  mvp: boolean;
}

export function resultView(r: WarResult, myTeam: number): { headline: '勝利' | '敗北' | '引き分け'; reason: string; rows: ResultRow[] } {
  const headline = r.winner < 0 ? '引き分け' : r.winner === myTeam ? '勝利' : '敗北';
  const rows = r.stats
    .map((s) => {
      const line = { kills: s.kills, builds: s.builds ?? 0, mined: s.mined ?? 0, damage: s.damage ?? 0 };
      const score = typeof s.score === 'number' ? s.score : scoreParts(SCORE_RULE, line).total;
      return { id: s.id, name: s.name, team: s.team, teamLetter: TEAM_LETTER[s.team] ?? '?', assists: s.assists ?? 0, deaths: s.deaths, ...line, score, mvp: false };
    })
    .sort((a, b) => (a.team === myTeam ? 0 : 1) - (b.team === myTeam ? 0 : 1) || a.team - b.team || b.score - a.score || b.kills - a.kills || a.deaths - b.deaths || a.id - b.id);
  const seen = new Set<number>();
  for (const row of rows) {
    if (seen.has(row.team)) continue;
    seen.add(row.team);
    row.mvp = row.score > 0;
  }
  return { headline, reason: REASON_TEXT[r.reason] ?? r.reason, rows };
}

/** the message log's line for a result: "勝利: <reason>" */
export function resultLogLine(r: WarResult, myTeam: number): string {
  const v = resultView(r, myTeam);
  return `${v.headline}: ${v.reason}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class ResultScreen {
  readonly root: HTMLElement;
  private shownFor = '';
  /** set by the scene: a player's nation (from the player messages) */
  who: ((id: number) => { team: number; nation?: number } | undefined) | null = null;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'k-modal result';
    parent.appendChild(this.root);
  }

  get open(): boolean {
    return this.root.classList.contains('on');
  }

  /** shows the result; true when it is a result not shown before (the scene logs its headline once) */
  show(r: WarResult, myTeam: number, myId: number): boolean {
    const key = JSON.stringify(r);
    if (key === this.shownFor && this.open) return false;
    const fresh = key !== this.shownFor;
    this.shownFor = key;
    const v = resultView(r, myTeam);
    // a nation war names the nations
    const nationWar = r.stats.some((s) => (this.who?.(s.id)?.nation ?? -1) >= 0);
    const side = (k: number) => (nationWar ? nationName(k) : TEAM_NAME[k]);
    const lost = (k: number) => {
      const l = r.lost[k] ?? { territory: 0, death: 0, building: 0 };
      return `<div class="res-lost team${k}">${teamFlagSVG(k, 20)}<b>${esc(side(k))}の損失</b> 領域 ${Math.round(l.territory)} ／ 戦死 ${Math.round(l.death)} ／ 建物 ${Math.round(l.building)}</div>`;
    };
    const rows = v.rows
      .map((s) => `<tr class="team${s.team}${s.id === myId ? ' me' : ''}${s.mvp ? ' mvp' : ''}"><td class="tm">${teamFlagSVG(s.team, 18)}</td>` +
        `<td class="nm">${s.mvp ? '<span class="res-mvp">MVP</span>' : ''}${esc(s.name)}</td>` +
        `<td>${s.kills}</td><td>${s.assists}</td><td>${s.deaths}</td><td>${s.builds}</td><td>${s.mined}</td><td>${s.damage}</td><td class="sc">${s.score}</td></tr>`)
      .join('');
    // a kit modal: the headline on a banner (gold win, red loss, grey draw), then the body that scrolls in a big war
    const box = el('div', `k-panel res-box res-${v.headline === '勝利' ? 'win' : v.headline === '敗北' ? 'lose' : 'draw'}`);
    el('div', 'res-banner', box).innerHTML = `<div class="res-head">${v.headline}</div>`;
    const body = el('div', 'k-body', box);
    el('div', 'res-top', body).innerHTML = `<div class="res-reason">${esc(v.reason)}</div><div class="res-losts">${lost(0)}${lost(1)}</div>`;
    const me = r.stats.find((s) => s.id === myId);
    if (me) this.renderMine(body, me);
    el('div', 'res-tablewrap', body).innerHTML =
      `<table class="res-table"><thead><tr><th></th><th>名前</th><th>撃破</th><th>アシスト</th><th>戦死</th><th>建築</th><th>採掘</th><th>ダメージ</th><th>スコア</th></tr></thead><tbody>${rows}</tbody></table>`;
    el('div', 'res-foot', body, 'まもなく次の戦争の待機に戻ります（Esc で閉じる）');
    closeX(box, () => this.hide());
    this.root.replaceChildren(box);
    this.root.classList.add('on');
    return fresh;
  }





  /** a new war (or a new session): forget this one's result */
  reset(): void {
    this.shownFor = '';
    this.hide();
  }

  hide(): void {
    this.root.classList.remove('on');
  }

  /** my 戦果: the score and its breakdown */
  private renderMine(parent: HTMLElement, me: StatLine): void {
    const line = { kills: me.kills, builds: me.builds ?? 0, mined: me.mined ?? 0, damage: me.damage ?? 0 };
    const p = scoreParts(SCORE_RULE, line);
    const total = typeof me.score === 'number' ? me.score : p.total;
    const box = el('div', 'res-mine', parent);
    const sc = el('div', 'res-mine-score', box);
    el('div', 'res-sub', sc, '戦果');
    const big = el('div', 'res-score', sc);
    el('span', 'res-score-l', big, 'スコア');
    el('span', 'res-score-n', big, String(total));
    el('span', 'res-cap', big, `上限 ${SCORE_RULE.cap}`);
    const parts = el('div', 'res-parts', sc);
    kitTip(parts, `採掘 ${SCORE_RULE.mined_per} ごと・ダメージ ${SCORE_RULE.damage_per} ごとに 1`);
    const part = (label: string, n: number, pts: number) => {
      const row = el('div', 'res-part', parts);
      el('span', 'res-part-l', row, label);
      el('span', 'res-part-n', row, String(n));
      el('span', 'res-part-p', row, `+${pts}`);
    };
    part(`撃破 ×${SCORE_RULE.kill}`, line.kills, p.kills);
    part(`建築 ×${SCORE_RULE.build}`, line.builds, p.builds);
    part('採掘', line.mined, p.mined);
    part('ダメージ', line.damage, p.damage);
  }

}
