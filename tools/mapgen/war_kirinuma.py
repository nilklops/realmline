#!/usr/bin/env python3
"""5v5 battlefield 霧の渡し沼 (kirinuma_5) for 霧沼の渡し, an original layout.

Run from the repo root:  python3 -I tools/mapgen/war_kirinuma.py

250 m square, rotate180 (team A west, B east). A misty marsh between two
high bluffs:
  - team A's bluff (+15 m, cliff faces 9 m over the marsh) with a grand stair
    east and switchback paths off its north and south corners;
  - the marsh floor (+5.8 m, wet hummocks, mire pools) cut by a mire channel
    on each side (bed +3 m, steep 3 m banks) that crosses it from edge to
    edge: a plank boardwalk in the north, the ferry landing (a ford) in
    the middle, a second boardwalk in the south;
  - a reed island (+9 m) in the centre with crystal c3 and the ruined ferry
    tower; crystal c1 below the bluff by the first mire pool;
  - drowned rock stacks and dead trees in the mist.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 250.0
m = WarMap("kirinuma_5", "霧の渡し沼", "war_5", S, "崖上の陣から霧の沼へ。渡し場と板橋、中洲の古塔",
           look={"theme": "marsh", "bands": {"bank": [3.4, 5.0], "low": [5.0, 6.6], "mid": [8.0, 12.0], "high": [13.5, 19]},
                 "palette": {"low": "#5d7f4a", "mid": "#7d8f55", "high": "#a89c78", "bed": "#5a5b48", "bank": "#7b7a58",
                             "water": "#4f7f86", "fog": "#cfd8dc", "sky": "#c3cfd6"},
                 "fogScale": 0.55})

MARSH, BED, BLUFF = 5.8, 3.0, 17.5


def chan_x(z):
    return 92.0 + 6.0 * np.sin(2 * np.pi * (z + 15.0) / 170.0)


m.fill(lambda X, Z: np.full(X.shape, MARSH))
m.noise(0.45, 7.0, 0.3)
m.noise(0.3, 3.1, 2.2)

# ---- the bluff and its ways down
m.base(28.0, 125.0)
bluff = box(22, 125, 34, 78, r=14)
m.rise(wobble(bluff, 2.0, 7, 0.8), BLUFF, 3.2)
m.level(box(22, 125, 30, 72, r=12), BLUFF, 4.0)
m.ramp([(54, 125), (75, 125)], 11, [BLUFF, MARSH + 0.2], stairs=True, pave="flags", ext=2)            # grand stair
m.ramp([(30, 50), (46, 38), (64, 44), (72, 58)], 6, [BLUFF, BLUFF - 4.5, MARSH + 2.0, MARSH + 0.1], ext=1.5, pave="lane")   # north switchback
m.ramp([(34, 200), (52, 214), (70, 208)], 6, [BLUFF, BLUFF - 5.0, MARSH + 0.1], ext=1.5, pave="lane")                   # south path
m.pave(box(26, 125, 14, 16, r=4), "flags")

# ---- marsh: hummocks and mire pools
for (x, z, h, sg) in ((70, 85, 1.4, 5), (78, 165, 1.6, 6), (110, 40, 1.8, 6), (120, 210, 1.2, 5), (104, 92, 1.3, 4)):
    m.hill(x, z, h, sg)
m.pool(wobble(ellipse(64, 100, 7, 5, 30), 1.0, 4, 0.4), BED, 4.0)
m.pool(wobble(ellipse(108, 175, 8, 5, -20), 1.0, 4, 1.4), BED, 4.0)
m.pool(wobble(ellipse(80, 225, 6, 4, 10), 0.8, 4, 2.4), BED, 4.0)

# ---- the reed island (centre) and its ruined ferry tower
isle = wobble(ellipse(125, 125, 17, 13, 35), 1.5, 5, 0.2)
m.rise(isle, MARSH + 3.2, 1.6, sym=False, dome=0.4, dome_r=6)
m.ramp([(103, 112), (113, 119)], 6, [MARSH, MARSH + 3.2], stairs=True, pave="flags", ext=1)
m.ramp([(118, 146), (124, 137)], 5, [MARSH, MARSH + 3.2], ext=1)

m.closing(2.5)

# ---- the mire channels (full length), the ferry landing and the boardwalk heads
zs = np.linspace(-10, S + 10, 50)
m.river([(float(chan_x(z)), float(z)) for z in zs], BED, 5.0, 7.5)
xf = float(chan_x(150.0))
m.ramp([(xf - 17, 150), (xf - 4.5, 150)], 9, [MARSH, BED + 0.05], pave="lane")
m.ramp([(xf + 17, 150), (xf + 4.5, 150)], 9, [MARSH, BED + 0.05], pave="lane")
m.ramp([(xf - 4.5, 150), (xf + 4.5, 150)], 9, [BED + 0.05, BED + 0.05])
for zb in (52.0, 205.0):
    xb = float(chan_x(zb))
    m.level(box(xb - 11, zb, 4, 4), MARSH + 0.4, 2.0)
    m.level(box(xb + 11, zb, 4, 4), MARSH + 0.4, 2.0)
m.rim(12, 9, 4, noise_amp=2.5)
m.build()

# ---- props
for zb in (52.0, 205.0):
    xb = float(chan_x(zb))
    m.bridge(xb - 10.5, zb - 2.0, xb + 10.5, zb + 2.0)
# the ferry landing's mooring posts (wall stubs) and the ruined ferry tower on the island
m.solid("pillar", xf - 6.5, 145.5, 0.6, 0.6, 1.6)
m.solid("pillar", xf - 6.5, 154.5, 0.6, 0.6, 1.6)
m.solid("tower", 132.0, 116.0, 5.0, 5.0, 7.0)
# drowned rock stacks and boulders
for (x, z, w, d, h) in ((60, 70, 3.5, 3, 5.5), (72, 130, 3, 3.5, 2.2), (68, 182, 3, 3, 4.5), (110, 66, 3, 3, 2.4),
                        (100, 228, 3.5, 3, 5.0), (113, 150, 2.5, 2.5, 1.8)):
    m.rock(x, z, w, d, h)
# dead and living trees on the hummocks and the bluff
for (x, z) in ((70, 88), (77, 163), (109, 42), (12, 70), (18, 186), (42, 90), (118, 208), (40, 160), (126, 102), (139, 132)):
    m.solid("tree", x, z, 0.9, 0.9, 7.0)

m.crystal("c1", 63.0, 115.0, 120, pair="c2")
m.crystal("c3", 125.0, 125.0, 94)
m.done()
