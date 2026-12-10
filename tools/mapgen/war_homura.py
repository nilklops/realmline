#!/usr/bin/env python3
"""50v50 battlefield 焔の大釜 (homura_50), an original layout (M8: a volcanic caldera).

Run from the repo root:  python3 -I tools/mapgen/war_homura.py

Drawn as a 800 m square (M8), built at 520 m (M13), rotate180 (team A west, B east). The middle of the map is a
great caldera: a ring ridge (crest +34 m, 30 m wide, a road along its top)
whose outer flanks step down in three terraces (+26, +18 m) to the ash
plain (+10 m), and whose inner wall drops 26 m to the caldera floor (+8 m)
round a milky crater lake with the cinder cone island (+20 m, crystal c3 in
its crater) joined to the shore by two causeways. Team A's half:
  - the basalt tableland (+18 m) with the keep (+26 m) and crystal c1;
  - the west gate: a wide breach through the ring straight toward A's keep,
    a ramp down to the caldera floor;
  - two stair passes over the ring (north-west and south-west): stairs up
    the terraces to the crest, then a ramp down the inner wall along it;
  - the crest station on the ring's north side (crystal c6; B's copy c7 in
    the south) with its watch tower;
  - a cinder cone in the south-west of the plain (crystal c4; B's copy c5
    in the north-east), and lava ridges (black, cliffed) as cover on the
    flank roads.
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, minus, path, union, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 800.0       # the design size: coordinates below are in M8's 800 m metres
SIZE = 520.0    # M13: the map is built at 520 m (warlib design scale: the layout shrinks, heights stay)
C = S / 2
m = WarMap("homura_50", "焔の大釜", "war_50", SIZE, design=S, description="大火口の環状稜線、三段の段丘、火口湖の噴石丘。西と東の門と稜線越えの階段",
           look={"theme": "volcanic", "bands": {"bank": [5.6, 7.5], "low": [7.5, 12.0], "mid": [16.0, 24.0], "high": [28.0, 36.0]},
                 "palette": {"low": "#7b7a52", "mid": "#8e6e4c", "high": "#6a5d52", "bed": "#6e665a", "bank": "#9a8a6a",
                             "rock": "#5a514b", "rockDark": "#35302d", "water": "#5fb3ad", "fog": "#d9c9b8", "sky": "#cdb9a5",
                             "sun": "#ffe2c0"}})
m.clear_stairs = True   # no buildings on stairs and narrow ramps (M8)

PLAIN, TABLE, KEEP, CREST, FLOOR, BED, CONE = 10.0, 18.0, 26.0, 34.0, 8.0, 5.0, 20.0
R_IN, R_CREST = 165.0, 195.0     # the inner wall's foot... crest outer edge


def pol(r, a_deg):
    a = math.radians(a_deg)
    return (C + r * math.cos(a), C + r * math.sin(a))


m.fill(lambda X, Z: np.full(X.shape, PLAIN))
m.noise(1.3, 28.0, 0.5)
m.noise(0.5, 9.0, 2.2)

# ---- the ring: three outer terraces and the crest (centred: applied once)
m.rise(wobble(circle(C, C, R_CREST + 62), 4.0, 16, 0.3), TABLE, 2.6, sym=False)
m.rise(wobble(circle(C, C, R_CREST + 30), 3.0, 14, 1.1), KEEP, 2.6, sym=False)
m.rise(wobble(circle(C, C, R_CREST), 2.5, 12, 2.0), CREST, 2.8, sym=False)
# the caldera: the inner wall and the floor
m.sink(wobble(circle(C, C, R_IN), 2.5, 11, 0.9), FLOOR, 3.0, sym=False)
m.hill(C - 120, C - 40, 2.0, 14)

# ---- team A's tableland and keep
m.base(88.0, C)
m.rise(wobble(box(40, C, 110, 200, r=30), 3.0, 13, 0.6), TABLE, 2.8)
keep = box(88, C, 36, 52, r=9)
m.rise(wobble(keep, 1.2, 8, 0.2), KEEP, 3.0)
m.level(keep, KEEP, 0.0)
m.ramp([(124, C), (144, C)], 16, [KEEP, TABLE + 0.2], stairs=True, pave="flags", ext=2)
m.ramp([(60, 343), (84, 334), (112, 330)], 9, [KEEP, KEEP - 3, TABLE + 0.2], pave="lane", ext=2)
m.ramp([(60, 457), (84, 466), (112, 470)], 9, [KEEP, KEEP - 3, TABLE + 0.2], pave="lane", ext=2)
m.pave(box(88, C, 30, 46, r=7), "flags")
# tableland -> plain: ramps north, middle and south
m.ramp([(148, 232), (196, 214)], 12, [TABLE, PLAIN + 0.2], pave="lane", ext=2)
m.ramp([(148, 568), (196, 586)], 12, [TABLE, PLAIN + 0.2], pave="lane", ext=2)

# ---- the west gate: a breach through the ring toward A's keep (a wide ramp down to the floor)
gx0, gx1 = 196.0, C - R_IN + 22
m.sink(wobble(box((gx0 + gx1) / 2, C, (gx1 - gx0) / 2, 17), 1.0, 8, 1.7), FLOOR, 3.0)
m.ramp([(gx0, C), (gx1 - 2, C)], 34, [TABLE, FLOOR + 0.2], pave="lane", ext=2)

# ---- the stair passes over the ring (north-west, south-west): stairs up the terraces to the crest
for sgn in (-1, 1):
    a = 180 - sgn * 42      # 222 (north-west) / 138 (south-west)... measured with z down
    ox, oz = pol(R_CREST + 78, a)
    tx, tz = pol(R_CREST - 4, a)
    m.ramp([(ox, oz), (tx, tz)], 14, [PLAIN, CREST], stairs=True, pave="flags", ext=2)
    # down the inner wall: a ramp along it (tangential), then onto the floor
    pts, hs = [], []
    for k, da in enumerate((0, 9, 18, 26)):
        pts.append(pol(R_IN + 7 - 2 * k, a + sgn * da))
        hs.append(CREST - (CREST - FLOOR - 0.2) * k / 3)
    m.ramp(pts, 10, hs, pave="lane", ext=2)

# ---- the crest station on the north (c6): a platform on the ring, its tower; ramps from the north road
CST = pol(R_CREST - 16, 250)
m.level(wobble(circle(*CST, 14), 0.8, 5, 0.4), CREST, 0.0)
ox, oz = pol(R_CREST + 74, 262)
m.ramp([(ox, oz), pol(R_CREST - 2, 256)], 10, [PLAIN, CREST], pave="lane", ext=2)

# ---- the cinder cone on the plain (c4, south-west; B's copy north-east)
CONE4 = (214.0, 664.0)
m.rise(wobble(circle(*CONE4, 34), 2.0, 9, 0.8), PLAIN + 7.0, 1.6)
m.rise(wobble(circle(*CONE4, 18), 1.2, 6, 1.6), PLAIN + 13.0, 2.6)
m.sink(circle(*CONE4, 9), PLAIN + 10.5, 1.2)
m.ramp([(CONE4[0] - 52, CONE4[1] - 14), (CONE4[0] - 30, CONE4[1] - 8)], 9, [PLAIN, PLAIN + 7.0], pave="lane", ext=1)
# M13: the stair starts on the terrace (r 32 of 34), not on its outer slope: at 520 m the slope is a cliff and the
# stair's foot a pier with no way on
m.ramp([(CONE4[0] + 2, CONE4[1] - 32), (CONE4[0] + 2, CONE4[1] - 16)], 8, [PLAIN + 7.0, PLAIN + 13.0], stairs=True, pave="flags", ext=1)
m.ramp([(CONE4[0] + 2, CONE4[1] - 16), (CONE4[0] + 2, CONE4[1] - 6)], 8, [PLAIN + 13.0, PLAIN + 10.6], pave="flags")
m.ramp([(CONE4[0] + 48, CONE4[1] + 6), (CONE4[0] + 28, CONE4[1] + 4)], 9, [PLAIN, PLAIN + 7.0], pave="lane", ext=1)

# ---- lava ridges on the flank roads (black, cliffed: cover)
for (pts, hw, h, sd) in (([(170, 110), (250, 140), (300, 120)], 6.0, 5.0, 0.3), ([(110, 700), (170, 740)], 5.0, 4.0, 1.2),
                         ([(290, 690), (350, 740)], 5.5, 4.5, 2.1), ([(230, 60), (300, 50)], 5.0, 4.0, 2.9)):
    m.rise(wobble(path(pts, hw), 1.5, 7, sd), PLAIN + h, 2.8)
m.rim(20, 22, 11, noise_amp=3.5)
m.closing(3.5)

# ---- the crater lake (wadeable shores), the cone island and its causeways
m.pool(wobble(circle(C, C, 92), 3.0, 12, 0.4), BED, 12.0, sym=False)
m.ramp([(C - 112, C - 22), (C - 40, C - 8)], 12, [FLOOR, FLOOR], pave="lane")          # the west causeway (rotated: east)
m.rise(wobble(circle(C, C, 30), 1.2, 6, 0.7), CONE, 2.4, sym=False)
m.sink(circle(C, C, 15), CONE - 3.0, 1.2, sym=False)
m.ramp([(C - 40, C - 8), (C - 12, C - 2)], 9, [FLOOR, CONE], stairs=True, pave="flags", ext=0)
m.ramp([(C - 12, C - 2), (C - 4, C)], 9, [CONE, CONE - 2.8], pave="flags")
for pts in ([(144, C), (gx0, C)], [(112, 330), (148, 232)], [(112, 470), (148, 568)],
            [(196, 214), (pol(R_CREST + 78, 222))], [(196, 586), (pol(R_CREST + 78, 138))],
            [(196, 586), (CONE4[0] - 52, CONE4[1] - 14)], [(196, 214), pol(R_CREST + 74, 262)]):
    m.pave(path(pts, 2.6), "lane")
m.build()

# ---- props
for (x, z) in ((CST[0] + 8, CST[1] - 6),):   # M13: further out (the 7 m tower is real size; the offset shrinks)
    m.solid("tower", x, z, 7.0, 7.0, 10.0)
# the gate's ruined towers (flanking the breach on the crest)
for dz in (-24.0, 24.0):
    x, z = C - R_CREST + 12, C + dz
    m.solid("tower", x, z, 7.0, 7.0, 9.0)
# the cone's broken shrine posts round c3
for dx, dz in ((-8, -8), (8, -8), (-8, 8), (8, 8)):
    m.solid("pillar", C + dx, C + dz, 2.0, 2.0, 6.0, sym=False)
for (x, z, w, d, h) in ((170, 300, 4, 3.5, 2.6), (240, 470, 3.5, 4, 2.4), (210, 160, 4, 4, 2.8), (300, 610, 3.5, 3.5, 2.4),
                        (330, 420, 3, 3, 2.0), (350, 330, 3.5, 3, 2.2), (130, 620, 4, 3.5, 2.5), (60, 180, 3.5, 3.5, 2.2),
                        (380, 120, 4, 3.5, 2.4), (420, 690, 3.5, 4, 2.4)):
    m.rock(x, z, w, d, h)
m.scatter("tree", 18, 1.0, 7.0, seed=13, accept=lambda x, z, g: x < 150 and g > TABLE - 1 and abs(z - C) > 70, spacing=10.0,
          keep=[(88, C, 64), (150, 330, 10)])

# ---- crystals
m.crystal("c1", 150.0, 330.0, 900, pair="c2")
m.crystal("c3", C, C, 600)
m.crystal("c4", CONE4[0] + 2, CONE4[1], 600, pair="c5")
m.crystal("c6", CST[0], CST[1], 600, pair="c7")
m.done()
