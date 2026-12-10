#!/usr/bin/env python3
"""5v5 battlefield 焼け石の大段 (yakeishi_5) for 焼け石の段丘, an original layout.

Run from the repo root:  python3 -I tools/mapgen/war_yakeishi.py

250 m square, rotate180 (team A west, B east). Sun-baked stone terraces
step down in rings to a dry lake bed in the middle (a sunken amphitheatre):
  - team A's base on the upper rim (+22 m);
  - four terrace rings (+18, +14, +10 m and the lake bed +6 m), each a 4 m
    stone wall; stairs between them alternate (centre, then the flanks,
    then the centre ...), so the way down zig-zags; the rings run all the
    way round, so the north and south ends are flank routes; the stairs are
    mirrored north/south as well (a team's two flanks are alike);
  - the dry lake: a shrunken pool and a stone dais island with crystal c3;
    the old lakeshore road rings the bed;
  - low broken walls on the terrace edges for cover and scorched boulders
    (焼け石); crystal c1 on the upper rim's first terrace.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 250.0
m = WarMap("yakeishi_5", "焼け石の大段", "war_5", S, "干上がった湖へ段々に下る石の円形段丘。ジグザグの石段",
           look={"theme": "terraces", "bands": {"bank": [4.6, 6.2], "low": [6.2, 8.0], "mid": [11.0, 15.0], "high": [17.5, 23.0]},
                 "palette": {"low": "#8e9a58", "mid": "#b2a664", "high": "#cdb886", "bed": "#8a7c5c", "bank": "#a8946a",
                             "rock": "#b9a07a", "rockDark": "#8c7356", "fog": "#efe4cf", "sky": "#e6dac2", "sun": "#fff3d6",
                             "water": "#5d93a8"}})

TOP, R3, R2, R1, BED, WATER = 22.0, 18.0, 14.0, 10.0, 6.0, 4.6
C = (125.0, 125.0)

m.fill(lambda X, Z: np.full(X.shape, TOP))
m.noise(0.5, 14.0, 0.4)
m.noise(0.25, 5.0, 2.7)
for (rx, rz, h, amp, sd) in ((74, 100, R3, 1.2, 0.3), (58, 84, R2, 1.0, 1.1), (42, 66, R1, 1.0, 2.0), (26, 46, BED, 0.8, 2.9)):
    m.sink(wobble(ellipse(*C, rx, rz, 0), amp, 6, sd), h, 3.2, sym=False)

# ---- the base on the upper rim
m.base(26.0, 125.0)
m.level(circle(26, 125, 15), TOP, 5.0)
m.pave(circle(26, 125, 10), "flags")
for (x, z, h, sg) in ((20, 40, 3.0, 9), (35, 215, 2.5, 8)):
    m.hill(x, z, h, sg)

# ---- the stairs (team A; rotated for B): zig-zag down
m.ramp([(42, 125), (57, 125)], 12, [TOP, R3 + 0.05], stairs=True, pave="flags", ext=2)          # rim -> ring 3 (centre)
m.ramp([(66, 78), (81, 78)], 6, [R3, R2 + 0.05], stairs=True, pave="flags", ext=2)               # ring 3 -> 2 (north)
m.ramp([(66, 172), (81, 172)], 6, [R3, R2 + 0.05], stairs=True, pave="flags", ext=2)             # ring 3 -> 2 (south)
m.ramp([(78, 125), (91, 125)], 8, [R2, R1 + 0.05], stairs=True, pave="flags", ext=2)             # ring 2 -> 1 (centre)
m.ramp([(94, 99), (108, 99)], 6, [R1, BED + 0.05], stairs=True, pave="flags", ext=2)             # ring 1 -> bed (north)
m.ramp([(94, 151), (108, 151)], 6, [R1, BED + 0.05], stairs=True, pave="flags", ext=2)           # ring 1 -> bed (south)
m.ramp([(125, 32), (125, 46)], 6, [R3, R2 + 0.05], stairs=True, pave="flags", ext=2)            # north tip ring 3 -> 2
m.ramp([(146, 60), (152, 73)], 5, [R2, R1 + 0.05], stairs=True, pave="flags", ext=2)            # ring 2 -> 1 (north-east)
m.ramp([(146, 190), (152, 177)], 5, [R2, R1 + 0.05], stairs=True, pave="flags", ext=2)          # ring 2 -> 1 (south-east)
# (every way down has its twin across the long axis too, as well as the rotated one: a team's north
#  and south flanks are alike, so the bots' choice of flank never favours one side)

# ---- the dry lake, the dais and the lakeshore road
m.pool(wobble(ellipse(*C, 13, 24, 0), 1.0, 4, 0.6), WATER, 3.0, sym=False)
m.rise(wobble(box(125, 125, 6.5, 6.5, r=1.5), 0.3, 3, 0.1), BED + 1.6, 2.8, sym=False)
m.ramp([(113, 125), (119.5, 125)], 4, [BED, BED + 1.6], stairs=True, ext=0.5)
m.pave(box(125, 125, 6, 6, r=1.5), "flags", sym=False)
m.pave(lambda X, Z: np.abs(np.hypot((X - 125) / 22.0, (Z - 125) / 40.0) - 1.0) * 22.0 - 1.6, "lane", sym=False)

m.closing(2.0)
m.rim(10, 7, 3.5, noise_amp=2.0)
m.build()

# ---- props: broken walls on terrace edges, scorched boulders
for (x0, z0, x1, z1, h) in ((60.0, 100.0, 61.0, 112.0, 1.1), (60.0, 138.0, 61.0, 150.0, 1.1),
                            (77.0, 98.0, 78.0, 110.0, 1.2), (93.0, 140.0, 94.0, 152.0, 1.1),
                            (100.0, 50.0, 112.0, 51.0, 1.2)):
    m.wall(x0, z0, x1, z1, h)
for (x, z, w, d, h) in ((40, 70, 3.5, 3, 2.6), (35, 180, 3, 3.5, 2.4), (72, 140, 3, 3, 2.0), (88, 60, 3.5, 3, 2.2),
                        (101, 165, 3, 3, 2.0), (110, 125, 2.5, 2.5, 1.6), (125, 20, 3, 3, 2.0), (60, 30, 3, 3, 2.4)):
    m.rock(x, z, w, d, h)
keep = [(26, 125, 18), (125, 125, 30), (66, 157, 6)]
m.scatter("tree", 8, 1.0, 6.0, 4, lambda x, z, g: g > TOP - 1.0, spacing=12.0, keep=keep)

m.crystal("c1", 66.0, 157.0, 120, pair="c2")
m.crystal("c3", 125.0, 125.0, 94)
m.done()
