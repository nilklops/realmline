import { describe, expect, it } from 'vitest';
import { LagQueue, parseLag } from './lagqueue';

describe('LagQueue', () => {
  it('releases nothing before the delay, then FIFO', () => {
    const q = new LagQueue<string>(100);
    q.push('a', 0);
    q.push('b', 10);
    expect(q.drain(99)).toEqual([]);
    expect(q.drain(100)).toEqual(['a']);
    q.push('c', 105);
    expect(q.drain(205)).toEqual(['b', 'c']);
    expect(q.size).toBe(0);
  });
  it('delay 0 passes items straight through', () => {
    const q = new LagQueue<number>(0);
    q.push(1, 50);
    q.push(2, 50);
    expect(q.drain(50)).toEqual([1, 2]);
  });
});

describe('parseLag', () => {
  it.each([['?lag=100', 100], ['?debug&lag=200', 200], ['', 0], ['?lag=abc', 0], ['?lag=-5', 0], ['?lag=5000', 1000], ['?lag=12.7', 12]])('%s → %i', (s, v) =>
    expect(parseLag(s)).toBe(v));
});
