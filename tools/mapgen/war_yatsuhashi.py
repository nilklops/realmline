#!/usr/bin/env python3
"""30v30 battlefield 八つ橋の大河口 (yatsuhashi_30), an original layout (M8: a great river delta).

Run from the repo root:  python3 -I tools/mapgen/war_yatsuhashi.py

Drawn as a 640 m square (M8), built at 440 m (M13), rotate180 (team A west, B east). Team A's half:
  - the home bluff (+24 m) with the keep (+29 m), a terrace (+14 m) below
    it along its whole length, then the delta (+5 m);
  - grand stairs bluff -> terrace in the middle, switchback ramps north and
    south; stairs terrace -> delta at three points, each at a bridge;
  - the delta: braided channels with steep banks (a 3.5 m drop to the
    water): the bluff stream at the terrace foot, the west arm that leaves
    the main river in the far north and meets the stream in the far south,
    and the main river down the middle, which opens into a shallow lagoon
    (wadeable, gentle shores) round the central rock;
  - eight bridges a side (八つ橋): three over the bluff stream, three over
    the west arm, one over the main river, and a high bridge from the sea
    stack (+21 m) on the lagoon shore to the central rock (+21 m, crystal
    c3, a ruined lighthouse); fords where the channels can be left on foot;
  - crystals: c1 on the bluff, c4 on the old mill island in the north
    (B's copy c5 in the south), c6 on the reed island in the south-centre
    (B's copy c7).
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 640.0       # the design size: coordinates below are in M8's 640 m metres
SIZE = 440.0    # M13: the map is built at 440 m (warlib design scale: the layout shrinks, heights stay)
m = WarMap("yatsuhashi_30", "八つ橋の大河口", "war_30", SIZE, design=S, description="崖上の陣から大河口へ。三本の流れに八つの橋、潟の中の灯台岩",
           look={"theme": "delta", "bands": {"bank": [2.2, 4.0], "low": [4.0, 6.5], "mid": [10.0, 16.0], "high": [19.0, 26.0]},
                 "palette": {"low": "#5d9350", "mid": "#7fa35a", "high": "#a9a874", "bed": "#7d7a5a", "bank": "#c2b07a",
                             "water": "#3f8fae", "rock": "#a8a08e", "rockDark": "#7a7262", "fog": "#d3e2e8", "sky": "#b2d4ec"}})
m.clear_stairs = True   # no buildings on stairs and narrow ramps (M8)

BLUFF, KEEP, TERR, ISLE, BED, STACK = 24.0, 29.0, 14.0, 5.0, 1.5, 21.0
C = S / 2

m.fill(lambda X, Z: np.full(X.shape, ISLE))
m.noise(0.5, 21.0, 0.9)
m.noise(0.25, 7.0, 2.1)

# ---- the bluff and the terrace (team A, west)
m.rise(wobble(box(0, C, 160, C + 40), 2.5, 13, 0.4), TERR, 3.0)        # the terrace: x < ~160
m.rise(wobble(box(0, C, 128, C + 40), 2.0, 12, 2.2), BLUFF, 3.2)       # the bluff: x < ~128
for (x, z, h, sg) in ((50, 80, 3.0, 14), (95, 170, 2.0, 10), (40, 560, 3.5, 15), (95, 470, 2.0, 10)):
    m.hill(x, z, h, sg)
m.base(60.0, C)
keep = box(60, C, 30, 44, r=8)
m.rise(wobble(keep, 1.0, 7, 0.3), KEEP, 3.0)
m.level(keep, KEEP, 0.0)
m.ramp([(90, C), (104, C)], 14, [KEEP, BLUFF + 0.2], stairs=True, pave="flags", ext=2)
m.ramp([(40, 272), (62, 266), (84, 262)], 8, [KEEP, KEEP - 2, BLUFF + 0.2], pave="lane", ext=2)
m.ramp([(40, 368), (62, 374), (84, 378)], 8, [KEEP, KEEP - 2, BLUFF + 0.2], pave="lane", ext=2)
m.pave(box(60, C, 25, 39, r=6), "flags")
# M13: at 440 m the north lane ramp leaves a pit two vertices wide against the keep's corner (a trap); fill such slots
# beside both lane ramps level with their lower side (warlib.fill_slots, M12)
m.fill_slots(box(62, 268, 28, 12), reach=2)
m.fill_slots(box(62, 372, 28, 12), reach=2)
# bluff -> terrace: the grand stair (middle), switchbacks (north, south)
m.ramp([(116, C), (144, C)], 18, [BLUFF, TERR + 0.1], stairs=True, pave="flags", ext=2)
m.ramp([(144, C), (150, C)], 18, [TERR + 0.1, TERR + 0.1], pave="flags")
m.ramp([(122, 236), (126, 196), (140, 194), (144, 226)], 8, [BLUFF, 19.0, 19.0, TERR + 0.2], pave="lane", ext=2)
m.ramp([(122, 404), (126, 444), (140, 446), (144, 414)], 8, [BLUFF, 19.0, 19.0, TERR + 0.2], pave="lane", ext=2)
# terrace -> delta: stairs at the three stream bridges
for z in (110.0, 530.0):
    m.ramp([(144, z), (167, z)], 10, [TERR, ISLE + 0.1], stairs=True, pave="flags", ext=0)
m.ramp([(150, C), (167, C)], 14, [TERR + 0.1, ISLE + 0.1], stairs=True, pave="flags", ext=0)
m.pave(box(108, C, 14, 10), "flags")

# ---- the islands' relief: the mill knoll (north, c4) and the reed island's mound (south-centre, c6)
MILL = (232.0, 120.0)
m.rise(wobble(ellipse(*MILL, 20, 16, 20), 1.0, 6, 0.6), ISLE + 5.0, 2.5)
m.ramp([(MILL[0] - 4, MILL[1] + 30), (MILL[0] - 4, MILL[1] + 14)], 7, [ISLE, ISLE + 5.0], stairs=True, pave="flags", ext=1)
m.ramp([(MILL[0] + 26, MILL[1] - 8), (MILL[0] + 16, MILL[1] - 6)], 7, [ISLE, ISLE + 5.0], pave="lane", ext=1)
REED = (268.0, 520.0)
m.rise(wobble(ellipse(*REED, 18, 22, -15), 1.0, 6, 1.4), ISLE + 3.0, 2.4)
m.ramp([(REED[0] - 28, REED[1] - 6), (REED[0] - 16, REED[1] - 6)], 8, [ISLE, ISLE + 3.0], pave="lane", ext=1)
m.ramp([(REED[0] + 26, REED[1] + 8), (REED[0] + 15, REED[1] + 6)], 8, [ISLE, ISLE + 3.0], pave="lane", ext=1)
# the sea stack on the lagoon shore (+21 m) and its stair; the central rock (+21 m)
STK = (254.0, 312.0)
m.rise(wobble(ellipse(*STK, 12, 15), 0.8, 5, 0.2), STACK, 3.0)
m.ramp([(STK[0] - 14, 368), (STK[0] - 3, 324)], 11, [ISLE, STACK], stairs=True, pave="flags", ext=1)   # straight (a bend trapped bots)
m.rise(wobble(circle(C, C, 22), 0.8, 5, 0.9), STACK, 3.0, sym=False)
m.level(circle(C, C, 19), STACK, 0.0, sym=False)

m.rim(18, 18, 10, noise_amp=3.0)

# ---- the waters (cut last). The lagoon: gentle shores, wadeable
m.pool(wobble(ellipse(C, C, 44, 92), 2.0, 9, 0.5), BED, 9.0, sym=False)
# restore the rock inside the lagoon
m.rise(wobble(circle(C, C, 22), 0.8, 5, 0.9), STACK, 3.0, sym=False)
m.level(circle(C, C, 19), STACK, 0.0, sym=False)
# a stair down from the rock to the lagoon (north and, by the rotation, south)
m.ramp([(C, 296), (C, 250)], 8, [STACK, BED + 0.4], stairs=True, pave="flags", ext=1)
# the channels: steep banks (the water within hw, the bank top at hw + 1.2)
stream = [(181.0 + 3.0 * np.sin(z / 31.0), z) for z in np.linspace(-10, 650, 40)]
arm = [(320, -10), (306, 50), (280, 118), (244, 196), (216, 276), (213, 360), (204, 440), (188, 520), (177, 600), (174, 650)]
stem = [(C, -10), (C, 236)]
m.river([(float(x), float(z)) for x, z in stream], BED, 6.0, 7.2)
m.river([(float(x), float(z)) for x, z in arm], BED, 6.5, 7.7)
m.river(stem, BED, 7.0, 8.2)


def ford(x, z, ang_deg, half=14.0, w=9.0):
    """a ford across a channel at (x, z): ramps down both banks and a flat bed between"""
    import math
    ux, uz = math.cos(math.radians(ang_deg)), math.sin(math.radians(ang_deg))
    a = (x - ux * half, z - uz * half)
    b = (x - ux * 5, z - uz * 5)
    c = (x + ux * 5, z + uz * 5)
    d = (x + ux * half, z + uz * half)
    m.ramp([a, b], w, [ISLE, BED + 0.05], pave="lane")
    m.ramp([b, c], w, [BED + 0.05, BED + 0.05])
    m.ramp([c, d], w, [BED + 0.05, ISLE], pave="lane")


ford(float(181 + 3 * np.sin(215 / 31.0)), 215.0, 0)
ford(float(181 + 3 * np.sin(425 / 31.0)), 425.0, 0)
ford(261.0, 160.0, 0)
ford(210.0, 400.0, 5)
ford(C, 200.0, 0)
def arm_x(z):
    pts = arm
    for (x0, z0), (x1, z1) in zip(pts[:-1], pts[1:]):
        if z0 <= z <= z1:
            return x0 + (x1 - x0) * (z - z0) / (z1 - z0)
    return pts[-1][0]


# level landings at the low bridges' ends (the ground's noise left a 0.4 m step at some)
ends = []
for z in (110.0, C, 530.0):
    xs = float(181 + 3 * np.sin(z / 31.0))
    ends += [(xs - 10, z), ((xs + 10) if z < 500 else 201.0, z)]
for z in (84.0, 300.0, 478.0):
    xa = arm_x(z)
    ends += [((xa - 13) if z < 400 else 167.0, z), (xa + 13, z)]
ends += [(C - 13, 150.0), (C + 13, 150.0)]
for (x, z) in ends:
    m.level(box(x, z, 2.5, 4.5), ISLE, 0.0)
for pts in ([(104, C), (118, C)], [(84, 262), (122, 236)], [(84, 378), (122, 404)],
            [(163, 110), (MILL[0] - 4, MILL[1] + 30)], [(MILL[0] + 26, MILL[1] - 8), (306, 120)],
            [(164, C), (205, C), (STK[0] - 14, 368)], [(163, 530), (REED[0] - 28, REED[1] - 6)],
            [(REED[0] + 26, REED[1] + 8), (C, 560)]):
    m.pave(path(pts, 2.2), "lane")
m.build()

# ---- props: the eight bridges of team A (their rotations are B's)
for z in (110.0, C, 530.0):
    xs = float(181 + 3 * np.sin(z / 31.0))
    xe = xs + 9 if z < 500 else 200.0                    # the south one spans the stream and the west arm
    m.bridge(xs - 9, z - 2.8, xe, z + 2.8, top=ISLE + 0.12)  # 1-3: over the bluff stream


for z in (84.0, 300.0, 478.0):
    xa = arm_x(z)
    x0 = xa - 12 if z < 400 else 168.0                   # the south one also spans the bluff stream
    m.bridge(x0, z - 2.8, xa + 12, z + 2.8, top=ISLE + 0.12)  # 4-6: over the west arm
m.bridge(C - 12, 150.0 - 2.8, C + 12, 150.0 + 2.8)      # 7: over the main river (north; B's in the south)
m.bridge(STK[0] + 9, STK[1] - 3.0, C - 18, STK[1] + 3.0, top=STACK + 0.12)   # 8: the high bridge, stack -> rock
# the lighthouse ruin on the rock (posts round c3), the mill, the stack's watch post
for dx, dz in ((-7, -7), (7, -7), (-7, 7), (7, 7)):
    m.solid("belfry_post", C + dx, C + dz, 1.8, 1.8, 9.0, sym=False)
top = float(m.hd(C, C)) + 9.0
m.box_prop("belfry", C - 9, top, C - 9, C + 9, top + 3.0, C + 9, sym=False)
m.solid("windmill", MILL[0] + 8, MILL[1] - 6, 6.0, 6.0, 9.0)
m.solid("tower", STK[0] - 4, STK[1] - 8, 4.0, 4.0, 5.0)
m.solid("tower", 112.0, 300.0, 6.0, 6.0, 7.0)
for (x, z, w, d, h) in ((200, 60, 3, 3, 1.8), (240, 240, 3.5, 3, 2.0), (190, 360, 3, 3.5, 1.8), (240, 420, 3, 3, 2.0),
                        (300, 600, 3.5, 3, 2.0), (285, 200, 3, 3, 1.6), (70, 150, 3.5, 3, 2.0), (90, 520, 3, 3.5, 2.0)):
    m.rock(x, z, w, d, h)
m.scatter("tree", 18, 1.0, 7.0, seed=11, accept=lambda x, z, g: x < 115 and g > BLUFF - 1 and abs(z - C) > 70, spacing=9.0,
          keep=[(60, C, 50), (112, 268, 10)])
m.scatter("birch", 24, 1.0, 7.5, seed=5, accept=lambda x, z, g: 180 < x < 300 and ISLE - 0.5 < g < ISLE + 1.2, spacing=8.0,
          keep=[(MILL[0], MILL[1], 30), (REED[0], REED[1], 32), (STK[0], STK[1], 30), (C, C, 110)])

# ---- crystals
m.crystal("c1", 112.0, 268.0, 560, pair="c2")
m.crystal("c3", C, C, 376)
m.crystal("c4", MILL[0], MILL[1] + 2, 376, pair="c5")
m.crystal("c6", REED[0], REED[1], 376, pair="c7")
m.done()
