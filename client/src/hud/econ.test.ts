import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { St } from '../protocol';
import { ECON_ERROR_TEXT, ITEM_BLOCK_SHORT, ITEM_ERROR_TEXT, MiningTracker, interactionHint, itemBlock, miningChip } from './econ';

const jp = /[ぁ-んァ-ヶ一-龠]/;

describe('econ texts', () => {
  it('has a Japanese reason for every econ and item code the server sends', () => {
    const src = readFileSync(new URL('../../../server/warglue.go', import.meta.url), 'utf8');
    const codes = [...src.matchAll(/\{econ\.Err\w+, "(\w+)"\}/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThanOrEqual(15);
    for (const c of [...codes, 'phase', 'busy', 'declined']) expect(ECON_ERROR_TEXT[c] ?? ITEM_ERROR_TEXT[c], c).toMatch(jp);
    for (const c of ['item', 'dead', 'busy', 'stiff', 'budget', 'slot_busy', 'phase']) expect(ITEM_ERROR_TEXT[c], c).toMatch(jp);
  });
});

describe('items (F/G)', () => {
  const ok = { budget: 60, lockUntil: 0, now: 1000, state: St.Idle, regenUntil: { HP: 0, PW: 0 } };
  it('allows a use when idle with budget', () => expect(itemBlock('regen', ok)).toBeNull());
  it('blocks on budget, stiffness, attack/stun, death and a busy regen slot', () => {
    expect(itemBlock('regen', { ...ok, budget: 4 })).toBe('budget');
    expect(itemBlock('regen', { ...ok, lockUntil: 1200 })).toBe('stiff');
    expect(itemBlock('regen', { ...ok, state: St.Startup })).toBe('busy');
    expect(itemBlock('regen', { ...ok, state: St.Stun })).toBe('busy');
    expect(itemBlock('regen', { ...ok, state: St.Dead })).toBe('dead');
    expect(itemBlock('regen', { ...ok, regenUntil: { HP: 5000, PW: 0 } })).toBe('slot_busy');
    expect(itemBlock('bread', { ...ok, regenUntil: { HP: 5000, PW: 0 } })).toBeNull(); // instant items take no slot
    expect(itemBlock('pw_potion', { ...ok, regenUntil: { HP: 5000, PW: 0 } })).toBeNull();
  });
});

describe('item block codes', () => {
  it('has a slot label and a toast text for every predicted code', () => {
    for (const c of ['item', 'dead', 'budget', 'stiff', 'busy', 'slot_busy']) {
      expect(ITEM_BLOCK_SHORT[c], c).toMatch(jp);
      expect(ITEM_ERROR_TEXT[c], c).toMatch(jp);
    }
  });
});

describe('mining gauge', () => {
  it('does not restart when held changes for another reason (trade, warehouse)', () => {
    const m = new MiningTracker('war_5');
    const at = (now: number, held: number) => m.update(now, { crouch: true, moving: false, alive: true, nearNode: true, held });
    at(0, 3);
    expect(at(1500, 3)!.progress).toBeCloseTo(0.5);
    expect(at(2100, 1)!.progress).toBeCloseTo(0.7); // a trade gave 2 away: same cycle
  });

  it('fills over the mode interval while crouching still at a node and restarts on a mined crystal or a move', () => {
    const m = new MiningTracker('war_5');
    const at = (now: number, over: Partial<Parameters<MiningTracker['update']>[1]> = {}) =>
      m.update(now, { crouch: true, moving: false, alive: true, nearNode: true, held: 0, ...over });
    expect(at(0)).toEqual({ progress: 0, needMs: 3000 }); // 5000 ms × 0.6
    expect(at(1500)!.progress).toBeCloseTo(0.5);
    expect(at(3000, { held: 1 })!.progress).toBe(0); // a crystal arrived: next one
    expect(at(4500, { held: 1 })!.progress).toBeCloseTo(0.5);
    expect(at(4600, { held: 1, moving: true })).toBeNull();
    expect(at(4700, { held: 1 })!.progress).toBe(0);
    expect(at(5000, { held: 1, nearNode: false })).toBeNull();
    expect(at(5100, { held: 12 })!.needMs).toBe(6000);
    expect(at(5200, { held: 25 })).toEqual({ progress: 0, needMs: -1 }); // self-mine cap
  });
});

describe('mining chip', () => {
  it('shows progress n/s seconds, the node reserve, and how to stop when toggled', () => {
    expect(miningChip({ progress: 0.4, needMs: 3000 }, { toggled: true, left: 87 })).toEqual({ label: '採掘中…', text: '1.2 / 3.0 秒', left: '鉱脈 残り 87', stop: 'X で停止' });
    expect(miningChip({ progress: 0.4, needMs: 3000 }, { toggled: false, left: null })).toEqual({ label: '採掘中…', text: '1.2 / 3.0 秒', left: '', stop: 'C を離すと停止' });
    expect(miningChip({ progress: 0, needMs: -1 }, { toggled: true, left: 3 }).text).toMatch(/自力では/);
  });
});

describe('interaction prompt', () => {
  const v = { dead: false, building: false, crouch: false, nearNode: false, warehouse: false, trade: false };
  it('on foot: mine, warehouse, trade in that order', () => {
    expect(interactionHint({ ...v, nearNode: true, warehouse: true })).toMatch(/採掘/);
    expect(interactionHint({ ...v, warehouse: true, trade: true })).toMatch(/倉庫/);
    expect(interactionHint({ ...v, trade: true })).toMatch(/渡す/);
    expect(interactionHint({ ...v, nearNode: true, crouch: true })).toBe('');
  });
  it('the mining prompt names the toggle key; a dry node says so instead', () => {
    expect(interactionHint({ ...v, nearNode: true })).toMatch(/^X 採掘/);
    expect(interactionHint({ ...v, nearNode: true, nodeDry: true })).toMatch(/掘り尽くされ/);
    expect(interactionHint({ ...v, nearNode: true, nodeDry: true, warehouse: true })).toMatch(/掘り尽くされ/);
  });
  it('summoned: never the mining prompt; warehouse and trade only for a summon that may trade', () => {
    expect(interactionHint({ ...v, nearNode: true, summonCanTrade: true })).toBe('');
    expect(interactionHint({ ...v, nearNode: true, warehouse: true, trade: true, summonCanTrade: false })).toBe('');
    expect(interactionHint({ ...v, warehouse: true, summonCanTrade: true })).toMatch(/倉庫/);
  });
});
