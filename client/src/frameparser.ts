// 枠 (u8 type | u32 len LE | payload) の逐次パーサ。1 回の read が枠の途中で切れても、複数枠をまとめて含んでも動く。
export const FR_JSON = 1, FR_BINARY = 2;
export const MAX_FRAME = 4 * 1024 * 1024; // サーバーの netframe.MaxFrame と同じ

export class FrameParser {
  private buf = new Uint8Array(4096);
  private rd = 0; // 読み出し位置
  private wr = 0; // 書き込み位置

  // 追加バイトを蓄積し、完成した枠を順に onFrame へ渡す。payload は独立した ArrayBuffer(コピー)。
  push(chunk: Uint8Array, onFrame: (type: number, payload: ArrayBuffer) => void): void {
    this.append(chunk);
    while (this.wr - this.rd >= 5) {
      const o = this.rd, b = this.buf;
      const len = (b[o + 1] | (b[o + 2] << 8) | (b[o + 3] << 16) | (b[o + 4] << 24)) >>> 0;
      if (len > MAX_FRAME) throw new Error(`frame too large: ${len}`);
      if (this.wr - o - 5 < len) break;
      const payload = b.slice(o + 5, o + 5 + len).buffer as ArrayBuffer;
      this.rd = o + 5 + len;
      onFrame(b[o], payload);
    }
    if (this.rd === this.wr) this.rd = this.wr = 0;
  }

  private append(chunk: Uint8Array) {
    const live = this.wr - this.rd;
    if (this.wr + chunk.length > this.buf.length) {
      // 詰めるか、足りなければ倍々で拡張 (償却 O(n))
      let cap = this.buf.length;
      while (cap < live + chunk.length) cap *= 2;
      const nb = cap === this.buf.length ? this.buf : new Uint8Array(cap);
      if (nb === this.buf) nb.copyWithin(0, this.rd, this.wr); else nb.set(this.buf.subarray(this.rd, this.wr));
      this.buf = nb;
      this.rd = 0;
      this.wr = live;
    }
    this.buf.set(chunk, this.wr);
    this.wr += chunk.length;
  }
}

export function encodeFrame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, payload.length, true);
  out.set(payload, 5);
  return out;
}

export function encodeJSON(m: unknown): Uint8Array {
  return encodeFrame(FR_JSON, new TextEncoder().encode(JSON.stringify(m)));
}
