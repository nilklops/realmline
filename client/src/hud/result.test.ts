import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MASTER } from '../master';
import { FakeDoc, FakeEl, fakeParent } from '../fakedom';
import { REASON_TEXT, ResultScreen, SCORE_RULE, resultLogLine, resultView, scoreParts } from './result';

const stats = [
  { id: 1, name: 'あ', team: 0, kills: 2, deaths: 1, builds: 1, mined: 12 },
  { id: 2, name: 'い', team: 1, kills: 0, deaths: 3, builds: 0, mined: 0 },
  { id: 3, name: 'う', team: 0, kills: 5, deaths: 0, builds: 0, mined: 3 },
];
const lost = [{ territory: 1200, death: 300, building: 0 }, { territory: 2000, death: 500, building: 375 }] as const;

describe('result screen', () => {
  it('shows win, loss and draw from my side', () => {
    expect(resultView({ winner: 0, reason: 'gauge', lost: [...lost], stats }, 0).headline).toBe('勝利');
    expect(resultView({ winner: 0, reason: 'gauge', lost: [...lost], stats }, 1).headline).toBe('敗北');
    expect(resultView({ winner: -1, reason: 'timeout_tie', lost: [...lost], stats }, 1).headline).toBe('引き分け');
  });

  it('gives the message log one line: headline and reason', () => {
    expect(resultLogLine({ winner: 1, reason: 'gauge', lost: [...lost], stats }, 0)).toBe(`敗北: ${REASON_TEXT.gauge}`);
  });

  it('explains every server reason in Japanese', () => {
    for (const r of ['gauge', 'both_zero', 'timeout', 'timeout_tie']) expect(resultView({ winner: 0, reason: r, lost: [...lost], stats }, 0).reason).toMatch(/[ぁ-んァ-ヶ一-龠]/);
  });

  it('lists kills, deaths, builds and mining per player, my team first, by score', () => {
    const v = resultView({ winner: 1, reason: 'timeout', lost: [...lost], stats }, 0);
    expect(v.rows.map((r) => [r.name, r.kills, r.deaths, r.builds, r.mined])).toEqual([
      ['う', 5, 0, 0, 3], ['あ', 2, 1, 1, 12], ['い', 0, 3, 0, 0],
    ]);
    expect(v.rows[0].teamLetter).toBe('A');
    expect(v.rows[2].teamLetter).toBe('B');
  });
});

describe('contribution score', () => {
  it('the rule is crafting.json rewards.score', () => {
    const c = JSON.parse(readFileSync(new URL('../../../data/crafting.json', import.meta.url), 'utf8'));
    expect(SCORE_RULE).toEqual(c.rewards.score);
    expect(MASTER.crafting.score).toBe(SCORE_RULE);
  });
  it('agrees exactly with the server (client/src/testdata/score-fixture.json from go test ./data)', () => {
    const f = JSON.parse(readFileSync(new URL('../testdata/score-fixture.json', import.meta.url), 'utf8')) as {
      cases: { kills: number; builds: number; mined: number; damage: number; want: Record<string, number> }[];
    };
    expect(f.cases.length).toBeGreaterThan(10);
    for (const c of f.cases) expect(scoreParts(SCORE_RULE, c)).toEqual(c.want);
  });
});

describe('result table: score, sort and MVP', () => {
  const st = [
    { id: 1, name: 'a', team: 0, kills: 1, deaths: 0, builds: 0, mined: 0, damage: 600, score: 3 },
    { id: 2, name: 'b', team: 0, kills: 0, deaths: 2, builds: 2, mined: 20, damage: 0, score: 6 },
    { id: 3, name: 'c', team: 1, kills: 0, deaths: 0, builds: 0, mined: 0, damage: 0, score: 0 },
    { id: 4, name: 'd', team: 1, kills: 2, deaths: 1, builds: 0, mined: 0, damage: 1000, score: 6 },
    { id: 5, name: 'e', team: 1, kills: 3, deaths: 0, builds: 0, mined: 0, damage: 0, score: 6 },
  ];
  it('each team by score (then kills), my team first; damage and score kept', () => {
    const v = resultView({ winner: 0, reason: 'gauge', lost: [...lost], stats: st }, 1);
    expect(v.rows.map((r) => r.name)).toEqual(['e', 'd', 'c', 'b', 'a']);
    expect(v.rows.find((r) => r.name === 'd')).toMatchObject({ damage: 1000, score: 6 });
  });
  it('marks one top scorer per team; nobody when the team scored nothing', () => {
    const v = resultView({ winner: 0, reason: 'gauge', lost: [...lost], stats: st }, 0);
    expect(v.rows.filter((r) => r.mvp).map((r) => r.name)).toEqual(['b', 'e']);
    const zero = resultView({ winner: 0, reason: 'gauge', lost: [...lost], stats: [{ ...st[2] }] }, 0);
    expect(zero.rows[0].mvp).toBe(false);
  });
  it('an old server without score: computed with the shared rule', () => {
    const v = resultView({ winner: 0, reason: 'gauge', lost: [...lost], stats }, 0);
    expect(v.rows.map((r) => r.score)).toEqual([10, 7, 0]);
  });
});

/** a fake DOM whose elements keep innerHTML (the result screen's trusted templates) */
class HtmlEl extends FakeEl {
  html = '';
  override set innerHTML(v: string) {
    this.html = v;
    this.children = [];
  }
}
class HtmlDoc extends FakeDoc {
  override createElement(tag: string): FakeEl {
    return new HtmlEl(tag.toUpperCase(), this);
  }
}

describe('ResultScreen', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  beforeAll(() => { g.document = new HtmlDoc(); });
  afterAll(() => { g.document = was; });
  const html = (e: FakeEl): string => e.all().map((x) => (x as HtmlEl).html ?? '').join('');
  const make = () => {
    const { parent, asHtml } = fakeParent();
    const r = new ResultScreen(asHtml);
    return { r, root: () => parent.find('result')! };
  };
  const res = { winner: 0, reason: 'gauge', lost: [...lost], stats: [
    { id: 1, name: 'あ', team: 0, kills: 2, deaths: 1, builds: 1, mined: 12, damage: 700, score: 8 },
    { id: 2, name: 'い', team: 1, kills: 0, deaths: 3, builds: 0, mined: 0, damage: 0, score: 0 },
  ] };

  it('touch: a ✕ on the box hides the result (the Esc path)', () => {
    const { r, root } = make();
    r.show(res, 0, 1);
    expect(r.open).toBe(true);
    const x = root().find('res-box')!.find('k-x')!;
    expect(x.textContent).toBe('✕');
    x.dispatch('click');
    expect(r.open).toBe(false);
  });

  it('escapes names; columns, MVP badge and my row', () => {
    const { r, root } = make();
    const bad = [{ id: 9, name: '<img src=x>', team: 1, kills: 1, deaths: 0 }, ...stats];
    expect(r.show({ winner: 0, reason: 'gauge', lost: [...lost], stats: bad }, 0, 1)).toBe(true);
    const h = html(root());
    expect(h).toContain('&#60;img');
    expect(h).not.toContain('<img src=x>');
    expect(root().find('res-box')!.classList.contains('res-win')).toBe(true);
    expect(h).toMatch(/<tr class="team0 mvp">/); // う: score 10 (capped)
    expect(h).toMatch(/<tr class="team0 me">/); // あ (me): 7
    for (const c of ['撃破', 'アシスト', '戦死', '建築', '採掘', 'ダメージ', 'スコア']) expect(h).toContain(`<th>${c}</th>`);
    expect(h).toContain('res-mvp');
  });

  it('the アシスト column follows 撃破: each row its assists (0 from an older server)', () => {
    const { r, root } = make();
    const st = [{ id: 1, name: 'あ', team: 0, kills: 2, assists: 7, deaths: 1 }, { id: 2, name: 'い', team: 1, kills: 0, deaths: 3 }];
    r.show({ winner: 0, reason: 'gauge', lost: [...lost], stats: st }, 0, 1);
    const h = html(root());
    expect(h).toContain('<th>撃破</th><th>アシスト</th><th>戦死</th>');
    expect(h).toContain('<td>2</td><td>7</td><td>1</td>');
    expect(h).toContain('<td>0</td><td>0</td><td>3</td>');
    expect(resultView({ winner: 0, reason: 'gauge', lost: [...lost], stats: st }, 0).rows.map((x) => x.assists)).toEqual([7, 0]);
  });

  it('my 戦果: score with its breakdown', () => {
    const { r, root } = make();
    r.show(res, 0, 1);
    const mine = root().find('res-mine')!;
    expect(mine.textContent).toContain('戦果');
    expect(mine.find('res-score-n')!.textContent).toBe('8');
    const parts = mine.findAll('res-part').map((p) => p.textContent);
    expect(parts).toEqual(['撃破 ×22+4', '建築 ×21+2', '採掘12+1', 'ダメージ700+1']);
    expect(mine.find('res-cap')!.textContent).toBe('上限 10');
  });

  it('Esc closes it; the same result again is not a fresh one', () => {
    const { r } = make();
    expect(r.show(res, 0, 1)).toBe(true);
    expect(r.show(res, 0, 1)).toBe(false);
    r.hide();
    expect(r.open).toBe(false);
    expect(r.show(res, 0, 1)).toBe(false);
  });
});
