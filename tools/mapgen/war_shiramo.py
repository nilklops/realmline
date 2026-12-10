#!/usr/bin/env python3
"""50v50 battlefield 白霜の氷湖 (shiramo_50), an original layout (M8: a frozen lake and its cliffs).

Run from the repo root:  python3 -I tools/mapgen/war_shiramo.py

Drawn as a 800 m square (M8), built at 520 m (M13), rotate180 (team A west, B east). A long frozen lake fills the
middle (ice +4 m, 300 m by 460 m, north to south), with open leads of dark
water across it and a rock islet in its centre (+12 m, crystal c3, a ruined
shrine). Team A's half:
  - the snow plateau (+30 m) with the keep (+35 m) and crystal c1;
  - the cliffs down to the lake in two tiers: the plateau's edge (12 m) and
    the ledge (+18 m), then the shore (+7 m);
  - three ways down: the grand ice stair in the middle (plateau -> ledge ->
    shore, with landings), the frozen-fall road in the north (a ramp that
    cuts into the cliff and swings out onto the ledge) and the long cliff
    ramp in the south;
  - the ledge watch post in the north-west (crystal c6; B's copy c7);
  - the south snowfield round the lake's end, with drifts and the hunters'
    knoll (crystal c4; B's copy c5 in the north-east);
  - ice blocks and pressure ridges on the lake for cover.
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 800.0       # the design size: coordinates below are in M8's 800 m metres
SIZE = 520.0    # M13: the map is built at 520 m (warlib design scale: the layout shrinks, heights stay)
C = S / 2
m = WarMap("shiramo_50", "白霜の氷湖", "war_50", SIZE, design=S, description="凍った大湖と二段の断崖。氷の大階段、凍り滝の道、湖心の岩島",
           look={"theme": "snow", "bands": {"bank": [4.6, 6.5], "low": [6.5, 10.5], "mid": [14.5, 21.0], "high": [25.0, 33.0]},
                 "palette": {"bed": "#d3e4ec", "bank": "#c3cfd7", "low": "#8fa497", "mid": "#b8c6cf", "high": "#c8d3db",
                             "rock": "#7f8e9b", "rockDark": "#55616d", "water": "#2c5d77", "fog": "#b9c9d8", "sky": "#c6d7e6",
                             "sun": "#f3f6ff", "shadowTint": "#6a7cb0"},
                 "fogScale": 1.0})
m.clear_stairs = True   # no buildings on stairs and narrow ramps (M8)

PLAT, KEEP, LEDGE, BENCH, SHORE, ICE, LEAD = 36.0, 41.0, 22.0, 16.0, 9.0, 4.0, 3.4
LAKE = (C, C, 150.0, 232.0)

m.fill(lambda X, Z: np.full(X.shape, BENCH))
m.noise(1.4, 30.0, 0.8)
m.noise(0.5, 10.0, 1.9)
# drifts on the snowfields (north and south of the lake; the rotation mirrors)
for (x, z, h, sg) in ((300, 720, 4.0, 18), (420, 690, 3.0, 14), (560, 740, 3.5, 16), (230, 620, 2.5, 12)):
    m.hill(x, z, h, sg)

# ---- the basin: the snow benches (+16 m, north and south) end in cliffs over the shore (+9 m)
m.sink(wobble(ellipse(C, C, LAKE[2] + 34, LAKE[3] + 34), 3.0, 14, 0.2), SHORE, 2.8, sym=False)
# bench -> shore ramps (team A: north-west and south-west of the lake's ends)
m.ramp([(292, 136), (318, 168)], 10, [BENCH, SHORE + 0.2], pave="lane", ext=2)
m.ramp([(330, 690), (350, 656)], 10, [BENCH, SHORE + 0.2], stairs=True, pave="flags", ext=2)

# ---- the snow plateau and the ledge (team A)
m.rise(wobble(box(0, C, 232, 250, r=40), 3.0, 13, 0.4), LEDGE, 3.0)
m.rise(wobble(box(0, C, 196, C + 40), 2.5, 12, 1.5), PLAT, 3.2)
for (x, z, h, sg) in ((60, 110, 4.0, 16), (130, 170, 2.5, 11), (50, 650, 4.5, 17), (130, 610, 2.5, 11)):
    m.hill(x, z, h, sg)
m.base(80.0, C)
keep = box(80, C, 34, 50, r=9)
m.rise(wobble(keep, 1.0, 8, 0.2), KEEP, 3.0)
m.level(keep, KEEP, 0.0)
m.ramp([(114, C), (132, C)], 16, [KEEP, PLAT + 0.2], stairs=True, pave="flags", ext=2)
m.ramp([(54, 344), (80, 336), (106, 334)], 9, [KEEP, KEEP - 2.5, PLAT + 0.2], pave="lane", ext=2)
m.ramp([(54, 456), (80, 464), (106, 466)], 9, [KEEP, KEEP - 2.5, PLAT + 0.2], pave="lane", ext=2)
m.pave(box(80, C, 29, 45, r=7), "flags")

# ---- the lake basin (the ice), then the shore slope
m.level(wobble(ellipse(*LAKE), 4.0, 18, 0.6), ICE, 14.0, sym=False)
m.level(wobble(ellipse(C, C, LAKE[2] - 10, LAKE[3] - 12), 3.0, 16, 1.1), ICE, 0.0, sym=False)

# ---- the ways down (team A)
# the grand ice stair: plateau -> landing on the ledge -> shore
m.ramp([(182, C), (210, C)], 26, [PLAT, LEDGE + 0.1], stairs=True, pave="flags", ext=2)
m.ramp([(210, C), (220, C)], 26, [LEDGE + 0.1, LEDGE + 0.1], pave="flags")
m.ramp([(220, C), (254, C)], 26, [LEDGE + 0.1, SHORE + 0.2], stairs=True, pave="flags", ext=2)
# the frozen-fall road (north): a sunken road cut down through the plateau to the bench, under a high bridge
FALL = [(104, 128), (164, 186), (206, 214), (252, 226)]
m.ramp(FALL, 12, [PLAT, PLAT - 12.0, LEDGE - 2.0, BENCH], pave="lane", ext=3)
# the long cliff ramp (south): plateau -> ledge -> shore along the cliffs
m.ramp([(160, 560), (210, 596), (252, 600)], 11, [PLAT, LEDGE + 1.0, SHORE + 0.2], pave="lane", ext=3)
# the ledge watch post (north-west, c6) and its stair down to the shore
POST = (226.0, 300.0)
m.level(wobble(circle(*POST, 13), 0.8, 5, 0.3), LEDGE, 0.0)
m.ramp([(250, 344), (236, 318)], 10, [SHORE + 0.2, LEDGE], stairs=True, pave="flags", ext=1)   # M13: 10 m (8 was too narrow for the navmesh at 520 m)

# ---- the hunters' knoll on the south snowfield (c4; B's copy north-east)
KNOLL = (262.0, 702.0)
m.rise(wobble(ellipse(*KNOLL, 26, 20, 20), 1.5, 8, 0.4), BENCH + 7.0, 2.6)
m.ramp([(KNOLL[0] - 38, KNOLL[1] - 14), (KNOLL[0] - 22, KNOLL[1] - 8)], 8, [BENCH, BENCH + 7.0], stairs=True, pave="flags", ext=1)
m.ramp([(KNOLL[0] + 36, KNOLL[1] + 10), (KNOLL[0] + 20, KNOLL[1] + 6)], 8, [BENCH, BENCH + 7.0], pave="lane", ext=1)
m.ramp([(KNOLL[0] - 4, KNOLL[1] - 40), (KNOLL[0] - 2, KNOLL[1] - 18)], 8, [BENCH, BENCH + 7.0], pave="lane", ext=1)

# ---- the islet in the centre (c3) and the pressure ridges on the ice
m.rise(wobble(ellipse(C, C, 24, 32), 1.0, 6, 0.9), ICE + 14.0, 2.6, sym=False)
m.ramp([(C - 52, C - 16), (C - 18, C - 6)], 8, [ICE, ICE + 14.0], stairs=True, pave="flags", ext=1)
for (pts, hw, h, sd) in (([(300, 230), (340, 260)], 3.0, 1.6, 0.2), ([(286, 420), (300, 470)], 3.0, 1.4, 1.2),
                         ([(350, 560), (380, 600)], 3.0, 1.6, 2.1), ([(320, 340), (352, 330)], 2.5, 1.2, 3.0)):
    m.rise(wobble(path(pts, hw), 0.8, 5, sd), ICE + h, 1.2)
m.rim(20, 24, 11, noise_amp=3.5)
m.closing(3.5)

# ---- the open leads (dark water across the ice)
leads = [[(272, 330), (316, 352), (350, 318), (378, 300)], [(300, 500), (334, 470), (360, 486)]]
for pts in leads:
    m.river(pts, LEAD, 4.0, 7.0)
for pts in ([(132, C), (182, C)], [(106, 334), (104, 128)], [(106, 466), (160, 560)], [(252, 226), (292, 136)],
            [(252, 600), (330, 690)], [(254, C), (C - 52, C - 16)]):
    m.pave(path(pts, 2.6), "lane")
# M11: the high bridge's north abutment levelled to the plateau (the bank's noise rose over the deck's corner: walkers jammed)
m.level(box(149.0, 155.5, 6.0, 5.5), PLAT, 1.5)
m.build()

# ---- props
m.solid("tower", POST[0] - 4, POST[1] - 6, 6.5, 6.5, 9.0)
# the high bridge over the frozen-fall road (plateau level)
m.bridge(146.0, 156.0, 152.0, 188.0, top=PLAT + 0.12)
m.solid("tower", 150.0, 380.0, 6.0, 6.0, 7.0)
m.solid("house", KNOLL[0] + 8, KNOLL[1] + 4, 7.0, 6.0, 4.5)
for dx, dz in ((-7, -10), (7, -10), (-7, 10), (7, 10)):
    m.solid("pillar", C + dx, C + dz, 2.0, 2.0, 7.0, sym=False)
# ice blocks on the lake (rocks), and on the snowfields
for (x, z, w, d, h) in ((300, 300, 4, 3.5, 2.4), (330, 400, 3.5, 4, 2.2), (360, 240, 4, 4, 2.6), (300, 560, 3.5, 3.5, 2.0),
                        (360, 470, 3, 3, 1.8), (350, 650, 4, 3.5, 2.4), (200, 520, 3.5, 3, 2.0), (300, 760, 4, 4, 2.2),
                        (450, 740, 3.5, 3.5, 2.0), (240, 120, 4, 3.5, 2.4)):
    m.rock(x, z, w, d, h)
m.scatter("tree", 30, 1.0, 8.0, seed=21, accept=lambda x, z, g: x < 165 and g > PLAT - 1 and abs(z - C) > 80, spacing=9.0,
          keep=[(80, C, 64), (150, 340, 10), (149, 152, 9)])  # M11: not straight off the west bridge's end (walkers clipped its railing)
m.scatter("tree", 12, 1.0, 7.0, seed=4, accept=lambda x, z, g: g > SHORE and g < SHORE + 6 and z > 640, spacing=12.0,
          keep=[(KNOLL[0], KNOLL[1], 44)])

# ---- crystals
m.crystal("c1", 150.0, 340.0, 900, pair="c2")
m.crystal("c3", C, C, 600)
m.crystal("c4", KNOLL[0] - 2, KNOLL[1] - 2, 600, pair="c5")
m.crystal("c6", POST[0] + 2, POST[1] + 2, 600, pair="c7")
m.done()
