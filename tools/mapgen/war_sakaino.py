#!/usr/bin/env python3
"""100v100 battlefield 境野の裂け谷 (sakaino_100), an original layout: a rift and a great field between two plateaus.

Run from the repo root:  python3 -I tools/mapgen/war_sakaino.py

Drawn and built at 700 m (1.8x the area of a 520 m 50v50 map), rotate180 (team A west, B east). A deep rift
(floor +5 m, a stream at +3 m) runs north to south through the middle; in the centre it opens into the great
field (+7 m, 300 m by 270 m, gentle grass banks), where the armies meet. Team A's half:
  - the home plateau (+30 m) with the keep (+36 m): three gates out of the keep (north, east, south), each with
    a spawn point (server: spawns spread over the base and the gates);
  - the grand stair (30 m wide) from the home plateau straight down into the field: the centre lane;
  - the forest dell (+14 m) in the north-west: an old wood with a ruined manor (crystal c4); the north lane
    climbs out of it onto the upland (+22 m) and crosses the rift on the north high bridge (17 m over the
    stream, 14 m deck) at the bots' side-lane line (0.3 x size off the centre);
  - the fortress terrace (+30 m) south of the field: a walled terrace joined to the home plateau, overlooking
    the field from cliffs, with a north and an east gate stair down into the field and a ramp down to the
    upland strip that leads to the south high bridge (crystal c6 inside the walls);
  - the rift floor road: the stream's dry banks under the north high bridge (crystal c8), entered from the
    field or by the cut road down the rift's west wall at the north end;
  - the field: the shrine hill in the centre (+14 m, crystal c3), the west field node (c10), hillocks and
    broken walls for cover.
B's half is the rotation: B's forest dell is in the south-east and its fortress terrace in the north-east, so
each high bridge joins one side's forest to the other side's fortress line.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 700.0
C = S / 2
m = WarMap("sakaino_100", "境野の裂け谷", "war_100", S, description="大地を裂く谷と中央の大野。二本の高橋、森の廃館、砦の台地",
           look={"theme": "meadow", "bands": {"bank": [3.4, 4.8], "low": [4.8, 11.0], "mid": [13.0, 23.0], "high": [27.0, 37.0]},
                 "palette": {"low": "#5d8f48", "mid": "#76a050", "high": "#8fae5e", "rock": "#a19583", "rockDark": "#6c6258",
                             "bed": "#6f7a62", "bank": "#7d8c5e"},
                 "fogScale": 1.1})
m.clear_stairs = True   # no buildings on stairs and narrow ramps (M8)

UP, PLAT, KEEP, FIELD, DELL, FLOOR, BED = 22.0, 30.0, 36.0, 7.0, 14.0, 5.0, 3.0
BASE = (58.0, C)

m.fill(lambda X, Z: np.full(X.shape, UP))
m.noise(1.2, 26.0, 0.7)
m.noise(0.5, 9.0, 2.3)

# ---- the forest dell (A: north-west; B's in the south-east)
DELL_E = ellipse(198, 112, 78, 56, 0.15)
m.sink(wobble(DELL_E, 3.0, 14, 0.5), DELL, 0.5)
for (x, z, h, sg) in ((150, 80, 2.5, 12), (238, 150, 2.0, 10), (176, 160, 1.8, 9)):
    m.hill(x, z, h, sg)

# ---- the great field (shared, centred): gentle banks from the upland down to +7
FIELD_B = box(C, C, 150, 135, r=60)
m.sink(wobble(FIELD_B, 4.0, 20, 1.3), FIELD, 0.42, sym=False)
for (x, z, h, sg) in ((318, 250, 1.8, 9), (240, 380, 2.0, 12), (420, 300, 1.6, 10)):
    m.hill(x, z, h, sg)
# the shrine mesa in the centre (+15, c3): cliffs, a stair up from the west (the rotation: from the east)
SHRINE = FIELD + 8.0
m.rise(wobble(circle(C, C, 27), 1.2, 7, 0.8), SHRINE, 2.6, sym=False)
m.level(circle(C, C, 23), SHRINE, 0.0, sym=False)
m.ramp([(C - 58, C - 6), (C - 24, C - 6)], 14, [FIELD + 0.1, SHRINE], stairs=True, pave="flags", ext=2)
m.ramp([(C - 6, C - 62), (C - 6, C - 24)], 10, [FIELD + 0.1, SHRINE], pave="lane", ext=2)
# the west knoll (+13, c10) with two stairs, and a rock ridge across the field's south-west for cover
KNOLL = (262.0, 280.0)
m.rise(wobble(ellipse(*KNOLL, 24, 18, 0.4), 1.2, 7, 1.7), FIELD + 6.0, 2.4)
m.level(ellipse(*KNOLL, 19, 13, 0.4), FIELD + 6.0, 0.0)
m.ramp([(KNOLL[0] - 44, KNOLL[1] + 14), (KNOLL[0] - 18, KNOLL[1] + 6)], 10, [FIELD + 0.1, FIELD + 6.0], stairs=True, pave="flags", ext=2)
m.ramp([(KNOLL[0] + 42, KNOLL[1] - 10), (KNOLL[0] + 18, KNOLL[1] - 4)], 10, [FIELD + 0.1, FIELD + 6.0], stairs=True, pave="flags", ext=2)
for (pts, hw, h, sd) in (([(292, 410), (326, 432)], 4.0, 3.2, 0.2), ([(232, 330), (246, 352)], 3.5, 2.6, 1.1)):
    m.rise(wobble(path(pts, hw), 0.8, 5, sd), FIELD + h, 1.6)

# ---- the rift: a ravine north and south of the field (floor +5, cliffs), the stream in it
RIFT = [(352.0, -30.0), (346.0, 60.0), (350.0, 140.0), (356.0, 214.0)]
m.sink(wobble(path(RIFT, 22.0), 2.0, 9, 0.9), FLOOR, 3.0)

# ---- the home plateau, the keep and its gates
m.rise(wobble(box(55, C, 100, 185, r=30), 2.5, 13, 0.3), PLAT, 3.0)
m.base(*BASE)
keep = box(60, C, 34, 62, r=8)
m.rise(wobble(keep, 1.0, 7, 0.2), KEEP, 3.0)
m.level(keep, KEEP, 0.0)
m.ramp([(94, C), (114, C)], 22, [KEEP, PLAT + 0.1], stairs=True, pave="flags", ext=2)          # east gate
m.ramp([(60, 288), (60, 266)], 16, [KEEP, PLAT + 0.1], stairs=True, pave="flags", ext=2)       # north gate
m.ramp([(60, 412), (60, 434)], 16, [KEEP, PLAT + 0.1], stairs=True, pave="flags", ext=2)       # south gate
m.pave(box(60, C, 29, 57, r=6), "flags")
# the spawn gates: inside the keep by each gate (the base itself is the fourth)
m.gate_r = 12.0
for g in ((56.0, 302.0), (56.0, 398.0), (82.0, C)):
    m.spawn_gate(*g)

# the grand stair: home plateau -> the field (the centre lane)
m.ramp([(146, C), (208, C)], 30, [PLAT, FIELD + 0.2], stairs=True, pave="flags", ext=3)
# the north road: home plateau -> the forest dell
m.ramp([(118, 196), (150, 166), (178, 152)], 12, [PLAT, PLAT - 7.0, DELL + 0.2], pave="lane", ext=3)

# ---- the fortress terrace (A: south of the field; joined to the home plateau)
FORT = box(214, 500, 56, 110, r=18)
m.rise(wobble(FORT, 1.6, 10, 2.1), PLAT, 3.0)
m.level(box(214, 500, 50, 104, r=14), PLAT, 3.0)
m.ramp([(209, 398), (209, 352)], 16, [PLAT, FIELD + 0.2], stairs=True, pave="flags", ext=2)    # north gate stair
m.ramp([(266, 452), (312, 452)], 16, [PLAT, FIELD + 0.2], stairs=True, pave="flags", ext=2)    # east gate stair
m.ramp([(262, 596), (300, 604)], 12, [PLAT, UP + 0.1], pave="lane", ext=3)                      # down to the upland strip

# ---- the rift wall road (A: the north end, west wall) and the dell's way up to the north bridge
m.ramp([(312.0, 14.0), (330.0, 84.0)], 10, [UP, FLOOR + 0.1], pave="lane", ext=3)
m.ramp([(262, 148), (300, 140)], 14, [DELL + 1.0, UP + 0.1], pave="lane", ext=3)
# the bridge abutments (both ends of both bridges: the rotation adds the other two)
for x in (304.0, 396.0):
    m.level(box(x, 140, 12, 10), UP, 2.0)
# the upland's corners: the north-west crag (+32, a lookout) and rolling hills in the south-west
CRAG = (74.0, 84.0)
m.rise(wobble(ellipse(*CRAG, 44, 34, 0.3), 2.5, 9, 0.6), UP + 10.0, 2.8)
m.ramp([(CRAG[0] + 70, CRAG[1] + 40), (CRAG[0] + 34, CRAG[1] + 18)], 10, [UP + 0.1, UP + 10.0], pave="lane", ext=3)
for (x, z, h, sg) in ((80, 610, 5.0, 22), (150, 664, 4.0, 18), (30, 560, 3.0, 14), (250, 640, 2.5, 14)):
    m.hill(x, z, h, sg)
m.rim(18, 22, 10, noise_amp=3.5)
m.closing(3.0)

# ---- water: the stream down the rift into a pool at the field's edge
m.river(RIFT[:3] + [(353.0, 190.0)], BED, 5.0, 8.0)
m.pool(wobble(circle(357.0, 204.0, 12.0), 1.0, 5, 0.4), BED, 6.0)
for pts in ([(114, C), (146, C)], [(60, 266), (118, 196)], [(60, 434), (150, 470), (209, 398)], [(214, 470), (266, 452)],
            [(214, 520), (262, 596)], [(300, 604), (304, 560)], [(178, 152), (262, 148)], [(208, C), (C - 58, C - 6)]):
    m.pave(path(pts, 2.6), "lane")
m.build()

# ---- props: the high bridges (A's north one; the rotation adds the south one)
BW = 7.0   # half width of a deck (14 m: 100 a side)
m.bridge(310.0, 140.0 - BW, 390.0, 140.0 + BW, top=UP + 0.12)
# the fortress walls: the north and east edges of the terrace, gaps at the gates
for (x0, z0, x1, z1) in ((166, 394, 198, 395.6), (220, 394, 262, 395.6)):
    m.wall(x0, z0, x1, z1, 2.4)
for (x0, z0, x1, z1) in ((264.4, 400, 266, 440), (264.4, 464, 266, 530), (264.4, 548, 266, 588)):
    m.wall(x0, z0, x1, z1, 2.4)
for (x, z) in ((166, 398), (262, 398), (262, 540), (176, 604)):
    m.solid("tower", x, z, 6.5, 6.5, 8.0)
# the keep's corner towers
for (x, z) in ((32, 294), (88, 294), (32, 406), (88, 406)):
    m.solid("tower", x, z, 6.0, 6.0, 9.0)
# the ruined manor in the dell (walls with gaps, a broken tower)
for (x0, z0, x1, z1) in ((180, 92, 202, 93.6), (214, 92, 236, 93.6), (180, 134, 224, 135.6), (178.4, 94, 180, 112),
                         (236, 94, 237.6, 126)):
    m.wall(x0, z0, x1, z1, 2.8)
m.solid("tower", 234.0, 132.0, 6.0, 6.0, 6.0)
# the shrine on the hill (c3) and broken walls in the field
for dx, dz in ((-9, -9), (9, -9), (-9, 9), (9, 9)):
    m.solid("pillar", C + dx, C + dz, 2.0, 2.0, 7.0, sym=False)
for (x0, z0, x1, z1) in ((300, 300, 301.6, 318), (420, 238, 436, 239.6), (250, 420, 268, 421.6)):
    m.wall(x0, z0, x1, z1, 1.6)
m.solid("tower", CRAG[0] - 6, CRAG[1] - 4, 6.0, 6.0, 9.0)
for (x, z, w, d, h) in ((285, 390, 3.5, 3.5, 2.0), (330, 300, 4, 3, 2.4), (255, 250, 3.5, 4, 2.0),
                        (330, 110, 3.5, 3.5, 2.0), (120, 600, 4, 4, 2.6), (290, 40, 4, 3.5, 2.4)):
    m.rock(x, z, w, d, h)
m.scatter("tree", 44, 1.0, 8.0, seed=31, accept=lambda x, z, g: g < DELL + 4 and x < 290 and z < 200, spacing=7.0,
          keep=[(198, 112, 34), (178, 152, 12), (262, 148, 14)])
m.scatter("tree", 26, 1.0, 8.0, seed=7, accept=lambda x, z, g: abs(g - UP) < 2.0 and (x > 230 or z < 40), spacing=10.0,
          keep=[(304, 140, 16), (312, 14, 12)])

# ---- crystals
m.crystal("c1", 124.0, 306.0, 1600, pair="c2")
m.crystal("c3", C, C, 850)
m.crystal("c4", 206.0, 114.0, 850, pair="c5")
m.crystal("c6", 214.0, 506.0, 850, pair="c7")
m.crystal("c8", 330.0, 52.0, 850, pair="c9")
m.crystal("c10", KNOLL[0], KNOLL[1], 850, pair="c11")
m.done()
