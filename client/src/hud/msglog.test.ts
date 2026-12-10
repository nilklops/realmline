import { describe, expect, it } from 'vitest';
import { fakeParent } from '../fakedom';
import { KillFeed } from './feedback';
import { LOG_DEDUPE_MS, LOG_MAX, MessageLog, MessageLogView, seatLine } from './msglog';

describe('message log', () => {
  it('keeps the last LOG_MAX lines oldest first', () => {
    const log = new MessageLog();
    const v0 = log.version;
    for (let i = 0; i < 60; i++) log.add(i * 2000, 'system', `t${i}`);
    expect(LOG_MAX).toBe(50);
    expect(log.lines.length).toBe(50);
    expect(log.lines[0].text).toBe('t10');
    expect(log.lines[49].text).toBe('t59');
    expect(log.version).toBeGreaterThan(v0);
  });

  it('same text within LOG_DEDUPE_MS is one line', () => {
    expect(LOG_DEDUPE_MS).toBe(1000);
    const log = new MessageLog();
    log.add(0, 'system', 'x');
    log.add(999, 'system', 'x');
    expect(log.lines.length).toBe(1);
    log.add(1000, 'system', 'x');
    expect(log.lines.length).toBe(2);
    log.add(1001, 'system', 'y');
    log.add(1002, 'system', 'x');
    expect(log.lines.length).toBe(4);
  });

  it('a kill line feeds the kill feed', () => {
    const log = new MessageLog();
    const f = new KillFeed();
    log.onKill = (l) => f.add(l.at, l.killer!.name, l.victim!.name, l.tag ?? null, l.killer!.team, l.victim!.team);
    log.kill(5, 'A', 'B', 'kill', 0, 1);
    expect(f.lines[0]).toMatchObject({ killer: 'A', victim: 'B', tag: 'kill' });
    expect(log.lines.at(-1)!.kind).toBe('kill');
    expect(log.lines.at(-1)!.text).toBe('A ⟫ B');
  });

  it("others' kills go to the feed only; mine stay in the log", () => {
    const log = new MessageLog();
    const fed: string[] = [];
    log.onKill = (l) => fed.push(l.text);
    log.kill(1, 'A', 'B', null, 0, 1, 'ほ5');
    log.kill(2, 'me', 'C', 'kill', 0, 1);
    log.kill(3, 'D', 'me', 'death', 1, 0);
    expect(fed).toEqual(['A ⟫ B', 'me ⟫ C', 'D ⟫ me']);
    expect(log.lines.map((l) => l.text)).toEqual(['me ⟫ C', 'D ⟫ me']);
  });

  it('kill line names are text, not HTML', () => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const { doc, parent, asHtml } = fakeParent();
    g.document = doc;
    try {
      const log = new MessageLog();
      const view = new MessageLogView(asHtml, log);
      log.kill(0, '<b>x</b>', 'y', 'kill', 0, 1);
      view.frame();
      const rows = parent.findAll('ml-row');
      const row = rows.find((r) => r.textContent.includes('<b>x</b>'));
      expect(row).toBeTruthy();
      expect(row!.findAll('tflag').length).toBe(2);
    } finally {
      g.document = was;
    }
  });

  it('the view appends new rows, drops the overflow and leaves an unchanged log alone', () => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const { doc, parent, asHtml } = fakeParent();
    g.document = doc;
    try {
      const log = new MessageLog();
      const view = new MessageLogView(asHtml, log);
      log.add(0, 'system', 'first');
      view.frame();
      const first = parent.findAll('ml-row')[0];
      log.add(5000, 'system', 'second');
      view.frame();
      expect(parent.findAll('ml-row')[0]).toBe(first);
      expect(parent.findAll('ml-row').map((r) => r.textContent)).toEqual(['first', 'second']);
      for (let i = 0; i < 60; i++) log.add(10000 + i * 2000, 'system', `t${i}`);
      view.frame();
      const rows = parent.findAll('ml-row');
      expect(rows.length).toBe(LOG_MAX);
      expect(rows[0].textContent).toBe('t10');
      expect(rows.at(-1)!.textContent).toBe('t59');
    } finally {
      g.document = was;
    }
  });
});

describe('seat lines (battle rooms)', () => {
  it('says who left for a bot and who came back', () => {
    expect(seatLine('bot', 'あお')).toBe('あおが離脱、BOTが交代しました');
    expect(seatLine('back', 'あお')).toBe('あおが戻り、BOTと交代しました');
    expect(seatLine('bot', '')).toBe('味方が離脱、BOTが交代しました');
    expect(seatLine('x', 'あお')).toBeNull();
  });
});
