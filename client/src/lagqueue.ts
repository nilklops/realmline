// デバッグ用の遅延注入キュー。?lag=<ms> で net.worker が送受信の両方向に挟む。
export class LagQueue<T> {
  private items: { at: number; item: T }[] = [];
  constructor(private readonly delayMs: number) {}

  push(item: T, now: number): void {
    this.items.push({ at: now + this.delayMs, item });
  }

  /** 公開時刻 (pushedAt + delay) が now 以下のものを FIFO で取り出す */
  drain(now: number): T[] {
    let n = 0;
    while (n < this.items.length && this.items[n].at <= now) n++;
    return this.items.splice(0, n).map((x) => x.item);
  }

  get size(): number {
    return this.items.length;
  }
}

/** ?lag=<ms>: 整数 ms を [0, 1000] に丸める。未指定・数値でない・負は 0 */
export function parseLag(search: string): number {
  const v = parseFloat(new URLSearchParams(search).get('lag') ?? '');
  if (!Number.isFinite(v) || v < 0) return 0;
  return Math.min(1000, Math.floor(v));
}
