"""Contact sheet for a batch: 128 px final + 48 px preview, id and Japanese name, by group.
Names come from data/master.json and data/crafting.json (skills, materials, weapons), else the item's
"name"; an id with no name anywhere shows "MISSING NAME" in red.
Frame batches ("kind": "frame") show each frame 9-sliced at 300x120 and 120x40 instead.

CLI: python3 tools/art/sheet.py <batch.json> [out]   (default ART/sheets/<batch>.png)
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, str(Path(__file__).parent))
from families import ART, PUBLIC  # noqa: E402

MASTER = Path(__file__).resolve().parents[2] / 'data' / 'master.json'
CRAFTING = Path(__file__).resolve().parents[2] / 'data' / 'crafting.json'
FONT = Path.home() / '.local/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc'
BG = (0x14, 0x12, 0x1a)
CELL_W, CELL_H, COLS, PAD, HEAD_H = 300, 150, 4, 12, 40


def _font(size):
    try:
        return ImageFont.truetype(str(FONT), size)
    except OSError:
        return ImageFont.load_default(size)


CRAFTING_FAMILIES = ('skills', 'materials', 'weapons')


def _names(family, master, crafting):
    """id -> Japanese name: the batch family's rows in master.json and crafting.json first, then any
    crafting skill, material or weapon (their ids are unique across the file). Files are only read."""
    def rows(src, fams):
        try:
            data = json.loads(Path(src).read_text(encoding='utf-8'))
        except OSError:
            return []
        return [r for f in fams for r in data.get(f, []) if isinstance(r, dict) and 'id' in r and r.get('name')]
    out = {}
    for r in rows(master, (family,)) + rows(crafting, (family,)) + rows(crafting, CRAFTING_FAMILIES):
        out.setdefault(r['id'], r['name'])
    return out


def _find(family, id, size, art, public):
    for d in (art / family / 'final', public / 'icons' / family):
        p = d / f'{id}_{size}.webp'
        if p.exists():
            return p
    return None


def nine_slice(src: Image.Image, slice_px: int, border: int, size: tuple[int, int]) -> Image.Image:
    """CSS `border-image: <src> <slice> / <border>px / 0 stretch` without `fill`, nearest-neighbour."""
    src = src.convert('RGBA')
    sw, sh = src.size
    w, h = size
    s, b = slice_px, border
    out = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    xs_src, xs_dst = (0, s, sw - s, sw), (0, b, w - b, w)
    ys_src, ys_dst = (0, s, sh - s, sh), (0, b, h - b, h)
    for j in range(3):
        for i in range(3):
            if i == 1 and j == 1:
                continue
            box = (xs_src[i], ys_src[j], xs_src[i + 1], ys_src[j + 1])
            dw, dh = xs_dst[i + 1] - xs_dst[i], ys_dst[j + 1] - ys_dst[j]
            if dw > 0 and dh > 0:
                out.paste(src.crop(box).resize((dw, dh), Image.NEAREST), (xs_dst[i], ys_dst[j]))
    return out


FRAME_FILL = (14, 12, 18, 200)  # the kit's dark translucent body (--k-panel-bg)
FRAME_ROW_H = 150


def _backdrop(w: int, h: int) -> Image.Image:
    """a busy game-like backdrop (sky blue over grass green, with a few checker tiles) so key fringes show"""
    bd = Image.new('RGBA', (w, h))
    d = ImageDraw.Draw(bd)
    for y in range(h):
        t = y / max(1, h - 1)
        d.line((0, y, w, y), fill=(int(70 + 40 * t), int(110 + 50 * t), int(170 - 110 * t), 255))
    for x in range(0, w, 24):
        if (x // 24) % 2:
            d.rectangle((x, h - 12, x + 11, h - 1), fill=(220, 220, 220, 255))
    return bd


def _framed(src: Image.Image, slice_px: int, border: int, size: tuple[int, int]) -> Image.Image:
    w, h = size
    img = _backdrop(w, h)
    body = Image.new('RGBA', (w - 2 * border, h - 2 * border), FRAME_FILL)
    img.alpha_composite(body, (border, border))
    img.alpha_composite(nine_slice(src, slice_px, border, size))
    return img


def frame_sheet(batch: dict, out: Path, *, art: Path = ART, public: Path = PUBLIC) -> Path:
    items = batch['items']
    W = PAD + 200 + 300 + PAD + 120 + PAD + 360 + PAD
    H = 56 + len(items) * (FRAME_ROW_H + PAD) + PAD
    sheet = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(sheet)
    f_title, f_id, f_small = _font(24), _font(18), _font(13)
    d.text((PAD, 14), f"{batch['batch']}  (frames 9-sliced at 300x120, 120x40 and 120x40 x3)",
           fill=(232, 196, 106), font=f_title)
    y = 56
    for it in items:
        d.text((PAD, y + 4), it['id'], fill=(230, 230, 240), font=f_id)
        d.text((PAD, y + 30), f"{it['size']} px, slice {it['slice']}, border {it['border']}px",
               fill=(150, 150, 170), font=f_small)
        p = next((q for q in (art / batch['family'] / 'final' / f"{it['id']}.webp",
                              public / 'frames' / f"{it['id']}.webp") if q.exists()), None)
        x = PAD + 200
        if p is None:
            d.rectangle((x, y, x + 299, y + 119), fill=(120, 16, 24), outline=(255, 60, 60), width=2)
            d.text((x + 10, y + 40), 'MISSING', fill=(255, 220, 220), font=f_title)
        else:
            src = Image.open(p)
            raw = _backdrop(src.width, src.height)
            raw.alpha_composite(src.convert('RGBA'))
            z = 1 if src.height > (FRAME_ROW_H - 54) // 2 else 2  # the source itself, 2x when it fits
            sheet.paste(raw.resize((z * src.width, z * src.height), Image.NEAREST).convert('RGB'), (PAD, y + 52))
            sheet.paste(_framed(src, it['slice'], it['slice'], (300, 120)).convert('RGB'), (x, y))
            small = _framed(src, it['slice'], it['border'], (120, 40))
            sheet.paste(small.convert('RGB'), (x + 300 + PAD, y))
            sheet.paste(small.resize((360, 120), Image.NEAREST).convert('RGB'), (x + 300 + PAD + 120 + PAD, y))
        y += FRAME_ROW_H + PAD
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out)
    return out


def contact_sheet(batch: dict, out: Path, *, art: Path = ART, public: Path = PUBLIC,
                  master: Path = MASTER, crafting: Path = CRAFTING) -> Path:
    if batch.get('kind') == 'frame':
        return frame_sheet(batch, out, art=art, public=public)
    family, items = batch['family'], batch['items']
    names = _names(family, master, crafting)
    groups: dict[str, list[dict]] = {}
    for it in items:
        groups.setdefault(it.get('group', ''), []).append(it)
    rows = sum(1 + (len(g) + COLS - 1) // COLS for g in groups.values())
    heads = len(groups)
    W = PAD + COLS * (CELL_W + PAD)
    H = 56 + heads * HEAD_H + (rows - heads) * (CELL_H + PAD) + PAD
    sheet = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(sheet)
    f_title, f_head, f_id, f_name, f_small = _font(24), _font(20), _font(15), _font(20), _font(13)
    d.text((PAD, 14), f"{batch['batch']}  ({family}, {len(items)} items)", fill=(232, 196, 106), font=f_title)
    y = 56
    for group, its in groups.items():
        d.text((PAD, y + 8), group, fill=(200, 200, 220), font=f_head)
        y += HEAD_H
        for i, it in enumerate(its):
            cx = PAD + (i % COLS) * (CELL_W + PAD)
            cy = y + (i // COLS) * (CELL_H + PAD)
            big = _find(family, it['id'], 128, art, public)
            small = _find(family, it['id'], 64, art, public) or big
            if big is None:
                d.rectangle((cx, cy, cx + CELL_W - 1, cy + CELL_H - 1), fill=(120, 16, 24), outline=(255, 60, 60), width=2)
                d.text((cx + 10, cy + 50), 'MISSING', fill=(255, 220, 220), font=f_title)
            else:
                d.rectangle((cx, cy, cx + CELL_W - 1, cy + CELL_H - 1), fill=(30, 27, 38))
                sheet.paste(Image.open(big).convert('RGB').resize((128, 128), Image.LANCZOS), (cx + 11, cy + 11))
                sheet.paste(Image.open(small).convert('RGB').resize((48, 48), Image.LANCZOS), (cx + 150, cy + 11))
            d.text((cx + 150, cy + 66), it['id'], fill=(230, 230, 240), font=f_id)
            name = names.get(it['id']) or it.get('name', '')
            d.text((cx + 150, cy + 88), name or 'MISSING NAME', fill=(255, 255, 255) if name else (255, 80, 80),
                   font=f_name if name else f_id)
            tag = '既存 (done)' if it.get('done') else it.get('accent', '')
            d.text((cx + 150, cy + 118), tag, fill=(150, 150, 170), font=f_small)
        y += ((len(its) + COLS - 1) // COLS) * (CELL_H + PAD)
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out)
    return out


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if not argv:
        sys.exit('usage: sheet.py <batch.json> [out]')
    batch = json.loads(Path(argv[0]).read_text(encoding='utf-8'))
    out = Path(argv[1]) if len(argv) > 1 else ART / 'sheets' / f"{batch['batch']}.png"
    print(contact_sheet(batch, out))


if __name__ == '__main__':
    main()
