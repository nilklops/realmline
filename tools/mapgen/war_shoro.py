#!/usr/bin/env python3
"""15v15 battlefield 崩れ鐘楼の砦 (shoro_15) for 鐘楼の砦跡, an original layout.

Run from the repo root:  python3 -I tools/mapgen/war_shoro.py

450 m square, rotate180 (team A west, B east). Team A's half:
  - the home keep: a cliff-walled plateau (+22 m) with a grand stair east
    and two long flank ramps along its north and south faces;
  - a ravine with a stream (bed +4 m) running the full length at x ~ 140:
    a high bridge on bluffs in the north (deck ~12 m over the water), a
    ford in the middle, a low bridge in the south;
  - the lowland (+10 m) with rock outcrops; crystal c1 below the keep;
  - a terraced watch hill (+14 / +19 m) in the south-centre with crystal c4
    and a ruined watchtower (B's copy in the north carries c5);
  - the centre: the ruined fort (+24 m) on cliffs, broken curtain walls,
    corner towers, grand stairs west and east, switchback ramps at the
    north-west and south-east corners, and the open bell tower (four posts
    and a belfry) over crystal c3.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, minus, path, wobble, union  # noqa: E402
import numpy as np  # noqa: E402

S = 450.0
m = WarMap("shoro_15", "崩れ鐘楼の砦", "war_15", S, "中央の砦跡に鐘楼、二本の谷川、北の高橋と南の渡り",
           look={"theme": "ruins", "bands": {"bank": [5.2, 7.5], "low": [7.5, 9.5], "mid": [11.5, 17], "high": [19, 26]},
                 "palette": {"high": "#b9ab7e", "rock": "#a39886", "fog": "#c6d3df"}})

PLAIN = 10.0
BED = 4.0
KEEP_TOP, FORT_TOP = 22.0, 24.0


def river_x(z):
    return 140.0 + 7.0 * np.sin(2 * np.pi * (z - 20.0) / 260.0)


m.fill(lambda X, Z: np.full(X.shape, PLAIN))
m.noise(1.1, 23.0, 0.4)
m.noise(0.6, 9.0, 1.7)
# rolling hills in the lowlands
for (x, z, h, sg) in ((88, 55, 6.0, 14), (40, 110, 5.0, 12), (45, 345, 5.5, 13), (95, 420, 6.5, 15),
                      (200, 40, 5.5, 13), (255, 135, 3.5, 10), (190, 300, 3.0, 9), (290, 30, 4.0, 12)):
    m.hill(x, z, h, sg)

# ---- the home keep
m.base(50.0, 225.0)
keep = box(50, 225, 36, 52, r=10)
m.rise(wobble(keep, 1.5, 9, 0.3), KEEP_TOP, 3.0)
m.level(keep, KEEP_TOP, 0.0)
m.ramp([(86, 225), (114, 225)], 14, [KEEP_TOP, PLAIN + 0.3], stairs=True, pave="flags", ext=2)
m.ramp([(22, 170), (52, 168), (92, 160)], 8, [KEEP_TOP, KEEP_TOP - 4.5, PLAIN + 0.3], pave="lane", ext=2)   # north flank ramp
m.ramp([(22, 280), (52, 282), (92, 290)], 8, [KEEP_TOP, KEEP_TOP - 4.5, PLAIN + 0.3], pave="lane", ext=2)   # south flank ramp
m.pave(box(50, 225, 30, 46, r=8), "flags")

# ---- outcrops in the lowland (low cliffs to fight around)
m.rise(wobble(ellipse(105, 120, 11, 7, 25), 1.2, 6, 1.1), PLAIN + 4.5, 2.5)
m.rise(wobble(ellipse(112, 330, 9, 12, -20), 1.2, 6, 2.3), PLAIN + 5.0, 2.5)
m.ramp([(96, 129), (99, 140)], 5, [PLAIN + 4.5, PLAIN], ext=1)
m.ramp([(104, 320), (96, 308)], 5, [PLAIN + 5.0, PLAIN], ext=1)

# ---- the high bridge's bluffs (north) and their ramps
for (x, z) in ((river_x(90.0) - 21, 90.0), (river_x(90.0) + 21, 90.0)):
    m.rise(wobble(box(x, z, 13, 15, r=5), 1.0, 7, x), PLAIN + 6.0, 2.6)
xb = float(river_x(90.0))
m.ramp([(xb - 33, 90), (xb - 33, 118)], 7, [PLAIN + 6.0, PLAIN], ext=1, pave="lane")
m.ramp([(xb + 33, 90), (xb + 33, 62)], 7, [PLAIN + 6.0, PLAIN], ext=1, pave="lane")

# ---- the watch hill (c4; B's copy carries c5)
HILL = (178.0, 375.0)
m.rise(wobble(ellipse(*HILL, 30, 24, 10), 1.5, 8, 0.9), PLAIN + 4.0, 2.6)
m.rise(wobble(ellipse(HILL[0] + 2, HILL[1] - 2, 16, 13, 10), 1.0, 6, 1.9), PLAIN + 9.0, 2.8)
m.ramp([(HILL[0] - 40, HILL[1] + 6), (HILL[0] - 26, HILL[1] + 6)], 7, [PLAIN, PLAIN + 4.0], stairs=True, pave="flags", ext=1)
m.ramp([(HILL[0] + 4, HILL[1] + 26), (HILL[0] + 4, HILL[1] + 14)], 6, [PLAIN + 4.0, PLAIN + 9.0], stairs=True, pave="flags", ext=1)
m.ramp([(HILL[0] + 36, HILL[1] - 14), (HILL[0] + 24, HILL[1] - 14)], 7, [PLAIN, PLAIN + 4.0], ext=1, pave="lane")
m.ramp([(HILL[0] - 18, HILL[1] - 18), (HILL[0] - 4, HILL[1] - 18)], 6, [PLAIN + 4.0, PLAIN + 9.0], ext=1)

# ---- the fort (centre, applied once: it is its own rotation)
fort = box(225, 225, 44, 60, r=10)
m.rise(wobble(fort, 1.5, 9, 0.6), FORT_TOP, 2.8, sym=False)
m.level(box(225, 225, 40, 56, r=8), FORT_TOP, 0.0, sym=False)
m.ramp([(160, 225), (183, 225)], 16, [PLAIN + 0.4, FORT_TOP], stairs=True, pave="flags", ext=2)          # west grand stair
m.ramp([(172, 140), (192, 152), (192, 172), (198, 180)], 7, [PLAIN, PLAIN + 7, FORT_TOP - 3, FORT_TOP], ext=2, pave="lane")  # NW switchback
m.pave(box(225, 225, 38, 54, r=8), "flags", sym=False)

# a terrace ring round the fort (+14 m): low cliffs with gaps, the fort's apron
m.rise(minus(wobble(box(225, 225, 60, 82, r=20), 2.0, 8, 0.2), union(box(165, 225, 18, 14), box(285, 225, 18, 14),
                                                                         box(178, 150, 14, 16), box(272, 300, 14, 16))),
       PLAIN + 4.0, 2.4, sym=False)
m.ramp([(150, 262), (165, 278)], 6, [PLAIN, PLAIN + 4.0], ext=1, pave="lane")
m.rim(16, 16, 9, noise_amp=3.0)
m.closing(3.0)

# ---- the ravines (cut last: through the bluffs and outcrops)
zs = np.linspace(-10, S + 10, 60)
m.river([(float(river_x(z)), float(z)) for z in zs], BED, 6.0, 10.0)
# the ford (centre) and the low bridge's abutments (south)
xr = float(river_x(225.0))
m.ramp([(xr - 26, 225), (xr - 5, 225)], 10, [PLAIN, BED + 0.05], ext=0, pave="lane")
m.ramp([(xr + 26, 225), (xr + 5, 225)], 10, [PLAIN, BED + 0.05], ext=0, pave="lane")
m.ramp([(xr - 5, 225), (xr + 5, 225)], 10, [BED + 0.05, BED + 0.05])
# gravel lanes: keep -> crossings -> fort and the hills
for pts in ([(114, 225), (xr - 26, 225)], [(xr + 26, 225), (160, 225)],
            [(92, 160), (110, 118), (xb - 33, 118)], [(xb + 33, 62), (175, 70), (210, 100), (178, 140)],
            [(92, 290), (115, 345), (float(river_x(370.0)) - 14, 370)], [(float(river_x(370.0)) + 14, 370), (HILL[0] - 40, HILL[1] + 6)],
            [(HILL[0] + 36, HILL[1] - 14), (240, 330), (272, 300)]):
    m.pave(path(pts, 2.2), "lane")
m.build()

# ---- props
# high bridge (north) and low bridge (south)
m.bridge(xb - 13, 87.5, xb + 13, 92.5)
xs = float(river_x(370.0))
m.bridge(xs - 12, 367.5, xs + 12, 372.5)
# the fort's broken curtain walls (west half; the east half is the rotation)
for (z0, z1, h) in ((172, 196, 3.2), (200, 210, 2.2), (240, 262, 3.4), (266, 278, 1.8)):
    m.wall(184.0, z0, 185.6, z1, h)
for (x0, x1, h) in ((195, 206, 3.0), (212, 222, 2.0)):   # clear of the switchback mouths (NW, rotated SE)
    m.wall(x0, 168.0, x1, 169.6, h)
    m.wall(x0, 280.4, x1, 282.0, h)
m.solid("tower", 189.0, 172.0, 7.0, 7.0, 9.0)
m.solid("tower", 189.0, 277.0, 7.0, 7.0, 6.5)
# the bell tower: four posts round c3 and the belfry above them (one copy, centred)
for dx, dz in ((-6, -6), (6, -6), (-6, 6), (6, 6)):
    m.solid("belfry_post", 225 + dx, 225 + dz, 1.8, 1.8, 11.0, sym=False)
top = float(m.height_at(225, 225)) + 11.0
m._add("belfry", 217.5, top, 217.5, 232.5, top + 3.2, 232.5, sym=False)
# watchtower on the hill, rocks
m.solid("tower", HILL[0] + 8, HILL[1] - 6, 6.0, 6.0, 8.0)
for (x, z, w, d, h) in ((70, 120, 3.5, 3, 2.2), (120, 205, 3, 3.5, 2.0), (118, 255, 3.5, 3, 1.8), (165, 300, 3, 3, 2.1),
                        (160, 140, 3.5, 3, 2.0), (205, 120, 3, 3.5, 2.4), (90, 395, 3, 3, 2.0), (240, 420, 3.5, 3, 1.8)):
    m.rock(x, z, w, d, h)
for (x, z) in ((92, 60), (100, 75), (35, 395), (60, 410), (205, 330), (196, 345), (150, 430), (170, 30)):
    m.solid("tree", x, z, 1.0, 1.0, 7.5)

# ---- crystals
m.crystal("c1", 102.0, 185.0, 350, pair="c2")
m.crystal("c3", 225.0, 225.0, 273)
m.crystal("c4", HILL[0] + 1, HILL[1] - 3, 273, pair="c5")
m.done()
