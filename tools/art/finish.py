"""Centre-crop to square, Lanczos downscale, write webp icons."""
import argparse
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
from families import FAMILIES, PUBLIC, sizes_for  # noqa: E402


def finish(src: Path, out_dir: Path, id: str, sizes: tuple[int, ...]) -> list[Path]:
    img = Image.open(src).convert('RGB')
    w, h = img.size
    s = min(w, h)
    left, top = (w - s) // 2, (h - s) // 2
    img = img.crop((left, top, left + s, top + s))
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = []
    for size in sizes:
        p = out_dir / f'{id}_{size}.webp'
        img.resize((size, size), Image.LANCZOS).save(p, 'WEBP', quality=82, method=6)
        paths.append(p)
    return paths


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('family', choices=FAMILIES)
    ap.add_argument('src', nargs='+', type=Path)
    ap.add_argument('--out', type=Path, default=None)
    ap.add_argument('--id', default=None, help='id override (single source only)')
    a = ap.parse_args(argv)
    out = a.out or PUBLIC / 'icons' / a.family
    if a.id and len(a.src) != 1:
        ap.error('--id needs exactly one source')
    for s in a.src:
        print(*finish(s, out, a.id or s.stem, sizes_for(a.family)))


if __name__ == '__main__':
    main()
