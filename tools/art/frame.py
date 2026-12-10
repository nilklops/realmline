"""Chroma-key a frame PNG to alpha and downscale it (nearest) to lossless webp."""
import argparse
from pathlib import Path

from PIL import Image

BRONZE = (138, 106, 58)


def key_frame(src: Path, out: Path, size: int, key=(0, 255, 0), tol=60) -> Path:
    img = Image.open(src).convert('RGBA')
    w, h = img.size
    px = img.load()
    tol2 = tol * tol
    clear = [[False] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            d = (r - key[0]) ** 2 + (g - key[1]) ** 2 + (b - key[2]) ** 2
            if d <= tol2 or a == 0:
                clear[y][x] = True
    for y in range(h):
        for x in range(w):
            if clear[y][x]:
                px[x, y] = (0, 0, 0, 0)
                continue
            edge = any(
                0 <= x + dx < w and 0 <= y + dy < h and clear[y + dy][x + dx]
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)))
            if edge:  # despill: pull the green fringe toward bronze
                r, g, b, a = px[x, y]
                g2 = min(g, (r + b) // 2 + 10)
                px[x, y] = ((r * 2 + BRONZE[0]) // 3, (g2 * 2 + BRONZE[1]) // 3,
                            (b * 2 + BRONZE[2]) // 3, a)
    img = img.resize((size, size), Image.NEAREST)
    out.parent.mkdir(parents=True, exist_ok=True)
    img.save(out, 'WEBP', lossless=True)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('src', type=Path)
    ap.add_argument('out', type=Path)
    ap.add_argument('size', type=int)
    a = ap.parse_args(argv)
    print(key_frame(a.src, a.out, a.size))


if __name__ == '__main__':
    main()
