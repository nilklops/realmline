#!/usr/bin/env python3
"""5v5 battlefield 星見の高台 (hoshimi_5) for 星見ヶ原, an original layout.

Run from the repo root:  python3 -I tools/mapgen/war_hoshimi.py

250 m square, rotate180 (team A west, B east). An open highland that rises
in three tiers to a star-viewing mesa:
  - team A's base in a low hollow (+6 m);
  - tier 1 (+10 m), tier 2 (+14 m) and the mesa (+18.5 m), each edge a 4 m
    cliff; ways up: two ramps from the hollow to tier 1, a grand stair from
    tier 1 to tier 2 on the centre line, two climbing paths from tier 2 to
    the mesa (north and south);
  - the mesa: an open plain with a ring of standing stones round crystal
    c3 (the star circle);
  - two star wells on tier 2 (one per side): round pits 10 m deep with a
    pool at the bottom and a cut stair out (a flank shortcut under cover);
  - crystal c1 on tier 1 by the grand stair; scattered boulders.
"""
import os
import sys
import math

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 250.0
m = WarMap("hoshimi_5", "星見の高台", "war_5", S, "三段の段丘をのぼる中原。頂の星の環、両翼に星の井戸",
           look={"theme": "twilight", "bands": {"bank": [3.0, 5.0], "low": [5.0, 7.0], "mid": [9.0, 13.0], "high": [15.5, 21.0]},
                 "palette": {"low": "#5f8a56", "mid": "#7f9c5c", "high": "#b3ad83", "fog": "#c4c0dc", "sky": "#aeb0da",
                             "sun": "#ffe9cf", "water": "#3f6fa6"}})

LOW, T1, T2, T3, WATER = 6.0, 10.0, 14.0, 18.5, 2.5
C = (125.0, 125.0)

m.fill(lambda X, Z: np.full(X.shape, LOW))
m.noise(0.6, 13.0, 0.9)
m.noise(0.3, 5.0, 2.1)
# the tiers (each its own rotation)
m.rise(wobble(ellipse(*C, 80, 106, 0), 3.0, 10, 0.5), T1, 2.6, sym=False)
m.rise(wobble(ellipse(*C, 58, 84, 0), 2.5, 8, 1.4), T2, 2.6, sym=False)
m.rise(wobble(ellipse(*C, 35, 50, 0), 2.0, 7, 2.6), T3, 2.6, sym=False, dome=0.8, dome_r=20)

# ---- the hollow and the ways up (team A)
m.base(26.0, 125.0)
m.level(circle(26, 125, 15), LOW, 6.0)
m.pave(circle(26, 125, 10), "flags")
m.ramp([(30, 78), (52, 84)], 7, [LOW, T1 + 0.1], ext=1.5, pave="lane")
m.ramp([(30, 172), (52, 166)], 7, [LOW, T1 + 0.1], ext=1.5, pave="lane")
m.ramp([(55, 125), (73, 125)], 12, [T1, T2 + 0.05], stairs=True, pave="flags", ext=2)   # grand stair
m.ramp([(72, 88), (82, 96), (94, 98)], 6, [T2, T2 + 2.2, T3], ext=1.5, pave="lane")        # north climb to the mesa
m.ramp([(72, 166), (82, 158), (94, 154)], 6, [T2, T2 + 2.2, T3], ext=1.5, pave="lane")     # south climb

# ---- outcrops and swells on the tiers
for (x, z, h, sg) in ((60, 40, 2.5, 8), (40, 210, 2.0, 7), (95, 205, 1.8, 7), (150, 30, 2.2, 8)):
    m.hill(x, z, h, sg)
m.rise(wobble(ellipse(78, 205, 8, 5, 20), 1.0, 4, 0.3), T2 + 3.0, 2.4)

m.closing(2.5)

# ---- the star wells (on tier 2, north-west; rotated to the south-east)
W = (98.0, 46.0)
m.sink(wobble(circle(*W, 10.0), 0.8, 4, 0.5), WATER + 1.0, 2.6)
m.pool(circle(*W, 4.0), WATER, 2.5)
m.ramp([(W[0] + 3, W[1] + 6), (W[0] + 14, W[1] + 18)], 4, [WATER + 1.0, T2], ext=0.5)
m.rim(11, 9, 4, noise_amp=2.5)
m.build()

# ---- the star circle: twelve standing stones round c3 (six and their rotations)
for k in range(6):
    a = math.radians(15 + 30 * k)
    x, z = C[0] + 15.0 * math.cos(a), C[1] + 15.0 * math.sin(a)
    m.rock(x, z, 1.6, 1.6, 4.2 + 0.8 * (k % 2))
# boulders
for (x, z, w, d, h) in ((62, 110, 3, 3, 2.0), (45, 55, 3.5, 3, 2.4), (88, 170, 3, 3.5, 2.2), (110, 78, 3, 3, 1.8),
                        (70, 228, 3, 3, 2.0)):
    m.rock(x, z, w, d, h)
keep = [(26, 125, 18), (125, 125, 22), (64, 118, 8), (98, 46, 16), (64, 125, 12)]
m.scatter("tree", 14, 1.0, 7.0, 5, lambda x, z, g: g > T1 - 0.6 and x < 105, spacing=9.0, keep=keep)

m.crystal("c1", 62.0, 140.0, 120, pair="c2")
m.crystal("c3", 125.0, 125.0, 94)
m.done()
