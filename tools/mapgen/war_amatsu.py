#!/usr/bin/env python3
"""50v50 battlefield 天つ浮島 (amatsu_50), an original layout (M8: a chain of sky islands).

Run from the repo root:  python3 -I tools/mapgen/war_amatsu.py

Drawn as a 800 m square (M8), built at 520 m (M13), rotate180 (team A west, B east). Tall flat-topped islands
(+32 m) stand in a misty valley (+4 m, a stream winding through it) and are
joined by long high bridges; the valley floor is the low road, and every
island has a way up from it. The islands stand on three rows:
  - the middle row: A's home island (the keep, +38 m) -> A's middle
    island -> the central island, whose summit (+42 m, crystal c3, the ruined
    sky shrine) is climbed by stairs -> B's middle island -> B's home;
  - the north row: A's north island (crystal c6) -> the north centre island
    -> B's south island's rotation, i.e. B's north island (crystal c5) ...
    and the south row likewise (A's south island carries c4, B's c7);
  - A's home island reaches its north and south islands by spurs and short
    bridges.
Ways up from the valley: a long ramp cut along a cliff on every island, a
grand stair on the central island, and the home island's switchbacks.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, union, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 800.0       # the design size: coordinates below are in M8's 800 m metres
SIZE = 520.0    # M13: the map is built at 520 m (warlib design scale: the layout shrinks, heights stay)
C = S / 2
m = WarMap("amatsu_50", "天つ浮島", "war_50", SIZE, design=S, description="霧の谷にそびえる浮島の列。三筋の高橋と谷底の道、中央島の天の祠",
           look={"theme": "skyisles", "bands": {"bank": [3.0, 5.5], "low": [5.5, 10.0], "mid": [16.0, 26.0], "high": [29.0, 40.0]},
                 "palette": {"bed": "#7f8f8a", "bank": "#8aa08a", "low": "#5f9258", "mid": "#86a65e", "high": "#8fbf62",
                             "rock": "#a49c94", "rockDark": "#6f6a72", "water": "#5d9fc4", "fog": "#d7e3ef", "sky": "#9ec4ec",
                             "sun": "#fff4de", "shadowTint": "#6676b4"},
                 "fogScale": 0.75})
m.clear_stairs = True   # no buildings on stairs and narrow ramps (M8)

TOP, KEEP, SUMMIT, FLOOR, BED = 32.0, 38.0, 42.0, 4.0, 3.0
CLIFF = 4.0

m.fill(lambda X, Z: np.full(X.shape, FLOOR))
m.noise(1.0, 22.0, 0.4)
m.noise(0.4, 8.0, 1.7)
for (x, z, h, sg) in ((170, 110, 3.0, 16), (320, 560, 2.5, 14), (170, 700, 3.0, 15), (320, 250, 2.0, 12)):
    m.hill(x, z, h, sg)

# ---- the islands (team A's; the rotation adds B's). Rounded boxes with wavy cliffs
HOME = box(80, C, 82, 150, r=24)
SPUR_N = box(196, 252, 40, 22, r=8)
AM = box(244, C, 44, 52, r=14)
AN = box(244, 146, 44, 44, r=14)
CN = box(C, 150, 50, 40, r=14)
CEN = box(C, C, 54, 56, r=18)
for sdf, sd in ((HOME, 0.2), (SPUR_N, 0.9), (AM, 1.4), (AN, 2.2), (CN, 2.9)):
    m.rise(wobble(sdf, 2.2, 11, sd), TOP, CLIFF)
m.rise(wobble(box(196, 548, 40, 22, r=8), 2.2, 11, 3.3), TOP, CLIFF)          # the south spur (to A's south island)
m.rise(wobble(box(244, 654, 44, 44, r=14), 2.2, 11, 3.9), TOP, CLIFF)         # A's south island
m.rise(wobble(CEN, 2.0, 12, 0.6), TOP, CLIFF, sym=False)
# the central summit (+42 m) and its stairs (west; the rotation adds east... centred: one op, two stairs)
m.rise(wobble(box(C, C, 22, 26, r=8), 1.0, 7, 0.4), SUMMIT, 3.0, sym=False)
m.level(box(C, C, 19, 23, r=7), SUMMIT, 0.0, sym=False)
m.ramp([(C - 46, C - 12), (C - 22, C - 12)], 10, [TOP + 0.1, SUMMIT], stairs=True, pave="flags", ext=1)

# ---- the home keep
m.base(78.0, C)
keep = box(78, C, 32, 46, r=8)
m.rise(wobble(keep, 1.0, 7, 0.3), KEEP, 3.0)
m.level(keep, KEEP, 0.0)
m.ramp([(110, C), (126, C)], 14, [KEEP, TOP + 0.1], stairs=True, pave="flags", ext=2)
m.ramp([(56, 344), (78, 338), (100, 336)], 8, [KEEP, KEEP - 2, TOP + 0.1], pave="lane", ext=2)
m.ramp([(56, 456), (78, 462), (100, 464)], 8, [KEEP, KEEP - 2, TOP + 0.1], pave="lane", ext=2)
m.pave(box(78, C, 27, 41, r=6), "flags")

# ---- ways up from the valley (team A's)
# home island: a switchback down its east cliff (north of the middle bridge)
m.ramp([(156, 330), (168, 286), (176, 284), (178, 326)], 9, [TOP, 20.0, 20.0, FLOOR + 0.1], pave="lane", ext=2)
# M12: the legs are 8 m apart on a 3.125 m grid: the slot between them and a notch beside the landing came out one
# vertex wide (V-shaped, 6-18 m deep, off the navmesh), and bodies that fell in were trapped. Fill them level with
# the lower side (the down-leg, the landing).
m.fill_slots(box(170, 298, 16, 26))
# the middle island: a ramp cut along its south cliff
m.ramp([(206, 452), (284, 452), (300, 468)], 9, [TOP, 12.0, FLOOR + 0.1], pave="lane", ext=2)   # M13: the bend at 12 m (was 16: 0.81 below it)
# the north island: a ramp along its west cliff, down to the north valley
m.ramp([(202, 116), (202, 172), (186, 192)], 9, [TOP, 16.0, FLOOR + 0.1], pave="lane", ext=2)
# the north centre island: a stair down its south face into the valley
m.ramp([(C + 28, 186), (C + 28, 250)], 10, [TOP, FLOOR + 0.1], stairs=True, pave="flags", ext=2)  # M13: longer (grade <= 0.72 at the built size)
# the central island: a grand stair from the valley (north face; the rotation adds the south one)
m.ramp([(C + 6, C - 52), (C + 6, C - 110)], 24, [TOP, FLOOR + 0.1], stairs=True, pave="flags", ext=2)   # 24 m: a 14 m one jammed
# A's south island: a ramp along its south cliff
m.ramp([(206, 694), (270, 694), (296, 680)], 9, [TOP, 16.0, FLOOR + 0.1], pave="lane", ext=2)
m.rim(20, 26, 14, noise_amp=4.0)
m.closing(3.0)

# ---- the valley stream (water) winding north-south between the islands
stream = [(318.0 + 10 * np.sin(z / 47.0), float(z)) for z in np.linspace(-10, 810, 40)]
m.river(stream, BED, 4.0, 6.5)
for pts in ([(126, C), (150, C)], [(300, 470), (330, 520)], [(190, 190), (180, 230)], [(C + 6, C - 110), (C + 20, 236)]):
    m.pave(path(pts, 2.4), "lane")
m.build()

# ---- props: the high bridges (team A's; the rotation adds B's)
BW = 6.0   # half width of a deck (12 m: 8 m decks jammed with 50 a side)
top = TOP + 0.12
m.bridge(156.0, C - BW, 206.0, C + BW, top=top)                 # home -> middle island
m.bridge(282.0, C - BW, 352.0, C + BW, top=top)                 # middle island -> central island
m.bridge(282.0, 146 - BW, 356.0, 146 + BW, top=top)             # north island -> north centre island
m.bridge(444.0, 150 - BW, 516.0, 150 + BW, top=top)             # north centre island -> B's north island
m.bridge(220.0 - BW, 186.0, 220.0 + BW, 234.0, top=top)         # north spur -> north island
m.bridge(220.0 - BW, 566.0, 220.0 + BW, 614.0, top=top)         # south spur -> south island
# the sky shrine on the summit (posts and a roof over c3), watch towers, rocks and pines
for dx, dz in ((-8, -9), (8, -9), (-8, 9), (8, 9)):
    m.solid("belfry_post", C + dx, C + dz, 1.8, 1.8, 8.0, sym=False)
roof = float(m.hd(C, C)) + 8.0
m.box_prop("belfry", C - 10, roof, C - 11, C + 10, roof + 3.0, C + 11, sym=False)
m.solid("tower", 262.0, 130.0, 6.0, 6.0, 8.0)
m.solid("tower", 262.0, 668.0, 6.0, 6.0, 8.0)
m.solid("tower", 140.0, 300.0, 6.0, 6.0, 7.0)
for (x, z, w, d, h) in ((230, 380, 3.5, 3, 2.2), (250, 430, 3, 3.5, 2.0), (390, 140, 3.5, 3.5, 2.2), (360, 420, 3, 3, 1.8),
                        (300, 300, 4, 3.5, 2.6), (150, 160, 4, 4, 2.8), (330, 760, 3.5, 3.5, 2.4), (180, 600, 4, 3.5, 2.4)):
    m.rock(x, z, w, d, h)
m.scatter("tree", 26, 1.0, 8.0, seed=17, accept=lambda x, z, g: g > TOP - 0.5 and g < TOP + 1.5 and x < 300, spacing=9.0,
          keep=[(78, C, 60), (150, 330, 10), (244, 146, 14), (244, 654, 14)])
m.scatter("tree", 18, 1.0, 9.0, seed=8, accept=lambda x, z, g: g < FLOOR + 3 and x < 380, spacing=12.0,
          keep=[(C + 6, C - 110, 20), (300, 470, 20)])

# ---- crystals
m.crystal("c1", 150.0, 332.0, 900, pair="c2")
m.crystal("c3", C, C, 600)
m.crystal("c4", 244.0, 654.0, 600, pair="c5")
m.crystal("c6", 244.0, 146.0, 600, pair="c7")
m.done()
