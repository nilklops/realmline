import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodePNG } from './png';

describe('decodePNG', () => {
  it('reads the battlefield height (16-bit grey) and masks (RGBA)', async () => {
    const hb = readFileSync(new URL('../../maps/twin_river_5/height.png', import.meta.url));
    const h = await decodePNG(hb.buffer.slice(hb.byteOffset, hb.byteOffset + hb.byteLength));
    expect([h.width, h.height, h.channels, h.bitDepth]).toEqual([257, 257, 1, 16]);
    let lo = Infinity, hi = -Infinity;
    for (const s of h.data) { lo = Math.min(lo, s); hi = Math.max(hi, s); }
    // river bed 5.5 m .. plateau 22 m at heightScale 0.001
    expect(lo).toBe(5500);
    expect(hi).toBe(22000);
    const mb = readFileSync(new URL('../../maps/twin_river_5/masks.png', import.meta.url));
    const m = await decodePNG(mb.buffer.slice(mb.byteOffset, mb.byteOffset + mb.byteLength));
    expect([m.width, m.height, m.channels, m.bitDepth]).toEqual([256, 256, 4, 8]);
    let water = 0;
    for (let i = 0; i < 256 * 256; i++) if (m.data[i * 4 + 2] >= 128) water++;
    expect(water).toBe(5194);
  });
});
