// A small PNG decoder for the map files: 16-bit greyscale (height.png) and
// 8-bit RGBA (masks.png). The browser's image decoding would turn 16-bit
// samples into 8 bits and premultiply alpha, so the map is decoded here,
// exactly like the server's Go image/png.

export interface PngImage {
  width: number;
  height: number;
  /** samples per pixel */
  channels: number;
  bitDepth: 8 | 16;
  /** row-major samples (16-bit values as numbers) */
  data: Uint16Array | Uint8Array;
}

async function inflate(z: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const out = new Blob([z as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function decodePNG(buf: ArrayBuffer): Promise<PngImage> {
  const b = new Uint8Array(buf);
  const v = new DataView(buf);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (sig.some((s, i) => b[i] !== s)) throw new Error('PNG ではありません');
  let p = 8;
  let w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
  const idat: Uint8Array[] = [];
  while (p + 8 <= b.length) {
    const len = v.getUint32(p);
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    const body = b.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = v.getUint32(p + 8);
      h = v.getUint32(p + 12);
      depth = body[8];
      ctype = body[9];
      interlace = body[12];
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[ctype];
  if (!channels || (depth !== 8 && depth !== 16) || interlace !== 0) throw new Error(`未対応の PNG (type ${ctype}, depth ${depth})`);
  const all = new Uint8Array(idat.reduce((s, c) => s + c.length, 0));
  let o = 0;
  for (const c of idat) {
    all.set(c, o);
    o += c.length;
  }
  const raw = await inflate(all);
  const bpp = (channels * depth) / 8;
  const stride = w * bpp;
  const px = new Uint8Array(h * stride);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const up = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let val = src[x];
      switch (f) {
        case 0: break;
        case 1: val += a; break;
        case 2: val += up; break;
        case 3: val += (a + up) >> 1; break;
        case 4: {
          const pp = a + up - c;
          const pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c);
          val += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
          break;
        }
        default: throw new Error(`PNG フィルタ ${f} は不正です`);
      }
      cur[x] = val & 255;
    }
    prev = cur;
  }
  if (depth === 8) return { width: w, height: h, channels, bitDepth: 8, data: px };
  const d16 = new Uint16Array(w * h * channels);
  for (let i = 0; i < d16.length; i++) d16[i] = (px[2 * i] << 8) | px[2 * i + 1];
  return { width: w, height: h, channels, bitDepth: 16, data: d16 };
}
