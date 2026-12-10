"""Draws the game's mouse cursors (spec: the cursor looks like the game; the real mouse still drives it).

A pixel-art arrow on a 16x16 grid drawn at 2 px per cell (32x32), gold with a dark outline like the UI's gold
frames; `cursor-pointer` is the same arrow brighter with a small spark for things you can click.
Run: python3 -I tools/cursor/make_cursors.py  (writes client/public/ui/cursor-*.png, 1x and 2x)
"""
from PIL import Image

# the arrow's shape, '#' filled; the tip is cell (0, 0) = the hotspot
SHAPE = [
    "#",
    "##",
    "###",
    "####",
    "#####",
    "######",
    "#######",
    "########",
    "#########",
    "##########",
    "######",
    "###.###",
    "##...###",
    "#.....###",
    "......###",
    ".......#",
]
OUT = (42, 24, 6, 255)          # dark outline (the panels' #2a1806)
GOLD = [(255, 246, 210, 255), (243, 210, 126, 255), (217, 170, 74, 255), (185, 138, 46, 255)]
BRIGHT = [(255, 255, 240, 255), (255, 232, 150, 255), (246, 196, 92, 255), (214, 160, 58, 255)]

def filled(x, y):
    return 0 <= y < len(SHAPE) and 0 <= x < len(SHAPE[y]) and SHAPE[y][x] == "#"

def draw(scale, ramp, spark):
    n = 18
    im = Image.new("RGBA", (n * scale, n * scale), (0, 0, 0, 0))
    px = im.load()
    def cell(cx, cy, c):
        for dy in range(scale):
            for dx in range(scale):
                px[(cx + 1) * scale + dx - scale + scale, (cy + 1) * scale + dy - scale + scale] = c
    # outline: any empty cell next to a filled one
    for y in range(-1, 17):
        for x in range(-1, 17):
            if filled(x, y):
                continue
            if any(filled(x + dx, y + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)):
                if 0 <= x + 1 < n and 0 <= y + 1 < n:
                    cell(x, y, OUT)
    for y, row in enumerate(SHAPE):
        for x, ch in enumerate(row):
            if ch != "#":
                continue
            # light from the top-left: a voxel-like bevel (edge cells lighter, far side darker)
            edge_l = not filled(x - 1, y)
            edge_r = not filled(x + 1, y) or not filled(x, y + 1)
            k = 0 if edge_l else 3 if edge_r else 1 if (x + y) % 3 else 2
            cell(x, y, ramp[k])
    if spark:
        for (x, y) in [(12, 2), (11, 3), (13, 3), (12, 4), (12, 3)]:
            cell(x, y, (255, 255, 255, 255) if (x, y) == (12, 3) else (255, 226, 120, 255))
    return im

for name, ramp, spark in [("cursor", GOLD, False), ("cursor-pointer", BRIGHT, True)]:
    for s, suf in [(2, ""), (4, "@2x")]:
        draw(s, ramp, spark).save(f"client/public/ui/{name}{suf}.png")
print("ok")
