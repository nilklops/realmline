#!/usr/bin/env python3
"""30v30 battlefield 千尋の迷い谷 (chihiro_30), an original layout (M8: a canyon maze).

Run from the repo root:  python3 -I tools/mapgen/war_chihiro.py

Drawn as a 640 m square (M8), built at 440 m (M13), rotate180 (team A west, B east). A red sandstone tableland
(+30 m) cut by a maze of canyons (floor +6 m, 24 m walls). Team A's half:
  - the home mesa with the keep (+34 m) and crystal c1;
  - the west fault: a canyon from the far north to the far south in front
    of the home mesa, entered by two long ramps cut into its wall;
  - the central gorge with its stream runs from the fault to the middle,
    where it opens into the round plaza of the stone arches (crystal c3 on
    the mound in the stream);
  - the north crossing canyon runs from the fault to B's side (B's copy is
    the south crossing), with a dead-end side canyon (the hidden pocket,
    crystal c4; B's copy c5) and a link canyon down to the gorge;
  - the canyon walls leave buttes: the central butte (+30 m, crystal c6 on
    top; B's copy c7) is reached by a switchback stair from the canyon and
    by high bridges: home mesa -> central butte over the fault, and central
    butte -> B's butte over the gorge; a lower tier (+18 m) of ledges with
    stairs between the floor and the tops.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, union, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 640.0       # the design size: coordinates below are in M8's 640 m metres
SIZE = 440.0    # M13: the map is built at 440 m (warlib design scale: the layout shrinks, heights stay)
C = S / 2
m = WarMap("chihiro_30", "千尋の迷い谷", "war_30", SIZE, design=S, description="赤い台地を刻む迷路の峡谷。谷底の道と、台地を結ぶ高橋",
           look={"theme": "redrock", "sky": {"zenith": "#46558f", "horizon": "#ffae78", "below": "#a06048", "sunAz": 175, "sunEl": 17, "sun": "#ffc488", "glow": "#ffb070", "clouds": 0.35, "cloudLit": "#ffc090", "cloudDark": "#7a5a70", "fog": "#e6b496", "shadowTint": "#6a5090", "light": 0.95}, "bands": {"bank": [3.5, 5.0], "low": [5.0, 9.0], "mid": [14.0, 20.0], "high": [26.0, 33.0]},
                 "palette": {"low": "#8b8f55", "mid": "#b08a58", "high": "#c99a62", "bed": "#7a5a40", "bank": "#a37752",
                             "rock": "#b8673e", "rockDark": "#7d3d24", "water": "#4d8c9c", "fog": "#ecd8c2", "sky": "#dcc6ae",
                             "sun": "#fff0d8"}})
m.clear_stairs = True   # no buildings on stairs and narrow ramps (M8)

MESA, KEEP, TIER, FLOOR, BED = 30.0, 34.0, 18.0, 6.0, 4.0

m.fill(lambda X, Z: np.full(X.shape, MESA))
m.noise(1.0, 24.0, 0.2)
m.noise(0.4, 8.0, 1.1)

# ---- the canyons (team A's; the rotation adds B's)
WALL = 3.2
fault = [(194, 20), (198, 120), (190, 220), (186, 320), (198, 430), (192, 540), (196, 640)]
gorge = [(186, 320), (236, 300), (276, 334), (C, C)]
north = [(198, 150), (252, 140), (300, 170), (350, 142), (410, 132), (444, 150)]
pocket = [(252, 140), (262, 92), (284, 60)]
link = [(276, 334), (292, 400), (262, 470), (244, 498)]
for pts, hw, seed in ((fault, 11.0, 0.3), (north, 10.0, 1.1), (pocket, 9.0, 2.3), (link, 9.0, 3.1)):
    m.sink(wobble(path(pts, hw), 2.2, 10, seed), FLOOR, WALL)
m.sink(wobble(path(gorge, 13.0), 2.0, 10, 0.7), FLOOR, WALL)
m.sink(wobble(circle(284, 60, 22), 1.5, 8, 0.9), FLOOR, WALL)              # the hidden pocket
m.sink(wobble(circle(C, C, 40), 2.0, 9, 1.7), FLOOR, WALL, sym=False)      # the plaza of the arches
m.sink(wobble(circle(198, 150, 18), 1.5, 8, 1.5), FLOOR, WALL)            # junctions
m.sink(wobble(circle(276, 334, 18), 1.5, 8, 2.5), FLOOR, WALL)

# ---- the lower tier (+18 m): ledges between the floor and the tops
for (cx, cz, rx, rz, ang, sd) in ((236, 250, 26, 18, 10, 0.4), (232, 400, 22, 26, -20, 1.2), (330, 230, 20, 14, 30, 2.2)):
    m.level(wobble(ellipse(cx, cz, rx, rz, ang), 1.5, 7, sd), TIER, 0.0)
m.ramp([(214, 266), (214, 236)], 10, [FLOOR + 0.1, TIER], stairs=True, pave="flags", ext=1)            # floor -> ledge (fault side)
# M13: the ledge stairs are 10 m (were 7-8): at 440 m the narrow ones crossing the ledges' cliff edges were too steep at
# their sides for the navmesh, and the bots could not reach the ledges. (This ledge stays cut off for the bots, as it
# was at 640 m: the foot of the stair above ends in a closed notch of the fault's wall.)
m.ramp([(252, 236), (258, 214), (270, 206)], 10, [TIER, TIER + 6, MESA], stairs=True, pave="flags", ext=1)  # ledge -> butte top
m.ramp([(212, 380), (212, 410)], 10, [FLOOR + 0.1, TIER], stairs=True, pave="flags", ext=1)
m.ramp([(239, 414), (260, 430)], 10, [TIER, MESA], stairs=True, pave="flags", ext=1)  # M13: longer (grade <= 0.72 at the built size)
m.ramp([(338, 219), (360, 200)], 9, [TIER, FLOOR + 0.1], stairs=True, pave="flags", ext=1)            # ledge over the north crossing (M13: longer, 9 wide)
m.ramp([(324, 234), (300, 250)], 9, [TIER, MESA], stairs=True, pave="flags", ext=1)  # M13: longer (grade <= 0.72 at the built size)

# ---- the home mesa: the keep and the ramps down into the fault
m.base(62.0, C)
keep = box(62, C, 32, 46, r=8)
m.rise(wobble(keep, 1.0, 7, 0.3), KEEP, 3.0)
m.level(keep, KEEP, 0.0)
m.ramp([(94, C), (110, C)], 16, [KEEP, MESA + 0.2], stairs=True, pave="flags", ext=2)
m.ramp([(40, 270), (60, 262), (84, 262)], 8, [KEEP, KEEP - 2, MESA + 0.2], pave="lane", ext=2)
m.ramp([(40, 370), (60, 378), (84, 378)], 8, [KEEP, KEEP - 2, MESA + 0.2], pave="lane", ext=2)
m.pave(box(62, C, 27, 41, r=6), "flags")
# long ramps cut down the fault's west wall (north and south)
m.ramp([(168, 168), (182, 100)], 10, [MESA, FLOOR + 0.1], pave="lane", ext=3)
m.ramp([(170, 466), (186, 532)], 10, [MESA, FLOOR + 0.1], pave="lane", ext=3)
# the fault's mouth onto the gorge: a wide stair from the mesa straight down (the middle gate)
m.ramp([(130, C), (182, C)], 18, [MESA, FLOOR + 0.1], stairs=True, pave="flags", ext=2)  # M13: longer (grade <= 0.72 at the built size)
m.pave(box(125, C, 14, 10), "flags")
# the north butte (B's copy in the south): a long ramp up from the crossing canyon
m.ramp([(396, 122), (344, 104)], 9, [FLOOR + 0.1, MESA], pave="lane", ext=2)
# the home mesa's relief: a dry wash and low knolls
m.sink(wobble(path([(30, 130), (90, 150), (150, 196)], 9.0), 1.5, 8, 0.6), MESA - 5.0, 0.7)
m.sink(wobble(path([(30, 520), (96, 492), (140, 470)], 8.0), 1.5, 8, 1.6), MESA - 4.0, 0.7)
for (x, z, h, sg) in ((70, 70, 4.0, 14), (120, 230, 2.5, 10), (60, 590, 4.5, 15), (125, 420, 3.0, 11)):
    m.hill(x, z, h, sg)
# level pads at the high bridges' ends (the mesa top is not quite flat)
for (x, z, hx, hz) in ((166.0, 213.0, 9.5, 6.0), (219.0, 213.0, 11.0, 6.0), (250.0, 276.0, 6.0, 8.0), (250.0, 348.0, 6.0, 8.0)):
    m.level(box(x, z, hx, hz), MESA, 0.0)
m.rim(18, 16, 10, noise_amp=3.0)
m.closing(2.5)

# ---- the stream down the gorge, round the mound in the plaza
m.river([(186, 330), (236, 306), (276, 342), (300, 336), (C - 18, C + 6)], BED, 4.5, 7.0)
m.river([(C - 18, C + 6), (C - 10, C + 22), (C, C + 26)], BED, 4.5, 7.0)
m.rise(wobble(circle(C, C, 9), 0.6, 4, 0.2), FLOOR + 2.0, 1.0, sym=False)       # the mound (c3)
m.ramp([(256, 304), (256, 336)], 9, [FLOOR, FLOOR], pave="lane")                # a dry crossing of the stream
for pts in ([(110, C), (140, C)], [(84, 262), (150, 200), (168, 168)], [(84, 378), (150, 440), (170, 466)],
            [(198, 150), (252, 140), (300, 170)], [(276, 334), (292, 400), (262, 470)]):
    m.pave(path(pts, 2.4), "lane")
m.build()

# ---- props
# high bridges: home mesa -> central butte (over the fault), central butte -> B's butte (over the gorge)
m.bridge(166.0, 210.0, 224.0, 216.0, top=MESA + 0.12)
m.bridge(247.0, 280.0, 253.0, 344.0, top=MESA + 0.12)   # M13: 2 m longer onto the pads (a body turning off its end met the railing)
# the stone arches round the plaza (two pillars and a lintel each; the rotation adds the other half)
for (x, z) in ((C - 30, C - 22), (C - 6, C - 38)):
    m.solid("pillar", x, z, 3.0, 3.0, 9.0)
for (x, z, w, d, h) in ((230, 160, 3.5, 3, 2.4), (270, 70, 3, 3, 2.0), (200, 600, 3.5, 3, 2.2), (300, 400, 3, 3.5, 2.0),
                        (212, 300, 3, 3, 1.8), (120, 120, 3.5, 3, 2.0), (110, 520, 3, 3.5, 2.0)):
    m.rock(x, z, w, d, h)
m.solid("tower", 112.0, 296.0, 6.0, 6.0, 7.0)
m.solid("tower", 300.0, 64.0, 5.0, 5.0, 6.0)
m.scatter("tree", 16, 1.0, 6.0, seed=3, accept=lambda x, z, g: x < 160 and g > MESA - 1 and abs(z - C) > 60, spacing=11.0,
          keep=[(62, C, 50), (112, 270, 10)])

# ---- crystals
m.crystal("c1", 112.0, 270.0, 560, pair="c2")
m.crystal("c3", C, C, 376)
m.crystal("c4", 282.0, 62.0, 376, pair="c5")
m.crystal("c6", 275.0, 203.0, 376, pair="c7")   # M13: on the butte top past the stair head (at 440 m the old spot was on the stair)
m.done()
