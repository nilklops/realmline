// ?perf: the HUD's share of each frame (Task 13: HUD cost p95 <= 1 ms in war_50 with 99 bots and in the town
// with 199 bots). The scenes time their HUD blocks with one performance.now() pair each, sum them per frame
// and add() the sum; client/scripts/ui-perf.mjs reads window.__hudPerf and summarises it with hudStats.

/** per-frame HUD cost (ms); stops recording at `cap` entries (a ?perf tab left open does not grow without bound) */
export class HudPerf {
  readonly ms: number[] = [];

  constructor(private readonly cap = 200_000) {}

  add(ms: number): void {
    if (this.ms.length < this.cap) this.ms.push(ms);
  }

  reset(): void {
    this.ms.length = 0;
  }
}

/** nearest rank, as client/scripts/perfstats.mjs: pX = sorted[ceil(X·n) − 1] */
const rank = (s: number[], p: number): number => s[Math.max(0, Math.ceil(p * s.length) - 1)];

/** count, nearest-rank p50/p95/p99 and the worst of `ms` (all 0 for an empty sample) */
export function hudStats(ms: number[]): { n: number; p50: number; p95: number; p99: number; max: number } {
  if (!ms.length) return { n: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const s = [...ms].sort((a, b) => a - b);
  return { n: s.length, p50: rank(s, 0.5), p95: rank(s, 0.95), p99: rank(s, 0.99), max: s[s.length - 1] };
}
