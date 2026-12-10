#!/usr/bin/env python3
"""5v5 battlefield 赤崖の切り通し (akatsuchi_5) for 赤土の峠, an original layout.

Run from the repo root:  python3 -I tools/mapgen/war_akatsuchi.py

250 m square, rotate180 (team A west, B east). A red ridge runs north to
south through the middle, 17 m over the plains:
  - the cut (切り通し): a 16 m wide pass through the ridge, red cliffs on
    both sides, widening to the pass yard in the centre (crystal c3);
  - overlook ledges carved into the cut's walls (+17 m: team A's on the
    north wall, reached by a stair from the west plain), joined across
    the pass yard by a high bridge;
  - mountain roads: switchbacks up both flanks to a saddle (+19 m) in the
    north (and, rotated, the south), the long way round;
  - team A's base on the west plain (+8 m) with gullies and red rock
    outcrops; crystal c1 below a bluff.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 250.0
m = WarMap("akatsuchi_5", "赤崖の切り通し", "war_5", S, "赤い尾根を貫く切り通しと高橋、北と南の峠道",
           look={"theme": "redrock", "bands": {"bank": [3.0, 5.0], "low": [5.0, 7.0], "mid": [9.5, 14.0], "high": [17.0, 23.0]},
                 "palette": {"low": "#7d8a48", "mid": "#a29350", "high": "#c08a5a", "bed": "#7a5040", "bank": "#9c6a4c",
                             "rock": "#b0583a", "rockDark": "#7e3a26", "fog": "#e6d3c2", "sky": "#d8c2ad", "sun": "#fff0d0"}})

LOW, RIDGE, CUT, LEDGE, SADDLE = 8.0, 25.0, 10.0, 17.0, 19.0

m.fill(lambda X, Z: np.full(X.shape, LOW))
m.noise(0.8, 15.0, 0.2)
m.noise(0.4, 6.0, 1.9)
for (x, z, h, sg) in ((40, 50, 3.0, 10), (55, 205, 3.5, 11), (90, 165, 2.0, 7)):
    m.hill(x, z, h, sg)

# ---- the ridge (its own rotation)
ridge = wobble(lambda X, Z: np.abs(X - 125.0) - 22.0, 3.0, 9, 0.6)
m.rise(ridge, RIDGE, 1.6, sym=False, dome=2.0, dome_r=10)

# ---- the saddle and its mountain road (north; rotated to the south)
m.level(box(125, 40, 26, 9, r=4), SADDLE, 3.0)
m.ramp([(58, 62), (84, 58), (92, 44), (106, 40)], 7, [LOW, LOW + 4.0, LOW + 8.0, SADDLE], ext=1.5, pave="lane")
m.ramp([(144, 40), (158, 44), (166, 58), (192, 62)], 7, [SADDLE, LOW + 8.0, LOW + 4.0, LOW], ext=1.5, pave="lane")

# ---- the cut and the pass yard
m.sink(wobble(path([(70, 125), (180, 125)], 8.0), 1.0, 5, 1.1), CUT, 3.2, sym=False)
m.sink(wobble(circle(125, 125, 17.0), 1.2, 5, 2.2), CUT, 3.2, sym=False)
m.ramp([(78, 125), (100, 125)], 16, [LOW, CUT], ext=3, pave="lane")
m.pave(circle(125, 125, 12), "lane", sym=False)

# ---- team A's overlook ledge on the north wall and its stair
m.level(box(110, 111, 14, 3.5), LEDGE, 0.0)
m.ramp([(77, 99), (97, 109.5)], 4.5, [LOW, LEDGE], stairs=True, pave="flags", ext=1.5)
m.pave(box(110, 111, 14, 3.5), "flags")

# ---- outcrops on the plain
m.rise(wobble(ellipse(58, 100, 10, 6, 70), 1.2, 4, 0.8), LOW + 5.0, 2.6)
m.ramp([(48, 108), (54, 110)], 4, [LOW, LOW + 5.0], ext=1)
m.rise(wobble(ellipse(70, 180, 7, 5, -30), 1.0, 4, 1.8), LOW + 4.0, 2.6)

m.closing(2.0)
m.rim(11, 10, 4, noise_amp=3.0)
m.build()

# ---- props
m.base(30.0, 125.0)
m.bridge(121.5, 107.0, 128.5, 143.0, top=LEDGE + 0.12, sym=False)
for (x, z, w, d, h) in ((45, 82, 3, 3, 2.4), (95, 75, 3.5, 3, 2.6), (75, 140, 3, 3, 2.0), (35, 175, 3, 3.5, 2.2),
                        (108, 125, 2.5, 3, 1.8), (118, 30, 3, 3, 2.0)):
    m.rock(x, z, w, d, h)
keep = [(30, 125, 18), (62, 92, 7), (125, 125, 20), (90, 120, 14)]
m.scatter("tree", 10, 1.0, 6.5, 8, lambda x, z, g: g < LOW + 3 and x < 95, spacing=10.0, keep=keep)

m.crystal("c1", 66.0, 88.0, 120, pair="c2")
m.crystal("c3", 125.0, 125.0, 94)
m.done()
