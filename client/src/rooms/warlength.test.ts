import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeDoc, type FakeEl } from '../fakedom';
import { warSelector } from './screens';
import { type ModeInfo, rowSub, warLabel, warOptions, warPick } from './view';

const war50: ModeInfo = { id: 'war_50', per: 50, maps: [], lengths: [10, 15, 20, 25, 30], defaultMin: 30, pickMin: 15 };
const war5: ModeInfo = { id: 'war_5', per: 5, maps: [], lengths: [10], defaultMin: 10, pickMin: 10 };

describe('試合時間 view', () => {
  it('labels, options and the pick', () => {
    expect(warLabel(15)).toBe('15 分');
    expect(warLabel(0)).toBe('');
    expect(warOptions(war50).map((o) => o.label)).toEqual(['10 分', '15 分', '20 分', '25 分', '30 分']);
    expect(warOptions(war50).filter((o) => o.std).map((o) => o.value)).toEqual([30]);
    expect(warOptions(undefined)).toEqual([]);
    expect(warPick(war50)).toBe(15);
    expect(warPick(war5)).toBe(10);
  });

  it('the room list line shows the length', () => {
    expect(rowSub({ mapName: '焔の大釜', per: 50, war: 15 })).toBe('焔の大釜・50 対 50・15 分');
    expect(rowSub({ mapName: '焔の大釜', per: 50 })).toBe('焔の大釜・50 対 50');
  });
});

const g = globalThis as { document?: unknown };
let doc: FakeDoc;
let was: unknown;
beforeEach(() => {
  was = g.document;
  doc = new FakeDoc();
  g.document = doc;
});
afterEach(() => {
  g.document = was;
});

describe('試合時間 selector', () => {
  const body = () => doc.body as unknown as HTMLElement;

  it('shows the lengths with the standard one tagged, the value on, and picks on click', () => {
    const picks: number[] = [];
    const box = warSelector(body(), war50, 15, false, (v) => picks.push(v)) as unknown as FakeEl;
    expect(box.find('rm-war-head')?.textContent).toBe('試合時間');
    const bs = box.findAll('rm-segb');
    expect(bs.map((b) => b.dataset.war)).toEqual(['10', '15', '20', '25', '30']);
    expect(bs.filter((b) => b.classList.contains('on')).map((b) => b.dataset.war)).toEqual(['15']);
    expect(bs[4].find('rm-war-std')?.textContent).toBe('標準');
    expect(bs[1].find('rm-war-std')).toBeUndefined();
    bs[0].onclick?.();
    expect(picks).toEqual([10]);
    expect(bs.filter((b) => b.classList.contains('on')).map((b) => b.dataset.war)).toEqual(['10']);
  });

  it('is read-only for members other than the owner', () => {
    const picks: number[] = [];
    const box = warSelector(body(), war50, 20, true, (v) => picks.push(v)) as unknown as FakeEl;
    const bs = box.findAll('rm-segb');
    expect(bs.every((b) => (b as unknown as { disabled: boolean }).disabled)).toBe(true);
    bs[0].onclick?.();
    expect(picks).toEqual([]);
  });
});
