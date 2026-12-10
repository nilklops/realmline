#!/usr/bin/env python3
"""30v30 battlefield 高嶺の長城 (takane_30), an original layout (M8: highland fortress line).

Run from the repo root:  python3 -I tools/mapgen/war_takane.py

Drawn as a 640 m square (M8), built at 440 m (M13), rotate180 (team A west, B east). Team A's half:
  - the highland (+30 m) from the rim to x ~ 200, ending in a long
    escarpment (a 22 m cliff) that runs the full height of the map, with a
    curtain wall and towers along its crest: the fortress line;
  - three gates down the escarpment: a grand double stair with a landing
    in the middle, a switchback road in the north and a long diagonal ramp
    cut into the cliff in the south; a bastion juts out between the middle
    and south gates (crystal c4; B's copy in the north carries c5);
  - the home keep: a cliff-walled plateau (+36 m) with a grand stair east
    and ramps north and south; crystal c1 on the highland below it;
  - the lowland (+8 m) between the two escarpments: a river down the middle
    splits round an island (+15 m) with the old bridge fort (crystal c3),
    reached by two bridges per side; high bridges on bluffs in the far north
    and south, fords between; a terraced watch hill (c6; B's copy c7).
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, minus, path, union, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 640.0       # the design size: coordinates below are in M8's 640 m metres
SIZE = 440.0    # M13: the map is built at 440 m (warlib design scale: the layout shrinks, heights stay)
m = WarMap("takane_30", "高嶺の長城", "war_30", SIZE, design=S, description="崖上の長城と三つの門、中洲の橋砦、北と南の高橋",
           look={"theme": "alpine", "bands": {"bank": [4.5, 6.5], "low": [6.5, 9.5], "mid": [12.0, 20.0], "high": [26.0, 34.0]},
                 "palette": {"low": "#5f8a4a", "mid": "#7e9a52", "high": "#9aa36a", "rock": "#9c968c", "rockDark": "#6f6a62",
                             "fog": "#cfd9e2", "sky": "#a9c6e2"}})
m.clear_stairs = True   # no buildings on stairs and narrow ramps (M8)

HIGH, KEEP, LOW, BED = 30.0, 36.0, 8.0, 3.0
EDGE = 200.0          # the escarpment's foot line (team A); the crest is a few metres west
RX = S / 2            # the river's main stem

m.fill(lambda X, Z: np.full(X.shape, LOW))
m.noise(1.2, 26.0, 0.3)
m.noise(0.5, 9.0, 1.3)
for (x, z, h, sg) in ((250, 70, 4.0, 14), (285, 250, 3.0, 11), (240, 600, 4.5, 15), (300, 560, 3.0, 12)):
    m.hill(x, z, h, sg)

# ---- the highland and its escarpment (one long cliff, wavy)
high = box(EDGE / 2 - 10, S / 2, EDGE / 2 + 10, S / 2 + 40)
m.rise(wobble(high, 3.0, 14, 0.7), HIGH, 3.2)
# the bastion between the middle and the south gate (c4)
BAST = (226.0, 425.0)
m.rise(wobble(box(BAST[0] - 12, BAST[1], 26, 22, r=6), 1.2, 7, 2.1), HIGH, 3.2)
m.level(box(BAST[0] - 8, BAST[1], 20, 17, r=5), HIGH, 0.0)
# highland relief: low rolling hills and a pine knoll
for (x, z, h, sg) in ((60, 90, 4.0, 16), (130, 150, 3.0, 12), (45, 540, 4.5, 15), (140, 520, 3.5, 13)):
    m.hill(x, z, h, sg)

# ---- the home keep (+36 m)
m.base(66.0, 320.0)
keep = box(66, 320, 38, 54, r=10)
m.rise(wobble(keep, 1.2, 8, 0.4), KEEP, 3.0)
m.level(keep, KEEP, 0.0)
m.ramp([(104, 320), (124, 320)], 16, [KEEP, HIGH + 0.2], stairs=True, pave="flags", ext=2)
m.ramp([(40, 262), (60, 250), (92, 246)], 9, [KEEP, KEEP - 3, HIGH + 0.2], pave="lane", ext=2)   # north ramp
m.ramp([(40, 378), (60, 390), (92, 394)], 9, [KEEP, KEEP - 3, HIGH + 0.2], pave="lane", ext=2)   # south ramp
m.pave(box(66, 320, 32, 48, r=8), "flags")

# ---- the three gates (A's; B's are the rotation)
# middle: a grand double stair with a landing
m.ramp([(EDGE - 20, 320), (EDGE + 4, 320)], 22, [HIGH, 20.0], stairs=True, pave="flags", ext=3)  # M13: longer (grade <= 0.72 at the built size)
m.ramp([(EDGE + 4, 320), (EDGE + 14, 320)], 22, [20.0, 20.0], pave="flags")
m.ramp([(EDGE + 14, 320), (EDGE + 40, 320)], 22, [20.0, LOW + 0.3], stairs=True, pave="flags", ext=2)
# north: a switchback road down the cliff face
m.ramp([(EDGE - 10, 170), (EDGE - 4, 118), (EDGE + 16, 116), (EDGE + 22, 168)], 9,
       [HIGH, 19.0, 19.0, LOW + 0.3], pave="lane", ext=3)
# south: one long diagonal ramp cut into the cliff
m.ramp([(EDGE - 12, 486), (EDGE + 40, 566)], 12, [HIGH, LOW + 0.3], pave="lane", ext=3)
m.pave(box(EDGE - 30, 320, 16, 14), "flags")

# ---- the lowland: watch hill (c6), outcrops
HILL = (262.0, 175.0)
m.rise(wobble(ellipse(*HILL, 30, 26, 15), 1.5, 8, 0.8), LOW + 6.0, 2.6)
m.rise(wobble(ellipse(HILL[0] + 2, HILL[1] - 2, 15, 13, 15), 1.0, 6, 1.7), LOW + 12.0, 2.8)
m.ramp([(HILL[0] - 44, HILL[1] + 16), (HILL[0] - 26, HILL[1] + 12)], 8, [LOW, LOW + 6], stairs=True, pave="flags", ext=1)
# M13: the stair to the top and the north-west ramp start on the lowland, not on the tier's edge (at 440 m a foot there
# was a pier the navmesh could not step onto: the hill top, c6, was cut off for the bots)
m.ramp([(HILL[0] + 2, HILL[1] + 40), (HILL[0] + 2, HILL[1] + 13)], 7, [LOW, LOW + 12], stairs=True, pave="flags", ext=1)
m.ramp([(HILL[0] + 40, HILL[1] - 18), (HILL[0] + 26, HILL[1] - 14)], 8, [LOW, LOW + 6], pave="lane", ext=1)
m.ramp([(HILL[0] - 32, HILL[1] - 25), (HILL[0] - 6, HILL[1] - 14)], 7, [LOW, LOW + 12], pave="lane", ext=1)
m.rise(wobble(ellipse(250, 255, 10, 7, 30), 1.0, 5, 0.2), LOW + 4.0, 2.5)
m.rise(wobble(ellipse(262, 520, 9, 12, -10), 1.0, 5, 1.2), LOW + 4.5, 2.5)

# ---- the island (+15 m) and the high bridges' bluffs (+16 m)
ISL = 15.0
m.rise(wobble(ellipse(RX, S / 2, 34, 58), 1.2, 7, 0.5), ISL, 2.8, sym=False)
m.level(ellipse(RX, S / 2, 30, 54), ISL, 0.0, sym=False)
HB_Z = 108.0
for x in (RX - 26, RX + 26):
    m.rise(wobble(box(x, HB_Z, 13, 16, r=5), 1.0, 6, x), 16.0, 2.6)
m.ramp([(RX - 36, HB_Z + 6), (RX - 36, HB_Z + 40)], 8, [16.0, LOW], pave="lane", ext=1)
m.ramp([(RX + 36, HB_Z - 6), (RX + 36, HB_Z - 40)], 8, [16.0, LOW], pave="lane", ext=1)
# raised approaches to the island bridges (west bank; the rotation gives the east)
for z in (296.0, 350.0):
    m.ramp([(RX - 98, z), (RX - 68, z), (RX - 58, z)], 7, [LOW, ISL, ISL], pave="lane", ext=1)
m.rim(18, 20, 10, noise_amp=3.0)
m.closing(3.0)

# ---- the river (cut last): a main stem that splits round the island
stem = [(RX + 4.0 * np.sin((z - S / 2) / 37.0), z) for z in np.linspace(-10, 200, 12)]
branch = [(RX, 214.0), (RX - 30, 246.0), (RX - 46, 290.0), (RX - 47, 350.0), (RX - 34, 400.0), (RX, 428.0)]
m.river([(float(x), float(z)) for x, z in stem] + branch[1:] + [(RX, 450.0), (RX, 480.0)], BED, 7.0, 12.0)
# fords (north-centre and south-centre; the rotation adds the other pair)
for fz in (190.0,):
    m.ramp([(RX - 30, fz), (RX - 8, fz)], 12, [LOW, BED + 0.05], pave="lane")
    m.ramp([(RX - 8, fz), (RX + 8, fz)], 12, [BED + 0.05, BED + 0.05])
    m.ramp([(RX + 8, fz), (RX + 30, fz)], 12, [BED + 0.05, LOW], pave="lane")
m.pave(ellipse(RX, S / 2, 26, 48), "flags", sym=False)
for pts in ([(124, 320), (EDGE - 14, 320)], [(EDGE + 40, 320), (RX - 66, 320)],
            [(92, 246), (150, 200), (EDGE - 10, 170)], [(EDGE + 22, 168), (HILL[0] - 44, HILL[1] + 16)],
            [(HILL[0] + 40, HILL[1] - 18), (RX - 36, HB_Z + 40)], [(EDGE + 22, 168), (RX - 30, 190)],
            [(92, 394), (150, 440), (EDGE - 12, 486)], [(EDGE + 40, 566), (RX - 60, 560), (RX - 30, 450)]):
    m.pave(path(pts, 2.4), "lane")
m.build()

# ---- props
# the island bridges (west branch at z 300 and 345; the rotation gives the east branch)
for z in (296.0, 350.0):
    m.bridge(RX - 64, z - 3.0, RX - 27, z + 3.0, top=ISL + 0.12)
# the high bridge (north; its rotation is the south one)
m.bridge(RX - 16, HB_Z - 2.8, RX + 18, HB_Z + 2.8, top=16.12)
# the fortress line: curtain walls along the crest with gaps at the gates, towers
for (z0, z1) in ((30, 104), (186, 302), (338, 404), (446, 476), (590, 610)):
    m.wall(EDGE - 13.5, z0, EDGE - 11.5, z1, 3.4)
for z in (104, 186, 302, 338, 404, 476):
    m.solid("tower", EDGE - 12.5, z, 6.5, 6.5, 8.0)
m.solid("tower", BAST[0] + 4, BAST[1] - 12, 6.0, 6.0, 7.0)
# the bridge fort on the island: a broken ring of walls round c3, corner towers
for (x0, z0, x1, z1, h) in ((RX - 20, 270, RX - 18.4, 286, 3.0), (RX - 20, 306, RX - 18.4, 338, 2.4),
                            (RX - 20, 360, RX - 18.4, 372, 2.8), (RX - 12, 272, RX - 2, 273.6, 2.6)):
    m.wall(x0, z0, x1, z1, h, sym=True)
m.solid("tower", RX - 17, 266, 6.0, 6.0, 9.0)
# the watch hill's tower, rocks and pines
m.solid("tower", HILL[0] + 9, HILL[1] - 7, 6.0, 6.0, 8.0)
for (x, z, w, d, h) in ((150, 110, 3.5, 3, 2.2), (170, 380, 3, 3.5, 2.0), (240, 400, 3.5, 3, 2.0), (275, 600, 3, 3, 2.1),
                        (230, 60, 3.5, 3, 2.2), (290, 420, 3, 3.5, 2.4), (100, 470, 3, 3, 2.0), (35, 180, 3.5, 3, 1.8)):
    m.rock(x, z, w, d, h)
m.scatter("tree", 26, 1.0, 8.0, seed=31, accept=lambda x, z, g: x < 185 and g > HIGH - 1 and abs(z - 320) > 70, spacing=9.0,
          keep=[(66, 320, 64), (115, 280, 10)])
m.scatter("tree", 10, 1.0, 7.0, seed=7, accept=lambda x, z, g: 215 < x < 290 and g < LOW + 4, spacing=10.0,
          keep=[(HILL[0], HILL[1], 40), (RX - 30, 190, 20), (EDGE + 40, 320, 20)])

# ---- crystals
m.crystal("c1", 118.0, 278.0, 560, pair="c2")
m.crystal("c3", RX, S / 2, 376)
m.crystal("c4", BAST[0] - 4, BAST[1] + 2, 376, pair="c5")
m.crystal("c6", HILL[0] + 1, HILL[1] - 3, 376, pair="c7")
m.done()
